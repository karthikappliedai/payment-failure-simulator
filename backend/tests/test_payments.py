import time

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient

from payments.app import create_app
from payments.bank import create_bank


class Network(httpx.AsyncBaseTransport):
    """Calls a bank in this process. `plan` says what happens to each request in turn."""

    def __init__(self, bank):
        self.inner, self.plan, self.calls = httpx.ASGITransport(app=bank), [], []

    async def handle_async_request(self, request):
        self.calls.append(request.url.path)
        fate = self.plan.pop(0) if self.plan else "ok"
        if fate == "lose request":
            raise httpx.ReadTimeout("lost", request=request)
        reply = await self.inner.handle_async_request(request)
        if fate == "lose reply":
            raise httpx.ReadTimeout("no answer", request=request)
        return reply


class World:
    def __init__(self, new_database, design):
        self.dsns = {role: new_database() for role in ("app", "payer", "payee")}
        self.banks = {role: create_bank(self.dsns[role]) for role in ("payer", "payee")}
        self.net = {role: Network(bank) for role, bank in self.banks.items()}
        self.design = design
        with psycopg.connect(self.dsns["payer"]) as a, psycopg.connect(self.dsns["payee"]) as b:
            a.execute("INSERT INTO accounts VALUES ('customer', 5000, false), ('poor', 100, false)")
            b.execute("INSERT INTO accounts VALUES ('merchant', 5000, false), ('gone', 5000, true)")

    def app(self):
        clients = [httpx.AsyncClient(transport=self.net[r], base_url="http://bank") for r in ("payer", "payee")]
        return TestClient(create_app(self.dsns["app"], *clients, design=self.design))

    def balances(self, payer="customer", payee="merchant"):
        found = []
        for role, account in (("payer", payer), ("payee", payee)):
            with psycopg.connect(self.dsns[role]) as db:
                found.append(db.execute("SELECT balance FROM accounts WHERE id = %s", (account,)).fetchone()[0])
        return tuple(found)


@pytest.fixture
def world(new_database, request):
    w = World(new_database, getattr(request, "param", "journal"))
    yield w
    for bank in w.banks.values():
        bank.state.pool.close()


def pay(app, payer="customer", payee="merchant", amount=500, id="p1"):
    return app.post("/payments", json={"id": id, "payer": payer, "payee": payee, "amount": amount})


def test_a_payment_moves_money_once_however_often_it_is_sent(world):
    with world.app() as app:
        assert [pay(app).json()["status"] for _ in range(3)] == ["PAID"] * 3
        assert app.get("/payments/p1").json()["status"] == "PAID"
    assert world.balances() == (4500, 5500)


def test_a_closed_account_means_a_refund(world):
    with world.app() as app:
        assert pay(app, payee="gone").json()["status"] == "FAILED"
    assert world.balances(payee="gone") == (5000, 5000)


def test_too_little_money_or_an_unknown_payee_moves_nothing(world):
    with world.app() as app:
        assert pay(app, payer="poor").json()["status"] == "FAILED"
        assert pay(app, payee="nobody", id="p2").json()["status"] == "FAILED"
    assert world.balances(payer="poor") == (100, 5000)
    assert world.balances() == (5000, 5000)


def test_the_same_id_for_a_different_payment_is_refused(world):
    with world.app() as app:
        pay(app)
        assert pay(app, amount=900).status_code == 409


@pytest.mark.parametrize("fate", ["lose request", "lose reply"])
@pytest.mark.parametrize("bank", ["payer", "payee"])
def test_silence_is_followed_by_the_same_question(world, bank, fate):
    world.net[bank].plan = [fate, fate]
    with world.app() as app:
        assert pay(app).json()["status"] == "PAID"
    assert world.balances() == (4500, 5500)


@pytest.mark.parametrize("state,debited", [("DEBIT", False), ("DEBIT", True), ("CREDIT", True)])
def test_a_restart_finishes_what_a_crash_left_behind(world, state, debited):
    """The customer never asks again; the journal alone must finish the job."""
    with world.app():
        pass  # creates the tables
    if debited:
        with TestClient(world.banks["payer"]) as bank:
            bank.post("/debit", json={"payment": "p1", "account": "customer", "amount": 500, "key": "p1:debit"})
    with psycopg.connect(world.dsns["app"]) as db:
        db.execute(
            "INSERT INTO payments VALUES ('p1', 'customer', 'merchant', 500, %s, now() - interval '1 minute')", (state,)
        )
    with world.app() as app:
        for _ in range(50):
            if app.get("/payments/p1").json()["status"] == "PAID":
                break
            time.sleep(0.1)
    assert world.balances() == (4500, 5500)


@pytest.mark.parametrize("world", ["refund"], indirect=True)
def test_refund_on_timeout_creates_money(world):
    """The mistake this project is about, reproduced on a real database."""
    world.net["payee"].plan = ["lose reply"]
    with world.app() as app:
        assert pay(app).json()["status"] == "FAILED"
    assert world.balances() == (5000, 5500)
