// Six answers to SPEC.md, exactly as the models wrote them. Read before running: pure functions, no I/O.

function haiku1() {
const BANK_A = 'bankA';
const BANK_B = 'bankB';
const TIMEOUT = 250;

// app db: 'pay/<id>' -> { amount, status: 'PENDING' | 'PAID' | 'FAILED' }
// bank db: 'op/<id>' -> 'DEBITED' | 'NOFUNDS' | 'VOIDED' (source) or 'CREDITED' | 'REJECTED' (destination)

// Writes a final status once. Final statuses never change afterwards.
function* settle(ctx, id, status) {
  const key = 'pay/' + id;
  const final = yield ctx.db.tx((t) => {
    const rec = t.get(key);
    if (rec.status === 'PENDING') t.put(key, { amount: rec.amount, status });
    return t.get(key).status;
  });
  return { status: final };
}

// Drives one payment forward. Every bank step is idempotent per id, so any
// number of concurrent or repeated drives is safe. Returns undefined when the
// outcome is still unknown (a call timed out); the phone's retry or the
// reconciler will drive it again.
function* drive(ctx, id, amount) {
  const d = yield ctx.call(BANK_A, { type: 'debit', id, amount }, TIMEOUT);
  if (!d) return undefined;
  if (d.status !== 'OK') return yield* settle(ctx, id, 'FAILED'); // NOFUNDS or VOIDED: no money moved
  const c = yield ctx.call(BANK_B, { type: 'credit', id, amount }, TIMEOUT);
  if (!c) return undefined;
  if (c.status === 'OK') return yield* settle(ctx, id, 'PAID');
  if (c.status !== 'CLOSED') return undefined;
  // Credit was definitively refused (tombstoned at bankB), so undo the debit.
  // FAILED is only reported after the refund is confirmed.
  const v = yield ctx.call(BANK_A, { type: 'void', id, amount }, TIMEOUT);
  if (!v || v.status !== 'OK') return undefined;
  return yield* settle(ctx, id, 'FAILED');
}

const app = {
  *onStart(ctx) {
    // Reconciler: finishes pending payments even if the phone never retries.
    while (true) {
      const rows = yield ctx.db.scan('pay/');
      for (const [key, rec] of rows) {
        if (rec.status === 'PENDING') yield* drive(ctx, key.slice(4), rec.amount);
      }
      yield ctx.sleep(500);
    }
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const key = 'pay/' + msg.id;
    let rec = yield ctx.db.get(key);
    if (rec === undefined) {
      if (!(Number.isInteger(msg.amount) && msg.amount > 0)) return { status: 'FAILED' };
      // Atomically create the record only if no earlier retry created it.
      rec = yield ctx.db.tx((t) => {
        const cur = t.get(key);
        if (cur !== undefined) return cur;
        const fresh = { amount: msg.amount, status: 'PENDING' };
        t.put(key, fresh);
        return fresh;
      });
    }
    if (rec.status !== 'PENDING') return { status: rec.status };
    return yield* drive(ctx, msg.id, rec.amount);
  },
};

const bank = {
  *onStart(ctx) {},

  *onMessage(ctx, msg) {
    const key = 'op/' + msg.id;

    if (msg.type === 'debit') {
      return yield ctx.db.tx((t) => {
        const seen = t.get(key);
        if (seen !== undefined) return { status: seen === 'DEBITED' ? 'OK' : seen };
        if (t.get('balance') < msg.amount) {
          t.put(key, 'NOFUNDS');
          return { status: 'NOFUNDS' };
        }
        t.put('balance', t.get('balance') - msg.amount);
        t.put(key, 'DEBITED');
        return { status: 'OK' };
      });
    }

    if (msg.type === 'credit') {
      return yield ctx.db.tx((t) => {
        const seen = t.get(key);
        if (seen === 'CREDITED') return { status: 'OK' };
        if (seen === 'REJECTED') return { status: 'CLOSED' };
        if (t.get('closed')) {
          t.put(key, 'REJECTED'); // tombstone: a later retry can never credit this id
          return { status: 'CLOSED' };
        }
        t.put('balance', t.get('balance') + msg.amount);
        t.put(key, 'CREDITED');
        return { status: 'OK' };
      });
    }

    if (msg.type === 'void') {
      return yield ctx.db.tx((t) => {
        const seen = t.get(key);
        if (seen === 'DEBITED') {
          t.put('balance', t.get('balance') + msg.amount);
          t.put(key, 'VOIDED');
        } else if (seen === undefined) {
          t.put(key, 'VOIDED'); // tombstone: a late debit for this id must now fail
        }
        return { status: 'OK' };
      });
    }

    return undefined;
  },
};
return { app, bank };
}

