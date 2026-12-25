"""Try to lose the money, for real.

Starts two banks and the payment service as separate processes, sends hundreds of payments through an
unreliable network, kills services with SIGKILL while they work, and then audits the ledgers with SQL.

    DATABASE_URL=postgresql://localhost/postgres python -m payments.chaos

It creates and drops databases whose names start with "chaos_", and touches nothing else.
"""

import argparse
import asyncio
import json
import os
import random
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import psycopg
from psycopg import conninfo, sql

from .designs import DESIGNS, FINAL

AMOUNT, PEOPLE, OPENING = 500_00, 20, 10_00_000_00
NAMES = {"hope": "Hope for the best", "refund": "Refund on timeout", "journal": "Write it down first"}


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Service:
    """One uvicorn process that can be killed without warning and started again."""

    def __init__(self, factory: str, env: dict[str, str]):
        self.port, self.env = free_port(), env
        self.url = f"http://127.0.0.1:{self.port}"
        self.command = [
            sys.executable,
            "-m",
            "uvicorn",
            factory,
            "--factory",
            "--port",
            str(self.port),
            "--log-level",
            "critical",
        ]
        self.process: subprocess.Popen | None = None

    def start(self) -> None:
        self.process = subprocess.Popen(self.command, env={**os.environ, **self.env})

    def kill(self) -> None:
        if self.process:
            self.process.send_signal(signal.SIGKILL)
            self.process.wait()

    async def ready(self, client: httpx.AsyncClient, path: str = "/health") -> None:
        for _ in range(300):
            try:
                await client.get(self.url + path)
                return
            except httpx.HTTPError:
                await asyncio.sleep(0.1)
        raise RuntimeError(f"{self.command[3]} did not start")


def make_databases(admin: str, tag: str) -> dict[str, str]:
    found = {}
    with psycopg.connect(admin, autocommit=True) as db:
        for role in ("app", "payer", "payee"):
            name = f"chaos_{tag}_{role}"
            db.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))
            db.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
            found[role] = conninfo.make_conninfo(admin, dbname=name)
    return found


def drop_databases(admin: str, tag: str) -> None:
    with psycopg.connect(admin, autocommit=True) as db:
        for role in ("app", "payer", "payee"):
            db.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(f"chaos_{tag}_{role}")))


def open_accounts(dsn: str, kind: str) -> None:
    """Customer 0 is the awkward one: an empty account on one side, a closed one on the other."""
    with psycopg.connect(dsn) as db:
        for i in range(PEOPLE):
            awkward = i == 0
            balance = 100_00 if awkward and kind == "customer" else OPENING
            db.execute(
                "INSERT INTO accounts VALUES (%s, %s, %s)", (f"{kind}-{i}", balance, awkward and kind == "merchant")
            )


async def customer(client: httpx.AsyncClient, url: str, body: dict, rng: random.Random) -> str | None:
    """Sends the payment, and again with the same id when unsure. One in ten gives up after one try."""
    for _ in range(1 if rng.random() < 0.1 else 8):
        try:
            reply = await client.post(url, json=body, timeout=4)
            status = reply.json().get("status") if reply.status_code == 200 else None
            if status in FINAL:
                return status
        except (httpx.HTTPError, ValueError):
            pass
        await asyncio.sleep(rng.uniform(0.2, 0.6))
    return None


def audit(dsns: dict[str, str], told: dict[str, str | None]) -> dict:
    net = "SELECT payment, sum(amount) FROM ledger WHERE accepted GROUP BY payment"
    total = "SELECT sum(balance) FROM accounts"
    with psycopg.connect(dsns["payer"]) as a, psycopg.connect(dsns["payee"]) as b:
        left = {k: -int(v) for k, v in a.execute(net)}
        arrived = {k: int(v) for k, v in b.execute(net)}
        drift = int(a.execute(total).fetchone()[0] + b.execute(total).fetchone()[0])
    out = {"lost": 0, "created": 0, "charged_twice": 0, "told_wrong": 0, "no_answer": 0}
    for id, answer in told.items():
        gone, got = left.get(id, 0), arrived.get(id, 0)
        if gone > got:
            out["lost"] += 1
        elif got > gone:
            out["created"] += 1
        elif gone not in (0, AMOUNT):
            out["charged_twice"] += 1
        elif answer is None:
            out["no_answer"] += 1  # not an error by itself: the money is right
        elif (answer == "PAID") != (gone == AMOUNT):
            out["told_wrong"] += 1
    out["wrong"] = sum(out[k] for k in ("lost", "created", "charged_twice", "told_wrong"))
    opening = 2 * PEOPLE * OPENING - (OPENING - 100_00)
    out["drift_rupees"] = (drift - opening) // 100
    return out


