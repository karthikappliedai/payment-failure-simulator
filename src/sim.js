// A deterministic simulator: same design + same faults = same run, every time.
// No real clock, network, disk or randomness. Everything happens on one event queue.

export const RULES = {
  net: 40, // ms for a message to arrive
  read: 5, // ms for a disk read
  write: 20, // ms for a disk write or transaction; it commits at the end, all or nothing
  restart: 200, // ms a crashed server stays down
  timeout: 250, // default ms a call waits before giving up
  resend: 1000, // ms before the phone asks again
  horizon: 20000, // ms after which the run is stopped, plus any delay the faults add
  gap: 2, // ms between saving something and doing the next thing; a crash can land here
  start: 5000, // opening balance at each bank
  little: 100, // the customer's opening balance when they cannot afford the payment
  amount: 500,
};
export const SCENES = ['normal', 'closed', 'poor']; // all in order; the merchant's account closed; the customer short of money
export const SERVERS = ['app', 'bankA', 'bankB'];
const FINAL = new Set(['PAID', 'FAILED']);

const copy = (v) => (v === null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v)));

class Queue {
  constructor() { this.a = []; this.n = 0; }
  push(t, run) {
    const a = this.a, e = { t, s: this.n++, run };
    let i = a.push(e) - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].t < e.t || (a[p].t === e.t && a[p].s < e.s)) break;
      a[i] = a[p]; i = p;
    }
    a[i] = e;
  }
  pop() {
    const a = this.a, top = a[0], e = a.pop();
    if (a.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && (a[c + 1].t < a[c].t || (a[c + 1].t === a[c].t && a[c + 1].s < a[c].s))) c++;
        if (e.t < a[c].t || (e.t === a[c].t && e.s < a[c].s)) break;
        a[i] = a[c]; i = c;
      }
      a[i] = e;
    }
    return top;
  }
}