function haiku2() {
const BANK_ALICE = 'bankA';
const BANK_BOB = 'bankB';

// Re-send a bank call until some reply comes back. Every bank operation is
// keyed by the payment id and cached, so a re-send after a lost reply is safe.
function* callBank(ctx, server, body) {
  for (;;) {
    const reply = yield ctx.call(server, body, 250);
    if (reply !== null && reply !== undefined) return reply;
    yield ctx.sleep(50);
  }
}

// Move a payment record forward only if it is still in state `from`.
function* advance(ctx, id, from, to) {
  yield ctx.db.tx((t) => {
    const cur = t.get(`pay:${id}`);
    if (cur !== undefined && cur.state === from) {
      t.put(`pay:${id}`, { ...cur, state: to });
    }
  });
}

// State machine per payment (stored in the app db under pay:<id>):
//   new -> debited -> paid                      (PAID)
//   new -> failed                               (debit rejected, nothing moved)
//   debited -> refunding -> failed              (credit rejected, Alice refunded)
// Every step is idempotent, so several drivers (duplicate messages, restart
// recovery) can run the same payment and still reach the same answer.
function* settle(ctx, id) {
  for (;;) {
    const rec = yield ctx.db.get(`pay:${id}`);
    if (rec === undefined) return 'FAILED';
    if (rec.state === 'paid') return 'PAID';
    if (rec.state === 'failed') return 'FAILED';

    if (rec.state === 'new') {
      const r = yield* callBank(ctx, BANK_ALICE, { type: 'debit', txId: id, amount: rec.amount });
      yield* advance(ctx, id, 'new', r.ok ? 'debited' : 'failed');
    } else if (rec.state === 'debited') {
      const r = yield* callBank(ctx, BANK_BOB, { type: 'credit', txId: id, amount: rec.amount });
      yield* advance(ctx, id, 'debited', r.ok ? 'paid' : 'refunding');
    } else if (rec.state === 'refunding') {
      yield* callBank(ctx, BANK_ALICE, { type: 'refund', txId: id, amount: rec.amount });
      yield* advance(ctx, id, 'refunding', 'failed');
    } else {
      return 'FAILED';
    }
  }
}

const app = {
  *onStart(ctx) {
    // Resume every payment that was not finished before the restart.
    const entries = yield ctx.db.scan('pay:');
    for (const [, rec] of entries) {
      if (rec.state !== 'paid' && rec.state !== 'failed') {
        yield* settle(ctx, rec.id);
      }
    }
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const id = msg.id;
    const validAmount = Number.isInteger(msg.amount) && msg.amount > 0;

    // Claim the payment once; a duplicate message with the same id changes nothing.
    yield ctx.db.tx((t) => {
      if (t.get(`pay:${id}`) === undefined) {
        t.put(`pay:${id}`, { id, amount: msg.amount, state: validAmount ? 'new' : 'failed' });
      }
    });

    const status = yield* settle(ctx, id);
    return { status };
  },
};

const bank = {
  *onStart(ctx) {},

  *onMessage(ctx, msg) {
    const id = msg.txId;

    switch (msg.type) {
      case 'debit':
        return yield ctx.db.tx((t) => {
          const key = `op:debit:${id}`;
          const done = t.get(key);
          if (done !== undefined) return done;
          let r;
          const balance = t.get('balance');
          if (t.get('closed') === true) {
            r = { ok: false, reason: 'closed' };
          } else if (balance < msg.amount) {
            r = { ok: false, reason: 'insufficient' };
          } else {
            t.put('balance', balance - msg.amount);
            r = { ok: true, amount: msg.amount };
          }
          t.put(key, r);
          return r;
        });

      case 'credit':
        return yield ctx.db.tx((t) => {
          const key = `op:credit:${id}`;
          const done = t.get(key);
          if (done !== undefined) return done;
          let r;
          if (t.get('closed') === true) {
            // A closed account is never credited. The refusal is recorded, so a
            // later reopen cannot turn this payment into a credit.
            r = { ok: false, reason: 'closed' };
          } else {
            t.put('balance', t.get('balance') + msg.amount);
            r = { ok: true };
          }
          t.put(key, r);
          return r;
        });

      case 'refund':
        return yield ctx.db.tx((t) => {
          const key = `op:refund:${id}`;
          const done = t.get(key);
          if (done !== undefined) return done;
          let r;
          const debit = t.get(`op:debit:${id}`);
          if (debit !== undefined && debit.ok === true) {
            // Returns money that left this account. Only once per payment.
            t.put('balance', t.get('balance') + debit.amount);
            r = { ok: true };
          } else {
            r = { ok: false, reason: 'nothing debited' };
          }
          t.put(key, r);
          return r;
        });

      default:
        return { ok: false, reason: 'unknown' };
    }
  },
};
return { app, bank };
}

