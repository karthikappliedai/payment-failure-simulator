// Fifteen ways to write the same payment. Thirteen are each built around one common mistake. Two are sound.
// `bank` runs at both banks. `yield` marks every point where time passes and things can go wrong.

const change = (msg) => (msg.type === 'debit' ? -msg.amount : msg.amount);
// A debit needs enough money. A credit needs an open account.
const allowed = (msg, balance, closed) => (msg.type === 'debit' ? balance >= msg.amount : !closed);

const simpleBank = {
  *onMessage(ctx, msg) {
    return yield ctx.db.tx((t) => {
      const ok = allowed(msg, t.get('balance'), t.get('closed'));
      if (ok) t.put('balance', t.get('balance') + change(msg));
      return { ok };
    });
  },
};

const carefulBank = {
  *onMessage(ctx, msg) {
    // The balance and the note "I did this" are saved together, or not at all.
    return yield ctx.db.tx((t) => {
      const before = t.get('done:' + msg.key);
      if (before) return before; // same request again: same answer, no money moves
      const ok = allowed(msg, t.get('balance'), t.get('closed'));
      if (ok) t.put('balance', t.get('balance') + change(msg));
      t.put('done:' + msg.key, { ok });
      return { ok };
    });
  },
};

const cacheBank = {
  *onMessage(ctx, msg) {
    // Keys live in memory only, like a cache. A restart empties it.
    if (ctx.mem[msg.key]) return ctx.mem[msg.key];
    const reply = yield ctx.db.tx((t) => {
      const ok = allowed(msg, t.get('balance'), t.get('closed'));
      if (ok) t.put('balance', t.get('balance') + change(msg));
      return { ok };
    });
    ctx.mem[msg.key] = reply;
    return reply;
  },
};

const forgetfulBank = {
  *onMessage(ctx, msg) {
    return yield ctx.db.tx((t) => {
      const before = t.get('done:' + msg.key);
      if (before && ctx.now - before.at < 1000) return before; // older keys are treated as new
      const ok = allowed(msg, t.get('balance'), t.get('closed'));
      if (ok) t.put('balance', t.get('balance') + change(msg));
      t.put('done:' + msg.key, { ok, at: ctx.now });
      return { ok };
    });
  },
};

const statusBank = {
  *onMessage(ctx, msg) {
    if (msg.type === 'status') return { ok: true, found: (yield ctx.db.get('done:' + msg.key)) || null };
    return yield* carefulBank.onMessage(ctx, msg);
  },
};

const cancelBank = {
  *onMessage(ctx, msg) {
    if (msg.type !== 'cancel') return yield* carefulBank.onMessage(ctx, msg);
    return yield ctx.db.tx((t) => {
      const before = t.get('done:' + msg.key);
      if (before) return { ok: !before.ok }; // too late to cancel if the money already arrived
      t.put('done:' + msg.key, { ok: false }); // from now on, a late copy is refused
      return { ok: true };
    });
  },
};

const holdBank = {
  *onMessage(ctx, msg) {
    if (msg.type === 'credit') return yield* carefulBank.onMessage(ctx, msg);
    return yield ctx.db.tx((t) => {
      const hold = t.get('hold:' + msg.key);
      if (msg.type === 'hold') {
        if (hold) return { ok: true };
        if (t.get('balance') < msg.amount) return { ok: false };
        t.put('hold:' + msg.key, { until: ctx.now + 500, taken: false });
        return { ok: true };
      }
      if (msg.type === 'release') {
        if (!hold.taken) t.put('hold:' + msg.key, { until: 0, taken: false });
        return { ok: true };
      }
      if (hold.taken) return { ok: true };
      if (ctx.now > hold.until) return { ok: false }; // the hold ran out: the customer keeps the money
      t.put('balance', t.get('balance') - msg.amount);
      t.put('hold:' + msg.key, { until: hold.until, taken: true });
      return { ok: true };
    });
  },
};

const twoStepBank = {
  *onMessage(ctx, msg) {
    const before = yield ctx.db.get('done:' + msg.key);
    if (before) return before;
    const balance = yield ctx.db.get('balance');
    const ok = allowed(msg, balance, yield ctx.db.get('closed'));
    if (ok) yield ctx.db.put('balance', balance + change(msg));
    // A crash or a second copy right here moves the money twice.
    yield ctx.db.put('done:' + msg.key, { ok });
    return { ok };
  },
};

