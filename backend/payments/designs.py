"""Three ways to move the money. Only the last one is safe."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx

PAID, FAILED = "PAID", "FAILED"
FINAL = (PAID, FAILED)


@dataclass(frozen=True)
class Payment:
    id: str
    payer: str
    payee: str
    amount: int
    state: str = "DEBIT"


class Banks:
    """Talks to both banks. None means no answer: the money may or may not have moved."""

    def __init__(self, payer_bank: httpx.AsyncClient, payee_bank: httpx.AsyncClient):
        self.payer_bank, self.payee_bank = payer_bank, payee_bank

    async def _ask(self, bank: httpx.AsyncClient, path: str, p: Payment, account: str, key: str | None) -> bool | None:
        body = {"payment": p.id, "account": account, "amount": p.amount, "key": key}
        try:
            reply = await bank.post(path, json=body)
        except httpx.HTTPError:
            return None
        if reply.status_code == 404:
            return False  # there is no such account, and there was none a moment ago
        return reply.json()["accepted"] if reply.status_code == 200 else None

    async def debit(self, p: Payment, key: str | None = None) -> bool | None:
        return await self._ask(self.payer_bank, "/debit", p, p.payer, key)

    async def credit(self, p: Payment, key: str | None = None) -> bool | None:
        return await self._ask(self.payee_bank, "/credit", p, p.payee, key)

    async def refund(self, p: Payment, key: str | None = None) -> bool | None:
        return await self._ask(self.payer_bank, "/credit", p, p.payer, key)


async def until_answered(ask: Callable[[], Awaitable[bool | None]]) -> bool:
    wait = 0.05
    while (answer := await ask()) is None:
        await asyncio.sleep(wait)
        wait = min(wait * 2, 1.0)
    return answer


async def hope(banks: Banks, p: Payment, save) -> str:
    """No keys and no notes. A missing answer counts as a failure."""
    if not await banks.debit(p):
        return FAILED
    credited = await banks.credit(p)
    if credited:
        return PAID
    if credited is False:
        await banks.refund(p)
    return FAILED


async def refund_on_timeout(banks: Banks, p: Payment, save) -> str:
    """Steady keys, but silence from the payee's bank is treated as a no."""
    if not await until_answered(lambda: banks.debit(p, f"{p.id}:debit")):
        return FAILED
    if await banks.credit(p, f"{p.id}:credit"):
        return PAID
    await until_answered(lambda: banks.refund(p, f"{p.id}:refund"))
    return FAILED


async def journal(banks: Banks, p: Payment, save) -> str:
    """Every step is saved before the next one starts, and only a definite no leads to a refund.

    Safe to run twice at once for the same payment: the banks give the same answer to the same key.
    """
    state = p.state
    if state == "DEBIT":
        debited = await until_answered(lambda: banks.debit(p, f"{p.id}:debit"))
        state = await save(p.id, state, "CREDIT" if debited else FAILED)
    if state == "CREDIT":
        credited = await until_answered(lambda: banks.credit(p, f"{p.id}:credit"))
        state = await save(p.id, state, PAID if credited else "REFUND")
    if state == "REFUND":
        await until_answered(lambda: banks.refund(p, f"{p.id}:refund"))
        state = await save(p.id, state, FAILED)
    return state


DESIGNS = {"hope": hope, "refund": refund_on_timeout, "journal": journal}