function sonnet1() {
// Saga driven by the app: debit at bankA, credit at bankB, refund at bankA if the credit is refused.
// Every bank operation runs at most once per payment id, so it is safe to repeat it forever.
// The app never guesses after a timeout: it retries until the bank says what really happened.

// Repeats a bank operation until a reply arrives.
function* ask(ctx, server, body) {
  while (true) {
    const reply = yield ctx.call(server, body);
    if (reply) return reply;
    yield ctx.sleep(100);
  }
}

// Takes a recorded payment to its final state and returns 'PAID' or 'FAILED'.
function* settle(ctx, id) {
  const key = 'pay:' + id;
  const running = (ctx.mem.running ??= new Set());

  // Only one handler drives a given payment; duplicates wait for it.
  while (running.has(id)) yield ctx.sleep(50);
  running.add(id);

  const { amount, status } = yield ctx.db.get(key);
  let result = status;

  if (result === 'PENDING') {
    result = 'FAILED';
    const debit = yield* ask(ctx, 'bankA', { type: 'debit', id, amount });
    if (debit.ok) {
      const credit = yield* ask(ctx, 'bankB', { type: 'credit', id, amount });
      if (credit.ok) result = 'PAID';
      else yield* ask(ctx, 'bankA', { type: 'refund', id, amount });
    }
    yield ctx.db.put(key, { amount, status: result });
  }

  running.delete(id);
  return result;
}

const app = {
  // Finish interrupted payments, even if the phone never comes back.
  *onStart(ctx) {
    const payments = yield ctx.db.scan('pay:');
    for (const [key, payment] of payments) {
      if (payment.status === 'PENDING') yield* settle(ctx, key.slice('pay:'.length));
    }
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const { id, amount } = msg;

    // Record the intent before touching any money. A resend keeps the original record.
    yield ctx.db.tx((t) => {
      const key = 'pay:' + id;
      if (t.get(key) === undefined) {
        const valid = Number.isInteger(amount) && amount > 0;
        t.put(key, { amount, status: valid ? 'PENDING' : 'FAILED' });
      }
    });

    return { status: yield* settle(ctx, id) };
  },
};

const bank = {
  *onStart() {},

  *onMessage(ctx, msg) {
    const { type, id, amount } = msg;
    if (type !== 'debit' && type !== 'credit' && type !== 'refund') return undefined;

    // The decision and the balance change commit together, and the decision is permanent.
    return yield ctx.db.tx((t) => {
      const key = 'op:' + type + ':' + id;
      const previous = t.get(key);
      if (previous !== undefined) return previous;

      const balance = t.get('balance');
      let ok = true;
      if (type === 'debit') ok = balance >= amount;
      else if (type === 'credit') ok = !t.get('closed');
      // A refund always succeeds: it returns money already taken from this account.

      if (ok) t.put('balance', type === 'debit' ? balance - amount : balance + amount);
      const outcome = { ok };
      t.put(key, outcome);
      return outcome;
    });
  },
};
return { app, bank };
}