function* askUntilAnswered(ctx, bank, body) {
  for (;;) {
    const reply = yield ctx.call(bank, body);
    if (reply) return reply;
    yield ctx.sleep(100);
  }
}

const hopeful = {
  *onMessage(ctx, { amount }) {
    const debit = yield ctx.call('bankA', { type: 'debit', amount });
    if (!debit || !debit.ok) return { status: 'FAILED' };
    const credit = yield ctx.call('bankB', { type: 'credit', amount });
    if (credit && credit.ok) return { status: 'PAID' };
    if (credit) yield ctx.call('bankA', { type: 'credit', amount }); // the merchant's bank refused: refund
    return { status: 'FAILED' };
  },
};

const stubborn = {
  *onMessage(ctx, { amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount });
    if (!debit.ok) return { status: 'FAILED' };
    const credit = yield* askUntilAnswered(ctx, 'bankB', { type: 'credit', amount });
    if (credit.ok) return { status: 'PAID' };
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount });
    return { status: 'FAILED' };
  },
};

function* askWithNewKeys(ctx, bank, body) {
  for (;;) {
    const reply = yield ctx.call(bank, { ...body, key: ctx.id() }); // new key on every try
    if (reply) return reply;
    yield ctx.sleep(100);
  }
}

const freshKeys = {
  *onMessage(ctx, { amount }) {
    const debit = yield* askWithNewKeys(ctx, 'bankA', { type: 'debit', amount });
    if (!debit.ok) return { status: 'FAILED' };
    const credit = yield* askWithNewKeys(ctx, 'bankB', { type: 'credit', amount });
    if (credit.ok) return { status: 'PAID' };
    yield* askWithNewKeys(ctx, 'bankA', { type: 'credit', amount });
    return { status: 'FAILED' };
  },
};

const quickRefund = {
  *onMessage(ctx, { id, amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    if (!debit.ok) return { status: 'FAILED' };
    const credit = yield ctx.call('bankB', { type: 'credit', amount, key: id + ':credit' });
    if (credit && credit.ok) return { status: 'PAID' };
    // No answer is treated as "it failed". It may have worked.
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount, key: id + ':refund' });
    return { status: 'FAILED' };
  },
};

const sameKeys = {
  *onMessage(ctx, { id, amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    if (!debit.ok) return { status: 'FAILED' };
    const credit = yield* askUntilAnswered(ctx, 'bankB', { type: 'credit', amount, key: id + ':credit' });
    if (credit.ok) return { status: 'PAID' };
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount, key: id + ':refund' });
    return { status: 'FAILED' };
  },
};

function* finish(ctx, pay) {
  let { id, amount, state } = pay;
  const save = (next) => ctx.db.put('pay:' + id, { id, amount, state: (state = next) });
  if (state === 'DEBIT') {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    yield save(debit.ok ? 'CREDIT' : 'FAILED');
  }
  if (state === 'CREDIT') {
    const credit = yield* askUntilAnswered(ctx, 'bankB', { type: 'credit', amount, key: id + ':credit' });
    yield save(credit.ok ? 'PAID' : 'REFUND'); // refund only after a definite no
  }
  if (state === 'REFUND') {
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount, key: id + ':refund' });
    yield save('FAILED');
  }
  return state;
}

const journal = {
  *onStart(ctx) {
    // After a crash, read the notes and finish what was started.
    for (const [, pay] of yield ctx.db.scan('pay:')) yield* finish(ctx, pay);
  },
  *onMessage(ctx, { id, amount }) {
    const pay = yield ctx.db.tx((t) => {
      if (!t.get('pay:' + id)) t.put('pay:' + id, { id, amount, state: 'DEBIT' });
      return t.get('pay:' + id);
    });
    return { status: yield* finish(ctx, pay) };
  },
};

