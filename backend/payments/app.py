"""The payment service. It journals each payment, and finishes unfinished ones after a crash."""

import asyncio
import contextlib
import logging
import os

import httpx
from fastapi import FastAPI, HTTPException, Response
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field

from .designs import DESIGNS, FINAL, Banks, Payment

log = logging.getLogger("payments")

SCHEMA = """
CREATE TABLE IF NOT EXISTS payments (
    id         text PRIMARY KEY,
    payer      text NOT NULL,
    payee      text NOT NULL,
    amount     bigint NOT NULL CHECK (amount > 0),
    state      text NOT NULL CHECK (state IN ('DEBIT', 'CREDIT', 'REFUND', 'PAID', 'FAILED')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_unfinished ON payments (updated_at) WHERE state NOT IN ('PAID', 'FAILED');
"""
FIELDS = "id, payer, payee, amount, state"


class PaymentRequest(BaseModel):
    id: str = Field(
        min_length=1, max_length=100, description="Chosen by the customer's phone. Send it again when unsure."
    )
    payer: str
    payee: str
    amount: int = Field(gt=0, description="paise")


def create_app(
    dsn: str,
    payer_bank: httpx.AsyncClient,
    payee_bank: httpx.AsyncClient,
    design: str = "journal",
    answer_within: float = 3.0,
) -> FastAPI:
    pool = AsyncConnectionPool(dsn, min_size=1, max_size=20, open=False)
    banks, move = Banks(payer_bank, payee_bank), DESIGNS[design]
    running: dict[str, asyncio.Task] = {}

    async def save(id: str, old: str, new: str) -> str:
        """Step forward only from the state we acted on; if someone else got there first, use theirs."""
        async with pool.connection() as db:
            await db.execute(
                "UPDATE payments SET state = %s, updated_at = now() WHERE id = %s AND state = %s", (new, id, old)
            )
            row = await (await db.execute("SELECT state FROM payments WHERE id = %s", (id,))).fetchone()
        return row[0]

    def drive(p: Payment) -> asyncio.Task:
        if p.id not in running:
            task = running[p.id] = asyncio.create_task(move(banks, p, save))
            task.add_done_callback(lambda _: running.pop(p.id, None))
        return running[p.id]

    async def recover() -> None:
        """Pick up payments a crash left halfway, whether or not the customer ever asks again."""
        while True:
            try:
                async with pool.connection() as db:
                    rows = await (
                        await db.execute(
                            f"SELECT {FIELDS} FROM payments WHERE state NOT IN ('PAID', 'FAILED') "
                            "AND updated_at < now() - interval '1 second' ORDER BY updated_at LIMIT 100"
                        )
                    ).fetchall()
                for row in rows:
                    drive(Payment(*row))
            except Exception:
                log.exception("recovery round failed; trying again")
            await asyncio.sleep(0.5)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI):
        await pool.open(wait=True, timeout=30)
        async with pool.connection() as db:
            await db.execute("SELECT pg_advisory_xact_lock(1)")
            await db.execute(SCHEMA)
        worker = asyncio.create_task(recover()) if design == "journal" else None
        yield
        for task in [worker, *running.values()]:
            if task:
                task.cancel()
        await pool.close()

    api = FastAPI(title="Payments", lifespan=lifespan)

    @api.post("/payments")
    async def pay(request: PaymentRequest, response: Response) -> dict:
        p = Payment(**request.model_dump())
        if design == "journal":
            async with pool.connection() as db:
                await db.execute(
                    "INSERT INTO payments (id, payer, payee, amount, state) VALUES (%s, %s, %s, %s, 'DEBIT') "
                    "ON CONFLICT (id) DO NOTHING",
                    (p.id, p.payer, p.payee, p.amount),
                )
                row = await (await db.execute(f"SELECT {FIELDS} FROM payments WHERE id = %s", (p.id,))).fetchone()
            saved = Payment(*row)
            if (saved.payer, saved.payee, saved.amount) != (p.payer, p.payee, p.amount):
                raise HTTPException(409, "This payment id was already used for a different payment")
            p = saved
            if p.state in FINAL:
                return {"id": p.id, "status": p.state}
            work = drive(p)
        else:
            work = asyncio.create_task(move(banks, p, save))
        done, _ = await asyncio.wait([work], timeout=answer_within)
        if not done:
            response.status_code = 202  # still working on it: never guess
            return {"id": p.id, "status": "PENDING"}
        return {"id": p.id, "status": work.result()}

    @api.get("/payments/{id}")
    async def status(id: str) -> dict:
        async with pool.connection() as db:
            row = await (await db.execute("SELECT state FROM payments WHERE id = %s", (id,))).fetchone()
        if row is None:
            raise HTTPException(404, "No such payment")
        return {"id": id, "status": row[0] if row[0] in FINAL else "PENDING"}

    @api.get("/health")
    async def health() -> dict:
        return {"ok": True, "design": design}

    return api


def from_env() -> FastAPI:
    def bank(url: str) -> httpx.AsyncClient:
        return httpx.AsyncClient(base_url=url, timeout=0.5, limits=httpx.Limits(max_connections=200))

    return create_app(
        os.environ["DATABASE_URL"],
        bank(os.environ["PAYER_BANK_URL"]),
        bank(os.environ["PAYEE_BANK_URL"]),
        os.environ.get("DESIGN", "journal"),
    )