async def run(admin: str, design: str, payments: int, seed: int) -> dict:
    rng, started = random.Random(seed), time.monotonic()
    tag = f"{design}_{seed}"
    dsns = make_databases(admin, tag)
    payer = Service("payments.bank:from_env", {"DATABASE_URL": dsns["payer"]})
    payee = Service("payments.bank:from_env", {"DATABASE_URL": dsns["payee"]})
    app = Service("payments.app:from_env", {"DATABASE_URL": dsns["app"], "DESIGN": design})
    targets = {"payer": payer.url, "payee": payee.url, "app": app.url}
    proxy = Service("payments.proxy:from_env", {"TARGETS": json.dumps(targets), "SEED": str(seed)})
    app.env |= {"PAYER_BANK_URL": f"{proxy.url}/payer", "PAYEE_BANK_URL": f"{proxy.url}/payee"}
    services, kills = [payer, payee, app, proxy], 0
    try:
        for s in services:
            s.start()
        async with httpx.AsyncClient(limits=httpx.Limits(max_connections=200), timeout=30) as client:
            await asyncio.gather(*(s.ready(client) for s in services))
            open_accounts(dsns["payer"], "customer")
            open_accounts(dsns["payee"], "merchant")

            told: dict[str, str | None] = {}
            room = asyncio.Semaphore(25)

            async def one(i: int) -> None:
                body = {
                    "id": f"p{i}",
                    "payer": f"customer-{rng.randrange(PEOPLE)}",
                    "payee": f"merchant-{rng.randrange(PEOPLE)}",
                    "amount": AMOUNT,
                }
                async with room:
                    told[body["id"]] = await customer(client, f"{proxy.url}/app/payments", body, rng)

            async def killer() -> None:
                nonlocal kills
                while True:
                    await asyncio.sleep(rng.uniform(0.8, 1.6))
                    victim = rng.choice([payer, payee, app])
                    victim.kill()
                    kills += 1
                    victim.start()
                    await victim.ready(client)

            storm = asyncio.create_task(killer())
            await asyncio.gather(*(one(i) for i in range(payments)))
            storm.cancel()
            await asyncio.gather(storm, return_exceptions=True)
            await asyncio.gather(*(s.ready(client) for s in services))
            faults = (await client.post(f"{proxy.url}/calm")).json()
            unfinished = await settle(dsns["app"])
        result = {
            "design": design,
            "payments": payments,
            "seed": seed,
            "kills": kills,
            "faults": faults,
            "unfinished": unfinished,
        }
        return result | audit(dsns, told) | {"seconds": round(time.monotonic() - started, 1)}
    finally:
        for s in services:
            s.kill()
        drop_databases(admin, tag)


async def settle(dsn: str) -> int:
    """Wait for the recovery worker to finish what the crashes left behind."""
    left = 0
    async with await psycopg.AsyncConnection.connect(dsn, autocommit=True) as db:
        for _ in range(100):
            row = await (
                await db.execute("SELECT count(*) FROM payments WHERE state NOT IN ('PAID', 'FAILED')")
            ).fetchone()
            if not (left := row[0]):
                break
            await asyncio.sleep(0.2)
    await asyncio.sleep(1)  # designs without a journal may still have a request in progress
    return left


async def main() -> int:
    parser = argparse.ArgumentParser(description="Crash-test the payment service and audit the ledgers.")
    parser.add_argument("designs", nargs="*", default=list(DESIGNS), help=f"any of: {', '.join(DESIGNS)}")
    parser.add_argument("--payments", type=int, default=400)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--save", type=Path, help="write the results to this JSON file")
    args = parser.parse_args()
    if unknown := set(args.designs) - set(DESIGNS):
        parser.error(f"unknown design: {', '.join(unknown)}")
    admin = os.environ.get("DATABASE_URL")
    if not admin:
        parser.error("set DATABASE_URL to a PostgreSQL server you can create databases on")

    results = await asyncio.gather(*(run(admin, d, args.payments, args.seed) for d in args.designs))
    head = f"{'Design':<22}{'Payments':>9}{'Kills':>7}{'Lost':>6}{'Created':>9}"
    print(f"\n{head}{'Twice':>7}{'Told wrong':>12}{'Books off by':>14}")
    for r in results:
        print(
            f"{NAMES[r['design']]:<22}{r['payments']:>9}{r['kills']:>7}{r['lost']:>6}{r['created']:>9}"
            f"{r['charged_twice']:>7}{r['told_wrong']:>12}{'₹' + format(r['drift_rupees'], ','):>14}"
        )
    if args.save:
        args.save.write_text(json.dumps(results, indent=1) + "\n")
    broken = [r for r in results if r["design"] == "journal" and (r["wrong"] or r["unfinished"] or r["drift_rupees"])]
    return 1 if broken else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