const earlyYes = {
  *onStart(ctx) {
    for (const [, pay] of yield ctx.db.scan('pay:')) yield* finish(ctx, pay);
  },
  *onMessage(ctx, { id, amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    if (!debit.ok) return { status: 'FAILED' };
    yield ctx.db.put('pay:' + id, { id, amount, state: 'CREDIT' });
    yield ctx.call('app', { type: 'later', id, amount }, 1); // finish in the background
    return { status: 'PAID' };
  },
};
const earlyYesApp = {
  onStart: earlyYes.onStart,
  *onMessage(ctx, msg) {
    if (msg.type === 'later') return void (yield* finish(ctx, { ...msg, state: 'CREDIT' }));
    return yield* earlyYes.onMessage(ctx, msg);
  },
};

const checkThenRefund = {
  *onMessage(ctx, { id, amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    if (!debit.ok) return { status: 'FAILED' };
    let credit = yield ctx.call('bankB', { type: 'credit', amount, key: id + ':credit' });
    if (!credit) {
      const status = yield* askUntilAnswered(ctx, 'bankB', { type: 'status', key: id + ':credit' });
      credit = status.found; // "never heard of it" can also mean "still on its way"
    }
    if (credit && credit.ok) return { status: 'PAID' };
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount, key: id + ':refund' });
    return { status: 'FAILED' };
  },
};

const holdFirst = {
  *onMessage(ctx, { id, amount }) {
    const hold = yield* askUntilAnswered(ctx, 'bankA', { type: 'hold', amount, key: id });
    if (!hold.ok) return { status: 'FAILED' };
    const credit = yield* askUntilAnswered(ctx, 'bankB', { type: 'credit', amount, key: id + ':credit' });
    if (!credit.ok) {
      yield* askUntilAnswered(ctx, 'bankA', { type: 'release', key: id });
      return { status: 'FAILED' };
    }
    yield* askUntilAnswered(ctx, 'bankA', { type: 'capture', amount, key: id }); // may be too late
    return { status: 'PAID' };
  },
};

const merchantFirst = {
  *onMessage(ctx, { id, amount }) {
    const credit = yield* askUntilAnswered(ctx, 'bankB', { type: 'credit', amount, key: id + ':credit' });
    if (!credit.ok) return { status: 'FAILED' };
    yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' }); // may be refused
    return { status: 'PAID' };
  },
};

const noteAfter = {
  *onStart(ctx) {
    for (const [, pay] of yield ctx.db.scan('pay:')) yield* finish(ctx, pay);
  },
  *onMessage(ctx, { id, amount }) {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    if (!debit.ok) return { status: 'FAILED' };
    // The money has already left. A crash before this note means nobody finishes the job.
    yield ctx.db.put('pay:' + id, { id, amount, state: 'CREDIT' });
    return { status: yield* finish(ctx, { id, amount, state: 'CREDIT' }) };
  },
};

function* finishOrCancel(ctx, { id, amount, state }) {
  const key = id + ':credit';
  const save = (next) => ctx.db.put('pay:' + id, { id, amount, state: (state = next) });
  if (state === 'DEBIT') {
    const debit = yield* askUntilAnswered(ctx, 'bankA', { type: 'debit', amount, key: id + ':debit' });
    yield save(debit.ok ? 'CREDIT' : 'FAILED');
  }
  if (state === 'CREDIT') {
    let credit = yield ctx.call('bankB', { type: 'credit', amount, key });
    if (!credit) {
      // No answer. Close the door on this credit first, then look at what happened.
      const cancel = yield* askUntilAnswered(ctx, 'bankB', { type: 'cancel', key });
      credit = { ok: !cancel.ok };
    }
    yield save(credit.ok ? 'PAID' : 'REFUND');
  }
  if (state === 'REFUND') {
    yield* askUntilAnswered(ctx, 'bankA', { type: 'credit', amount, key: id + ':refund' });
    yield save('FAILED');
  }
  return state;
}
const cancelThenRefund = {
  *onStart(ctx) {
    for (const [, pay] of yield ctx.db.scan('pay:')) yield* finishOrCancel(ctx, pay);
  },
  *onMessage(ctx, { id, amount }) {
    const pay = yield ctx.db.tx((t) => {
      if (!t.get('pay:' + id)) t.put('pay:' + id, { id, amount, state: 'DEBIT' });
      return t.get('pay:' + id);
    });
    return { status: yield* finishOrCancel(ctx, pay) };
  },
};