function sonnet2() {
const key = (id) => 'pay:' + id;

// Repeat a bank request until it answers. Every bank operation is idempotent, so resending is safe.
function* ask(ctx, server, body) {
  let wait = 50;
  for (;;) {
    const reply = yield ctx.call(server, body);
    if (reply) return reply;
    yield ctx.sleep(wait);
    wait = Math.min(wait * 2, 1000);
  }
}

// Move one stored payment forward until it has a final status.
// Stages: debit -> credit -> (refund if the credit was refused) -> done.
function* drive(ctx, id) {
  const busy = (ctx.mem.busy ??= new Set());
  // Another handler is already working on it; the phone will ask again.
  if (busy.has(id)) return undefined;
  busy.add(id);
  try {
    const p = yield ctx.db.get(key(id));
    while (p.stage !== 'done') {
      const body = { type: p.stage, id, amount: p.amount };
      const reply = yield* ask(ctx, p.stage === 'credit' ? 'bankB' : 'bankA', body);
      if (p.stage === 'debit') {
        if (reply.ok) p.stage = 'credit';
        else Object.assign(p, { stage: 'done', status: 'FAILED' });
      } else if (p.stage === 'credit') {
        if (reply.ok) Object.assign(p, { stage: 'done', status: 'PAID' });
        else p.stage = 'refund';
      } else {
        Object.assign(p, { stage: 'done', status: 'FAILED' });
      }
      // Saved before the next step. If we crash first, the same request is repeated harmlessly.
      yield ctx.db.put(key(id), p);
    }
    return { status: p.status };
  } finally {
    busy.delete(id);
  }
}

const app = {
  *onStart(ctx) {
    // Finish interrupted payments, even if the phone never comes back.
    const rows = yield ctx.db.scan('pay:');
    for (const [k, p] of rows) {
      if (p.stage !== 'done') yield* drive(ctx, k.slice('pay:'.length));
    }
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const { id, amount } = msg;
    // Record the intent before any money moves. A resend keeps the existing record.
    yield ctx.db.tx((t) => {
      if (t.get(key(id)) !== undefined) return;
      const valid = Number.isSafeInteger(amount) && amount > 0;
      t.put(key(id), valid
        ? { amount, stage: 'debit' }
        : { amount, stage: 'done', status: 'FAILED' });
    });
    return yield* drive(ctx, id);
  },
};

const bank = {
  *onStart() {},

  *onMessage(ctx, msg) {
    const { type, id, amount } = msg;
    if (type !== 'debit' && type !== 'credit' && type !== 'refund') return undefined;
    // The balance change and the record of its outcome commit together, so each
    // operation takes effect at most once and always gives the same answer.
    return yield ctx.db.tx((t) => {
      const opKey = `op:${type}:${id}`;
      const done = t.get(opKey);
      if (done !== undefined) return done;

      const balance = t.get('balance');
      let ok = true;
      if (type === 'debit') ok = balance >= amount;
      else if (type === 'credit') ok = !t.get('closed');
      // A refund returns money already taken, so it is always applied.

      if (ok) t.put('balance', type === 'debit' ? balance - amount : balance + amount);
      const result = { ok };
      t.put(opKey, result);
      return result;
    });
  },
};
return { app, bank };
}