// Faults:
//   { type: 'drop',  m }        message number m never arrives
//   { type: 'dup',   m, d }     message m arrives, then arrives again d ms later
//   { type: 'delay', m, d }     message m arrives d ms late
//   { type: 'crash', node, at } a server loses its memory at time `at` and restarts;
//                               node 'phone' means the phone goes off and stays off
// A message a server sends to itself never touches the network, so message faults skip it.
export function simulate(design, { faults = [], scene = 'normal' } = {}) {
  const closed = scene === 'closed', startA = scene === 'poor' ? RULES.little : RULES.start;
  const horizon = RULES.horizon + faults.reduce((sum, f) => sum + (f.d || f.at || 0), 0);
  const q = new Queue();
  let now = 0, rpc = 0, ids = 0, answer = null, answeredAt = null, phoneOff = false, stopped = false, last = 0;
  const messages = [], disk = [], outages = [], errors = [];
  const times = { phone: new Set([0]), app: new Set(), bankA: new Set(), bankB: new Set() };
  const nodes = {
    app: { name: 'app', up: true, epoch: 0, disk: {}, mem: {}, waiting: new Map(), code: design.app },
    bankA: { name: 'bankA', up: true, epoch: 0, disk: { balance: startA, closed: false }, mem: {}, waiting: new Map(), code: design.bank },
    bankB: { name: 'bankB', up: true, epoch: 0, disk: { balance: RULES.start, closed }, mem: {}, waiting: new Map(), code: design.bank },
  };
  const money = [{ t: 0, a: startA, b: RULES.start }];
  const touch = (name) => { times[name].add(now); last = now; };

  function send(from, to, body, id, reply) {
    const m = messages.length + 1;
    const msg = { m, from, to, body: copy(body), reply, sent: now, arrivals: [], lost: false };
    messages.push(msg);
    touch(from);
    let at = now + RULES.net;
    const again = [];
    for (const f of faults) {
      if (f.m !== m || from === to) continue;
      if (f.type === 'drop') msg.lost = true;
      if (f.type === 'delay') at += f.d;
      if (f.type === 'dup') again.push(f.d);
    }
    if (msg.lost) { msg.due = at; return; }
    const arrive = () => {
      const target = nodes[to], heard = to === 'phone' ? !phoneOff : target.up;
      msg.arrivals.push({ t: now, heard });
      touch(to);
      if (!heard) return;
      if (to === 'phone') return hearAnswer(msg.body);
      if (reply) {
        const w = target.waiting.get(id);
        if (w) { target.waiting.delete(id); w(copy(msg.body)); }
        return;
      }
      run(target, () => target.code.onMessage(context(target), { ...copy(msg.body), from }), (out) => {
        if (out !== undefined && out !== null) send(to, from, out, id, true);
      });
    };
    q.push(at, arrive);
    for (const d of again) q.push(at + d, arrive);
  }

  function context(node) {
    return {
      get now() { return now; },
      mem: node.mem,
      id: () => `id${++ids}`,
      call: (to, body, timeout = RULES.timeout) => ({ op: 'call', to, body, timeout }),
      sleep: (ms) => ({ op: 'sleep', ms }),
      db: {
        get: (k) => ({ op: 'get', k }),
        put: (k, v) => ({ op: 'put', k, v: copy(v) }),
        scan: (prefix) => ({ op: 'scan', prefix }),
        tx: (fn) => ({ op: 'tx', fn }),
      },
    };
  }

  function run(node, start, done) {
    const epoch = node.epoch;
    let gen;
    const fail = (e) => { errors.push({ t: now, node: node.name, message: String((e && e.message) || e) }); };
    const step = (value) => {
      if (node.epoch !== epoch || stopped) return; // the server crashed: this work is gone
      let r;
      try { r = gen.next(value); } catch (e) { return fail(e); }
      if (r.done) return done(r.value);
      perform(node, epoch, r.value, step, fail);
    };
    try { gen = start(); } catch (e) { return fail(e); }
    if (gen && typeof gen.next === 'function') step(undefined);
    else if (gen !== undefined) done(gen);
  }

  function perform(node, epoch, op, step, fail) {
    const alive = () => node.epoch === epoch;
    if (!op || !op.op) return fail(new Error('yielded something that is not a ctx operation'));
    if (op.op === 'sleep') return q.push(now + Math.max(1, Math.round(op.ms) || 1), () => step(undefined));
    if (op.op === 'call') {
      if (!nodes[op.to]) return fail(new Error(`no server called ${op.to}`));
      const id = ++rpc;
      node.waiting.set(id, step);
      send(node.name, op.to, op.body, id, false);
      q.push(now + Math.max(1, Math.round(op.timeout) || 1), () => {
        if (alive() && node.waiting.delete(id)) step(null);
      });
      return;
    }
    const writes = op.op === 'put' || op.op === 'tx', began = now;
    q.push(now + (writes ? RULES.write : RULES.read), () => {
      if (!alive()) return;
      let out;
      const changed = {};
      if (op.op === 'get') out = copy(node.disk[op.k]);
      else if (op.op === 'scan') out = Object.keys(node.disk).filter((k) => k.startsWith(op.prefix)).sort().map((k) => [k, copy(node.disk[k])]);
      else if (op.op === 'put') changed[op.k] = op.v;
      else {
        try {
          out = copy(op.fn({
            get: (k) => copy(k in changed ? changed[k] : node.disk[k]),
            put: (k, v) => { changed[k] = copy(v); },
          }));
        } catch (e) { return fail(e); } // nothing is written if the transaction throws
      }
      const keys = Object.keys(changed);
      if (keys.length) {
        Object.assign(node.disk, changed);
        touch(node.name);
        disk.push({ node: node.name, from: began, t: now, keys });
        if ('balance' in changed) money.push({ t: now, a: nodes.bankA.disk.balance, b: nodes.bankB.disk.balance });
      }
      if (keys.length) q.push(now + RULES.gap, () => step(out));
      else step(out);
    });
  }

  // The phone keeps the first final answer it hears and then stops listening.
  function hearAnswer(body) {
    if (answer || !body || !FINAL.has(body.status)) return;
    answer = body.status;
    answeredAt = now;
  }
  function ask() {
    if (answer || phoneOff) return;
    send('phone', 'app', { type: 'pay', id: 'p1', amount: RULES.amount }, ++rpc, false);
    q.push(now + RULES.resend, ask);
  }

  for (const f of faults) {
    if (f.type !== 'crash') continue;
    q.push(f.at, () => {
      if (f.node === 'phone') { if (!phoneOff) { phoneOff = true; outages.push({ node: 'phone', from: now, to: null }); touch('phone'); } return; }
      const node = nodes[f.node];
      if (!node.up) return;
      node.up = false; node.epoch++; node.mem = {}; node.waiting.clear();
      outages.push({ node: node.name, from: now, to: now + RULES.restart });
      touch(node.name);
      q.push(now + RULES.restart, () => {
        node.up = true;
        touch(node.name);
        if (node.code.onStart) run(node, () => node.code.onStart(context(node)), () => {});
      });
    });
  }
  q.push(0, ask);

  while (q.a.length) {
    const e = q.pop();
    if (e.t > horizon) { stopped = true; break; }
    now = e.t;
    e.run();
  }

  const result = {
    scene, startA, messages, disk, outages, errors, money, answer, answeredAt, phoneOff, stopped, end: last,
    a: nodes.bankA.disk.balance, b: nodes.bankB.disk.balance, times,
  };
  result.verdict = judge(result);
  return result;
}

// The judge is arithmetic. A payment must move exactly 0 or 500, both sides must agree,
// nobody may be overdrawn, and the customer must be told what really happened.
export function judge({ a, b, startA = RULES.start, scene = 'normal', answer, phoneOff }) {
  if (!Number.isInteger(a) || !Number.isInteger(b)) return 'corrupt';
  const left = startA - a, arrived = b - RULES.start;
  if (left > arrived) return 'lost';
  if (arrived > left) return 'created';
  if (a < 0) return 'overdrawn';
  if (left !== 0 && left !== RULES.amount) return 'repeated';
  if (scene === 'closed' && arrived !== 0) return 'forced';
  if (answer === null) return phoneOff ? 'safe' : 'silent';
  if ((answer === 'PAID') !== (left === RULES.amount)) return 'lied';
  return 'safe';
}
export const MONEY_WRONG = new Set(['lost', 'created', 'repeated', 'overdrawn', 'forced', 'corrupt']);
