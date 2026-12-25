# Lose the ₹500

Alice sends Bob ₹500. The money leaves her bank, and then something breaks. Where is it?

This is a small simulator for that question. It runs one payment between two banks, lets you lose, repeat or delay any message and crash any server, and shows whether the money survived. The same payment is written 21 ways: 13 built around a common mistake, 2 that hold up, and 6 written by AI models.

![A repeated "Take ₹500" message charges Alice twice, and ₹500 goes missing](docs/screenshot.png)

**Try it:** open `index.html`. There is nothing to install.

## What it found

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

## How it works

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

## The AI-written versions

On 25 December 2026, Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 each answered the brief in [ai/SPEC.md](ai/SPEC.md) twice, without seeing the simulator. The raw answers are in [ai/answers.json](ai/answers.json). The brief described retries, restarts and a phone that may never come back. It did not say that messages can be repeated or arrive late.

Five of the six were never broken. The sixth can lose ₹500 when a reply goes missing and the phone is off, because it relies on a background loop that starts only after a restart here. The brief implied that but did not spell it out. If the loop also ran at first boot, this version would pass too. Six answers are far too few to rank models.

## Limits

- It models one payment, two banks and a reliable disk. It is not a real payment network and not a proof.
- "Every fault" means every message lost, repeated (20, 300 or 1,500 ms later) or late (300 or 1,500 ms), every server crashed just before and after each thing it did, and Alice's phone going off for good at the same kind of moments.
- The phone keeps the first final answer it hears. A later answer that contradicts it is not counted.
- Some random storms aim at messages that are never sent, so they change nothing.
- Crashed servers return after 200 ms. Longer outages are not tested.
- Bugs that need several payments at once are out of scope.

## Related work

- [Safe by Accident](https://arxiv.org/abs/2611.10585) crash-tests AI-written backend code at a much larger scale, with one database. This project looks at two separate banks and at lost, repeated and late messages.
- [TigerBeetle's simulator](https://tigerbeetle.com/blog/2023-07-11-we-put-a-distributed-database-in-the-browser) put deterministic testing of a real database in the browser.
