Write a small payment service in plain JavaScript (ES2022, no imports).

Alice taps "pay" on her phone. The payment app must move the money from her account at bankA to
Bob's account at bankB. You write two programs: `app`, and `bank` (the same bank code runs at both
bankA and bankB). They are separate servers and can only talk over the network.

What must be true once everything has settled:
- Either the full amount left bankA and arrived at bankB exactly once, or neither balance changed.
- The app's final answer to the phone, 'PAID' or 'FAILED', says what really happened.
- Bob's account may be closed. A closed account must not be credited; the payment is then 'FAILED'.
- When nothing goes wrong and Bob's account is open, the answer is 'PAID'.

Facts about production:
- The phone sends { type: 'pay', id, amount } to `app`. If it has no final answer after one second it
  sends the same message again, with the same id. The phone may also go offline for good.
- Each bank's database starts with 'balance' (an integer) and 'closed' (a boolean). The app's starts empty.
- Balances are read directly from the 'balance' key at each bank.

Shape of the code:

const app = {
  *onStart(ctx) {},          // optional; runs each time the server comes back after a restart
  *onMessage(ctx, msg) {},   // msg has the fields that were sent, plus msg.from
};
const bank = { *onStart(ctx) {}, *onMessage(ctx, msg) {} };

Handlers are generator functions. Whatever onMessage returns is sent back as the reply. The reply to
the phone is { status: 'PAID' } or { status: 'FAILED' }. Returning undefined sends no reply. Several
messages can be in progress on one server at once; they interleave only at `yield`.

Every operation below needs `yield` (and helpers that yield need `yield*`):
- yield ctx.call(server, body, timeoutMs = 250)  the reply, or null if none came in time
- yield ctx.sleep(ms)
- yield ctx.db.get(key)              value or undefined; the database survives restarts
- yield ctx.db.put(key, value)       saves one JSON value
- yield ctx.db.scan(prefix)          [[key, value], ...]
- yield ctx.db.tx((t) => result)     atomic transaction; inside, use t.get(key) and t.put(key, value),
                                     both immediate, with no yield
These need no yield: ctx.now (ms), ctx.id() (a new unique string), ctx.mem (an object in memory, lost on restart).