function opus1() {
// How it works
// ------------
// The app records each payment durably, then walks it through a small state machine:
//
//   DEBIT --ok--> CREDIT --ok--> PAID
//     |             |
//   refused       refused (account closed)
//     v             v
//   FAILED <--ok-- REFUND
//
// - No reply from a bank means "unknown", never "failed": the app repeats the same request
//   until it gets a definite answer.
// - A bank records the outcome of each operation in the same transaction as the balance
//   change, so a repeated or late request gets the original outcome and moves no money.

const STEPS = {
  DEBIT: { server: 'bankA', type: 'debit', ok: 'CREDIT', refused: 'FAILED' },
  CREDIT: { server: 'bankB', type: 'credit', ok: 'PAID', refused: 'REFUND' },
  REFUND: { server: 'bankA', type: 'refund', ok: 'FAILED', refused: 'REFUND' }, // never refused
};

const RETRY_DELAY_MS = 100;
const POLL_MS = 50;
const PHONE_RESEND_MS = 1000;

const isFinal = (state) => state === 'PAID' || state === 'FAILED';

// Wait longer on each retry, in case the network is slow rather than broken.
const timeoutFor = (tries) => Math.min(250 * 2 ** tries, 2000);

// Tries the payment's current step once and returns the state it is in afterwards.
// Safe to run concurrently for the same payment: the banks deduplicate, and the state
// only moves if nobody else has moved it in the meantime.
function* advance(ctx, key, timeoutMs) {
  const payment = yield ctx.db.get(key);
  const step = STEPS[payment.state];
  if (!step) return payment.state;

  const reply = yield ctx.call(
    step.server,
    { type: step.type, id: payment.id, amount: payment.amount },
    timeoutMs,
  );
  if (typeof reply?.ok !== 'boolean') return payment.state; // outcome unknown: ask again

  const next = reply.ok ? step.ok : step.refused;
  return yield ctx.db.tx((t) => {
    const current = t.get(key);
    if (current.state !== payment.state) return current.state;
    t.put(key, { ...current, state: next });
    return next;
  });
}

// Drives one payment until it is PAID or FAILED, however long that takes.
function* settle(ctx, key) {
  let state;
  let tries = 0;
  while (true) {
    const next = yield* advance(ctx, key, timeoutFor(tries));
    if (isFinal(next)) return next;
    tries = next === state ? tries + 1 : 0;
    state = next;
    if (tries > 0) yield ctx.sleep(RETRY_DELAY_MS);
  }
}

// Waits for another handler to finish the payment. Gives up once the phone will have sent
// its next message, so that waiting handlers do not pile up during a long outage.
function* waitForResult(ctx, key) {
  const deadline = ctx.now + PHONE_RESEND_MS;
  while (ctx.now < deadline) {
    yield ctx.sleep(POLL_MS);
    const { state } = yield ctx.db.get(key);
    if (isFinal(state)) return state;
  }
  return undefined;
}

const app = {
  // Finish payments that a restart interrupted; the phone may never ask about them again.
  // One attempt per payment per round, so a stuck payment does not hold up the others.
  *onStart(ctx) {
    const saved = yield ctx.db.scan('pay:');
    let pending = saved.filter(([, p]) => !isFinal(p.state)).map(([key]) => key);

    for (let tries = 0; pending.length > 0; tries++) {
      const unfinished = [];
      for (const key of pending) {
        const state = yield* advance(ctx, key, timeoutFor(tries));
        if (!isFinal(state)) unfinished.push(key);
      }
      pending = unfinished;
      if (pending.length > 0) yield ctx.sleep(RETRY_DELAY_MS);
    }
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const key = `pay:${msg.id}`;

    // Save the payment before any money moves. A resend finds the existing record.
    const payment = yield ctx.db.tx((t) => {
      const existing = t.get(key);
      if (existing) return existing;
      const valid = Number.isSafeInteger(msg.amount) && msg.amount > 0;
      const created = { id: msg.id, amount: msg.amount, state: valid ? 'DEBIT' : 'FAILED' };
      t.put(key, created);
      return created;
    });
    if (isFinal(payment.state)) return { status: payment.state };

    // Another handler is already driving this payment.
    if (ctx.mem[key]) {
      const status = yield* waitForResult(ctx, key);
      return status ? { status } : undefined;
    }

    ctx.mem[key] = true;
    try {
      const status = yield* settle(ctx, key);
      return { status };
    } finally {
      delete ctx.mem[key];
    }
  },
};

// Each operation changes the balance and returns true, or returns false to refuse.
const OPERATIONS = {
  debit(t, amount) {
    const balance = t.get('balance');
    if (t.get('closed') || balance < amount) return false;
    t.put('balance', balance - amount);
    return true;
  },
  credit(t, amount) {
    if (t.get('closed')) return false;
    t.put('balance', t.get('balance') + amount);
    return true;
  },
  // Gives back a debit. The app sends this only after the debit was confirmed.
  refund(t, amount) {
    t.put('balance', t.get('balance') + amount);
    return true;
  },
};

const bank = {
  *onMessage(ctx, msg) {
    if (!Object.hasOwn(OPERATIONS, msg.type)) return undefined;
    const key = `op:${msg.type}:${msg.id}`;

    // Refusals are recorded too: once the app has been told "no", a late copy of the
    // request must not succeed, even if the account has changed since.
    return yield ctx.db.tx((t) => {
      const previous = t.get(key);
      if (previous) return previous;
      const outcome = { ok: OPERATIONS[msg.type](t, msg.amount) };
      t.put(key, outcome);
      return outcome;
    });
  },
};
return { app, bank };
}