export const DESIGNS = [
  { id: 'hopeful', name: 'Hope for the best', idea: 'Take the money, send the money, reply.', flaw: 'Has no plan for a missing answer, and the bank cannot spot a repeat.', app: hopeful, bank: simpleBank, parts: [], bankParts: [] },
  { id: 'stubborn', name: 'Retry until it works', idea: 'No answer? Ask again.', flaw: 'The bank cannot tell a retry from a new payment.', app: stubborn, bank: simpleBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'earlyyes', name: 'Say yes early', idea: 'Tell the customer “paid” as soon as the money is taken, and finish later.', flaw: 'The merchant’s bank can still refuse, and the customer has already been told it worked.', app: earlyYesApp, bank: carefulBank, parts: [earlyYes.onMessage, finish, askUntilAnswered], bankParts: [] },
  { id: 'merchantfirst', name: 'Pay the merchant first', idea: 'Give the merchant the money, then collect it from the customer.', flaw: 'The customer may not have the money, and by then the merchant has been paid.', app: merchantFirst, bank: carefulBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'freshkeys', name: 'New key on every retry', idea: 'Each request carries a key so the bank can spot repeats.', flaw: 'Every retry gets a new key, so the bank treats it as a new payment.', app: freshKeys, bank: carefulBank, parts: [askWithNewKeys], bankParts: [] },
  { id: 'cachekeys', name: 'Keys kept in a cache', idea: 'The bank remembers keys in fast memory.', flaw: 'The key is noted after the money moves, and a restart forgets every key.', app: sameKeys, bank: cacheBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'twostep', name: 'Move money, then note the key', idea: 'The key stays the same and the bank writes it down.', flaw: 'The money and the note are saved separately.', app: sameKeys, bank: twoStepBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'expiring', name: 'Keys that expire', idea: 'The bank cleans up keys after one second.', flaw: 'A copy that turns up after that second looks like a new payment.', app: sameKeys, bank: forgetfulBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'hold', name: 'Hold that expires', idea: 'Block the customer’s ₹500, pay the merchant, then collect it.', flaw: 'The hold lasts half a second. Collect too late and the merchant is paid with nobody’s money.', app: holdFirst, bank: holdBank, parts: [askUntilAnswered], bankParts: [carefulBank.onMessage] },
  { id: 'refund', name: 'Refund on timeout', idea: 'If the merchant’s bank goes quiet, give the customer the money back.', flaw: 'Silence is not a no. The merchant may already have the money.', app: quickRefund, bank: carefulBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'checkrefund', name: 'Check, then refund', idea: 'If the merchant’s bank goes quiet, ask whether the money arrived before refunding.', flaw: '“Not here” can mean “not here yet”.', app: checkThenRefund, bank: statusBank, parts: [askUntilAnswered], bankParts: [carefulBank.onMessage] },
  { id: 'samekeys', name: 'Same key, no notes', idea: 'Steady keys, a careful bank, and patience.', flaw: 'Only the customer’s phone remembers the payment. If the app crashes and the phone is off, it is forgotten halfway.', app: sameKeys, bank: carefulBank, parts: [askUntilAnswered], bankParts: [] },
  { id: 'noteafter', name: 'Write it down afterwards', idea: 'Save the payment once the customer’s money has been taken, and resume after a crash.', flaw: 'If the app crashes just before the note and the customer’s phone is off, the money is stuck in between.', app: noteAfter, bank: carefulBank, parts: [finish, askUntilAnswered], bankParts: [] },
  { id: 'cancel', name: 'Cancel, then refund', idea: 'If the merchant’s bank goes quiet, make it refuse the payment for good, then refund.', flaw: null, app: cancelThenRefund, bank: cancelBank, parts: [finishOrCancel, askUntilAnswered], bankParts: [carefulBank.onMessage] },
  { id: 'journal', name: 'Write it down first', idea: 'Save each step before taking it, and finish the job after a crash.', flaw: null, app: journal, bank: carefulBank, parts: [finish, askUntilAnswered], bankParts: [] },
];

const dedent = (text) => {
  const lines = text.split('\n');
  const pad = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return [lines[0], ...lines.slice(1).map((l) => l.slice(pad))].join('\n');
};
export function sourceOf(design) {
  const block = (title, fns) => `// ${title}\n${fns.filter(Boolean).map((f) => dedent(f.toString())).join('\n\n')}`;
  return [
    block('Payment app', [design.app.onMessage, design.app.onStart, ...design.parts]),
    block('Each bank', [design.bank.onMessage, ...design.bankParts]),
  ].join('\n\n');
}
