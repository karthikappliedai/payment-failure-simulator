"""One bank: accounts, a ledger, and a promise that each request key moves money at most once."""

import os
import uuid

from fastapi import FastAPI, HTTPException
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field

SCHEMA = """
CREATE TABLE IF NOT EXISTS accounts (
    id      text PRIMARY KEY,
    balance bigint NOT NULL CHECK (balance >= 0),
    closed  boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS ledger (
    key        text PRIMARY KEY,
    payment    text NOT NULL,
    account    text NOT NULL REFERENCES accounts,
    amount     bigint NOT NULL,          -- negative for a debit
    accepted   boolean NOT NULL,         -- refusals are kept too, so the answer never changes
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_payment ON ledger (payment);
"""


class Entry(BaseModel):
    payment: str
    account: str
    amount: int = Field(gt=0, description="paise")
    key: str | None = Field(None, description="Same key, same request. Leave it out and repeats are not spotted.")


def create_bank(dsn: str) -> FastAPI:
    pool = ConnectionPool(dsn, min_size=1, max_size=10, open=True)
    pool.wait(timeout=30)
    with pool.connection() as db:
        db.execute("SELECT pg_advisory_xact_lock(1)")  # two copies may start together
        db.execute(SCHEMA)

    api = FastAPI(title="Bank")
    api.state.pool = pool

    def post(entry: Entry, amount: int) -> dict:
        key = entry.key or str(uuid.uuid4())
        with pool.connection() as db:  # one transaction: the balance and the ledger row land together
            account = db.execute(
                "SELECT balance, closed FROM accounts WHERE id = %s FOR UPDATE", (entry.account,)
            ).fetchone()
            if account is None:
                raise HTTPException(404, "No such account")
            before = db.execute("SELECT account, amount, accepted FROM ledger WHERE key = %s", (key,)).fetchone()
            if before:
                if before[:2] != (entry.account, amount):
                    raise HTTPException(409, "This key was already used for a different request")
                return {"accepted": before[2]}
            balance, closed = account
            accepted = balance >= -amount if amount < 0 else not closed
            if accepted:
                db.execute("UPDATE accounts SET balance = balance + %s WHERE id = %s", (amount, entry.account))
            db.execute(
                "INSERT INTO ledger (key, payment, account, amount, accepted) VALUES (%s, %s, %s, %s, %s)",
                (key, entry.payment, entry.account, amount, accepted),
            )
        return {"accepted": accepted}

    @api.post("/debit")
    def debit(entry: Entry) -> dict:
        return post(entry, -entry.amount)

    @api.post("/credit")
    def credit(entry: Entry) -> dict:
        return post(entry, entry.amount)

    @api.get("/accounts/{account}")
    def balance(account: str) -> dict:
        with pool.connection() as db:
            row = db.execute("SELECT balance, closed FROM accounts WHERE id = %s", (account,)).fetchone()
        if row is None:
            raise HTTPException(404, "No such account")
        return {"id": account, "balance": row[0], "closed": row[1]}

    @api.get("/health")
    def health() -> dict:
        return {"ok": True}

    return api


def from_env() -> FastAPI:
    api = create_bank(os.environ["DATABASE_URL"])
    # For demos: DEMO_ACCOUNTS="customer=10000000 poor=10000" opens accounts that do not exist yet.
    for item in os.environ.get("DEMO_ACCOUNTS", "").split():
        name, balance = item.split("=")
        with api.state.pool.connection() as db:
            db.execute(
                "INSERT INTO accounts (id, balance) VALUES (%s, %s) ON CONFLICT DO NOTHING", (name, int(balance))
            )
    return api