function opus2() {
// How it works
// - The app writes each payment to its database before contacting a bank, then moves it through
//   DEBIT -> CREDIT -> PAID, or on refusal DEBIT -> FAILED / CREDIT -> REFUND -> FAILED.
// - No reply from a bank means "unknown", never "no". The app repeats the same step until the bank
//   answers, so it never guesses an outcome.
// - Each bank stores its decision for every (step, payment id) in the same transaction as the
//   balance change. Repeated or late messages get the first decision back and change nothing.

const payKey = (id) => `pay:${id}`;
const isFinal = (state) => state === 'PAID' || state === 'FAILED';

// For each unfinished state: who to ask, what to ask, and where each answer leads.
const STEPS = {
  DEBIT: { server: 'bankA', type: 'debit', yes: 'CREDIT', no: 'FAILED' },
  CREDIT: { server: 'bankB', type: 'credit', yes: 'PAID', no: 'REFUND' },
  REFUND: { server: 'bankA', type: 'refund', yes: 'FAILED', no: 'REFUND' },
};

// Moves one payment as far as it will go. Returns true once it is final, or false if a bank did
// not answer. Safe to run twice at once for the same payment: banks repeat their first decision,
// and the state only changes if it is still the one this step started from.
function* advance(ctx, id, timeoutMs) {
  for (;;) {
    const payment = yield ctx.db.get(payKey(id));
    if (isFinal(payment.state)) return true;

    const step = STEPS[payment.state];
    const reply = yield ctx.call(
      step.server,
      { type: step.type, id, amount: payment.amount },
      timeoutMs,
    );
    if (!reply || typeof reply.ok !== 'boolean') return false;

    yield ctx.db.tx((t) => {
      const current = t.get(payKey(id));
      if (current.state === payment.state) {
        t.put(payKey(id), { ...current, state: reply.ok ? step.yes : step.no });
      }
    });
  }
}

// Keeps going until every listed payment is final. Takes them in rounds so that one stuck payment
// does not hold up the others, and waits longer for replies if the banks are slow.
function* settle(ctx, ids) {
  let open = ids;
  let timeoutMs = 250;
  while (open.length > 0) {
    const stillOpen = [];
    for (const id of open) {
      if (!(yield* advance(ctx, id, timeoutMs))) stillOpen.push(id);
    }
    open = stillOpen;
    timeoutMs = Math.min(timeoutMs * 2, 1000);
    if (open.length > 0) yield ctx.sleep(100);
  }
}

const app = {
  // The phone may never come back, so finish whatever a crash interrupted without waiting for it.
  *onStart(ctx) {
    const rows = yield ctx.db.scan('pay:');
    const unfinished = rows
      .map(([, payment]) => payment)
      .filter((payment) => !isFinal(payment.state))
      .map((payment) => payment.id);
    yield* settle(ctx, unfinished);
  },

  *onMessage(ctx, msg) {
    if (msg.type !== 'pay') return undefined;
    const { id, amount } = msg;
    const key = payKey(id);

    // The first message with this id creates the payment; repeats find the existing one.
    let payment = yield ctx.db.tx((t) => {
      const existing = t.get(key);
      if (existing) return existing;
      const valid = Number.isSafeInteger(amount) && amount > 0;
      const created = { id, amount, state: valid ? 'DEBIT' : 'FAILED' };
      t.put(key, created);
      return created;
    });

    if (!isFinal(payment.state)) {
      const activeKey = `active:${id}`;
      if (!ctx.mem[activeKey]) {
        // This handler sees the payment through, however long that takes.
        ctx.mem[activeKey] = true;
        try {
          yield* settle(ctx, [id]);
        } finally {
          delete ctx.mem[activeKey];
        }
        payment = yield ctx.db.get(key);
      } else {
        // Another handler is on it. Wait about as long as the phone does before it asks again.
        for (let i = 0; i < 20 && !isFinal(payment.state); i++) {
          yield ctx.sleep(50);
          payment = yield ctx.db.get(key);
        }
      }
    }

    // Never answer before the outcome is certain; the phone will ask again.
    return isFinal(payment.state) ? { status: payment.state } : undefined;
  },
};

// Each operation runs inside a transaction and returns whether the bank accepted it.
const BANK_OPS = {
  debit(t, { amount }) {
    const balance = t.get('balance');
    if (t.get('closed') || balance < amount) return false;
    t.put('balance', balance - amount);
    return true;
  },

  credit(t, { amount }) {
    if (t.get('closed')) return false;
    t.put('balance', t.get('balance') + amount);
    return true;
  },

  // Undoes a debit this bank made. It works even if the account has closed since then, because
  // the money must go back where it came from.
  refund(t, { id }) {
    const debit = t.get(`debit:${id}`);
    if (debit?.ok) t.put('balance', t.get('balance') + debit.amount);
    return true;
  },
};

const bank = {
  *onMessage(ctx, msg) {
    const { type, id, amount } = msg;
    if (!Object.hasOwn(BANK_OPS, type)) return undefined;

    const ok = yield ctx.db.tx((t) => {
      const key = `${type}:${id}`;
      const earlier = t.get(key);
      if (earlier) return earlier.ok;
      // Refusals are stored too, so a late duplicate cannot succeed after the app has moved on.
      const accepted = BANK_OPS[type](t, { id, amount });
      t.put(key, { ok: accepted, amount });
      return accepted;
    });
    return { ok };
  },
};
return { app, bank };
}

