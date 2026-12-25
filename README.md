# Payment: try to lose the ₹500

[![CI](https://github.com/karthikappliedai/payment-failure-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/karthikappliedai/payment-failure-simulator/actions/workflows/ci.yml)

Alice sends Bob ₹500. The money leaves her bank, and then a server dies. Where is it?

This repository answers that twice: with a **payment system in Python** that keeps the money right while its servers are being killed, and with a **simulator in the browser** where you can break 21 versions of the same payment yourself.

**[Play with the live simulator](https://karthikappliedai.github.io/payment-failure-simulator/)**

**Built with:** Python, FastAPI, PostgreSQL, asyncio, httpx, Docker Compose, pytest, Hypothesis, GitHub Actions, JavaScript

![A repeated "Take ₹500" message charges Alice twice, and ₹500 goes missing](docs/screenshot.png)

## The payment system

```mermaid
flowchart LR
    C[Customer's phone] -->|POST /payments| P[Payment service]
    P -->|debit, refund| A[Payer's bank]
    P -->|credit| B[Payee's bank]
    P --- PJ[(Journal)]
    A --- AL[(Ledger)]
    B --- BL[(Ledger)]
```

There are three services with three separate PostgreSQL databases, so no single transaction can cover a payment. Four rules keep the money right:

1. **The journal comes first.** Each step is saved before the next one starts ([app.py](backend/payments/app.py)).
2. **One key per step, forever.** The bank saves the key, the balance and its answer in one transaction, so a repeated request gets the same answer and moves nothing ([bank.py](backend/payments/bank.py)).
3. **Silence is not a no.** The service keeps asking until it gets a definite answer, and refunds only after a refusal ([designs.py](backend/payments/designs.py)).
4. **Recovery does not need the customer.** After a crash, a worker finishes every payment the journal shows as incomplete.

### Trying to lose the money for real

[chaos.py](backend/payments/chaos.py) starts the services as separate processes and sends payments through a [network that loses, repeats and delays requests](backend/payments/proxy.py). It kills a random service with `SIGKILL` about once a second, then audits both ledgers with SQL.

One run of 400 payments per design:

| Design | Payments that lost money | Created money | Charged twice | Told the wrong result | Books off by |
|---|---|---|---|---|---|
| Hope for the best: no keys, no notes | 134 | 17 | 19 | 16 | ₹69,500 missing |
| Refund on timeout: silence is treated as a no | 0 | 43 | 0 | 0 | ₹21,500 too much |
| Write it down first: journal, steady keys, recovery | 0 | 0 | 0 | 0 | ₹0 |

"Write it down first" was run five times: 2,000 payments, 35 kills, and no payment wrong. Real processes are not repeatable to the millisecond, so your counts will differ. The raw results are in [backend/results.json](backend/results.json).

### Run it

With Docker:

```sh
docker compose up --build            # then open http://localhost:8080/docs
docker compose run --rm chaos        # try to lose the money
```

Send a payment, then send it again. The money moves once:

```sh
curl localhost:8080/payments -H 'content-type: application/json' \
  -d '{"id":"p1","payer":"alice","payee":"bob","amount":50000}'
```

Without Docker, using Python 3.11 or later and any PostgreSQL server you can create databases on:

```sh
cd backend && pip install -e '.[dev]'
export DATABASE_URL=postgresql://localhost/postgres
pytest                               # 19 tests
python -m payments.chaos             # about 20 seconds
```

The tests cover 20 copies of one request arriving together, debits racing for the same balance, lost replies at every step, and restarts halfway through a payment. A property-based test checks the bank against a simple model.

### What is left out

There is no login, no TLS between services and no reversal of a completed payment. PostgreSQL itself is never killed, so this relies on its own durability. It is a demonstration, not something to run real money through.

## The simulator

The [live page](https://karthikappliedai.github.io/payment-failure-simulator/) runs one payment and lets you lose, repeat or delay any message and crash any server. The payment is written 21 ways: 13 built around a common mistake, 2 that hold up, and 6 written by AI models. To run it locally, open `index.html`.

### What it found

Each design was run against every single fault, every pair of faults, and 200,000 random storms of up to six faults. Runs cover three cases: all in order, Bob’s account closed, and Alice short of money.

<!-- table -->
| Design | The mistake | Fewest faults to break it | Runs that go wrong with one fault |
|---|---|---|---|
| Hope for the best | Has no plan for a missing answer, and the bank cannot spot a repeat. | 1 | 62 of 163 |
| Retry until it works | The bank cannot tell a retry from a new payment. | 1 | 50 of 163 |
| Say yes early | Bob’s bank can still refuse, and Alice has already been told it worked. | 0: a closed account is enough | 84 of 186 |
| Pay Bob first | Alice may not have the money, and by then Bob has been paid. | 0: Alice being short of money is enough | 55 of 146 |
| New key on every retry | Every retry gets a new key, so the bank treats it as a new payment. | 1 | 38 of 165 |
| Keys kept in a cache | The key is noted after the money moves, and a restart forgets every key. | 1 | 9 of 163 |
| Move money, then note the key | The money and the note are saved separately. | 1 | 12 of 173 |
| Keys that expire | A copy that turns up after that second looks like a new payment. | 1 | 19 of 165 |
| Hold that expires | The hold lasts half a second. Collect too late and Bob is paid with nobody’s money. | 1 | 25 of 183 |
| Refund on timeout | Silence is not a no. Bob may already have the money. | 1 | 6 of 165 |
| Check, then refund | “Not here” can mean “not here yet”. | 1 | 2 of 165 |
| Same key, no notes | Only Alice’s phone remembers the payment. If the app crashes and the phone is off, it is forgotten halfway. | 2 | 0 of 165 |
| Write it down afterwards | If the app crashes just before the note and Alice’s phone is off, the money is stuck in between. | 2 | 0 of 180 |
| Cancel, then refund | None found | Not broken | 0 of 192 |
| Write it down first | None found | Not broken | 0 of 192 |
<!-- end -->

Three results worth knowing:

- **Checking before you refund is not enough.** "Did the money arrive?" can get the answer "no" while the payment is still on its way. Two fixes work here: keep retrying with the same key until Bob's bank gives a definite answer, or make it refuse the payment for good and then refund.
- **A totals check can miss a double charge.** If Alice is charged twice and Bob is paid twice, the books balance perfectly.
- **Retries with steady keys survive any single fault without a journal,** as long as the bank saves the key together with the balance and never forgets it. The gap shows only when the app crashes *and* the customer's phone goes away.

Several designs share that last gap as well as their own mistake. "Say yes early" and "Pay Bob first" already fail one case with no fault at all, so their one-fault counts are not comparable with the rest.

### How it works

- **Deterministic.** Time, network, disk and crashes all run on one event queue ([src/sim.js](src/sim.js)). The same faults always give the same run, so every failure is a link you can share.
- **Designs are ordinary code.** They are generator functions, and `yield` marks each point where time passes and things can go wrong ([src/designs.js](src/designs.js)).
- **The judge is arithmetic.** A payment must move exactly ₹0 or ₹500, both banks must agree, nobody may be overdrawn, and Alice must be told what really happened.
- **The search is systematic.** It tries every fault position on a grid, then every pair, and reduces random failures to the faults that matter ([src/search.js](src/search.js)).

```sh
npm test          # 22 tests, including fresh runs of the published one-fault and two-fault counts
npm run bench     # re-run the measurements (under a minute on 8 cores)
npm run build     # rebuild index.html
```

It needs Node 20 or later and has no dependencies.

### The AI-written versions

On 25 December 2026, Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 each answered the brief in [ai/SPEC.md](ai/SPEC.md) twice, without seeing the simulator. The raw answers are in [ai/answers.json](ai/answers.json). The brief described retries, restarts and a phone that may never come back. It did not say that messages can be repeated or arrive late.

Five of the six were never broken. The sixth can lose ₹500 when a reply goes missing and the phone is off, because it relies on a background loop that starts only after a restart here. The brief implied that but did not spell it out. If the loop also ran at first boot, this version would pass too. Six answers are far too few to rank models.

### Limits of the simulator

- It models one payment, two banks and a reliable disk. It is not a real payment network and not a proof.
- "Every fault" means every message lost, repeated (20, 300 or 1,500 ms later) or late (300 or 1,500 ms), every server crashed just before and after each thing it did, and Alice's phone going off for good at the same kind of moments.
- The phone keeps the first final answer it hears. A later answer that contradicts it is not counted.
- Some random storms aim at messages that are never sent, so they change nothing.
- Crashed servers return after 200 ms. Longer outages are not tested.
- Bugs that need several payments at once are out of scope.

## Related work

- [Safe by Accident](https://arxiv.org/abs/2611.10585) crash-tests AI-written backend code at a much larger scale, with one database. This project looks at two separate banks and at lost, repeated and late messages.
- [TigerBeetle's simulator](https://tigerbeetle.com/blog/2023-07-11-we-put-a-distributed-database-in-the-browser) put deterministic testing of a real database in the browser.
