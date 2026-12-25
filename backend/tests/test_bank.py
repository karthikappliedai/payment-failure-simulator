import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from hypothesis import given, settings
from hypothesis import strategies as st

from payments.bank import create_bank


@pytest.fixture(scope="module")
def bank(new_database):
    api = create_bank(new_database())
    with TestClient(api) as client:
        yield client
    api.state.pool.close()


def account(bank, balance=1000, closed=False) -> str:
    id = uuid.uuid4().hex
    with bank.app.state.pool.connection() as db:
        db.execute("INSERT INTO accounts VALUES (%s, %s, %s)", (id, balance, closed))
    return id


def send(bank, kind, account, amount, key=None):
    return bank.post(f"/{kind}", json={"payment": "p", "account": account, "amount": amount, "key": key})


def balance(bank, account):
    return bank.get(f"/accounts/{account}").json()["balance"]


def test_the_same_key_moves_money_once(bank):
    a, key = account(bank), uuid.uuid4().hex
    assert [send(bank, "debit", a, 400, key).json() for _ in range(3)] == [{"accepted": True}] * 3
    assert balance(bank, a) == 600


def test_twenty_copies_at_the_same_moment_move_money_once(bank):
    a, key = account(bank), uuid.uuid4().hex
    with ThreadPoolExecutor(20) as many:
        replies = list(many.map(lambda _: send(bank, "debit", a, 400, key).json(), range(20)))
    assert replies == [{"accepted": True}] * 20
    assert balance(bank, a) == 600


def test_an_account_cannot_be_overdrawn_by_racing_debits(bank):
    a = account(bank, 1000)
    with ThreadPoolExecutor(10) as many:
        replies = list(many.map(lambda _: send(bank, "debit", a, 300).json()["accepted"], range(10)))
    assert (sum(replies), balance(bank, a)) == (3, 100)


def test_a_refusal_is_remembered_even_if_the_account_reopens(bank):
    a, key = account(bank, closed=True), uuid.uuid4().hex
    assert send(bank, "credit", a, 500, key).json() == {"accepted": False}
    with bank.app.state.pool.connection() as db:
        db.execute("UPDATE accounts SET closed = false WHERE id = %s", (a,))
    assert send(bank, "credit", a, 500, key).json() == {"accepted": False}
    assert balance(bank, a) == 1000


def test_a_key_cannot_be_reused_for_something_else(bank):
    a, key = account(bank), uuid.uuid4().hex
    send(bank, "debit", a, 100, key)
    assert send(bank, "debit", a, 200, key).status_code == 409
    assert send(bank, "credit", a, 100, key).status_code == 409


def test_bad_requests_are_refused(bank):
    a = account(bank)
    assert send(bank, "debit", a, 0).status_code == 422
    assert send(bank, "debit", a, -5).status_code == 422
    assert send(bank, "debit", "nobody", 5).status_code == 404


step = st.tuples(st.sampled_from(["debit", "credit"]), st.integers(1, 900), st.integers(0, 5))


@settings(max_examples=60, deadline=None)
@given(st.lists(step, max_size=15))
def test_any_sequence_matches_a_simple_model(bank, steps):
    """Each number doubles as a request: using it again must repeat the first answer and move nothing."""
    a, prefix, expected, first = account(bank), uuid.uuid4().hex, 1000, {}
    for kind, amount, n in steps:
        kind, amount, answer = first.get(n, (kind, amount, None))
        if answer is None:
            answer = kind == "credit" or expected >= amount
            first[n] = (kind, amount, answer)
            if answer:
                expected += amount if kind == "credit" else -amount
        assert send(bank, kind, a, amount, f"{prefix}:{n}").json() == {"accepted": answer}
    assert balance(bank, a) == expected