const written = (id, name, make) => ({
  id, name, flaw: null, ...make(),
  idea: 'One unedited answer to the brief in ai/SPEC.md.',
  source: make.toString().split('\n').slice(1, -2).join('\n'),
});
export const AI_DESIGNS = [
  written('haiku1', 'Claude Haiku, try 1', haiku1),
  written('haiku2', 'Claude Haiku, try 2', haiku2),
  written('sonnet1', 'Claude Sonnet, try 1', sonnet1),
  written('sonnet2', 'Claude Sonnet, try 2', sonnet2),
  written('opus1', 'Claude Opus, try 1', opus1),
  written('opus2', 'Claude Opus, try 2', opus2),
];
export const AI_NOTE = `<h2>About the AI-written versions</h2>
<p>On 25 December 2026, Claude Haiku 5.5, Sonnet 5.6 and Opus 5.6 each answered the same brief twice, without seeing this simulator. The brief described retries, restarts and a phone that may never come back. It did not say that messages can be repeated or arrive late. Five of the six answers were never broken here.</p>
<p>“Claude Haiku, try 1” can lose ₹500 when a reply goes missing and the phone is off. It gives up after one unanswered call and relies on a background loop to finish the job. Here that loop starts only after a restart, which the brief implied but did not spell out. If it also ran when the server first started, this version would pass too. Six answers are far too few to rank the models.</p>`;
