import test from 'node:test';
import assert from 'node:assert/strict';
import { simulate, judge, RULES } from '../src/sim.js';
import { DESIGNS } from '../src/designs.js';
import { AI_DESIGNS } from '../ai/designs.js';

const ALL = [...DESIGNS, ...AI_DESIGNS];
const by = (id) => ALL.find((d) => d.id === id);

test('with no faults, every design pays the merchant once and says so', () => {
  for (const d of ALL) {
    const r = simulate(d);
    assert.deepEqual([d.id, r.verdict, r.answer, r.a, r.b, r.errors.length], [d.id, 'safe', 'PAID', 4500, 5500, 0]);
  }
});

test('with a closed account or too little money, sound designs move nothing and say it failed', () => {
  const wrong = { closed: { earlyyes: 'lied' }, poor: { merchantfirst: 'created' } };
  for (const scene of ['closed', 'poor']) for (const d of ALL) {
    const r = simulate(d, { scene }), expected = wrong[scene][d.id] || 'safe';
    assert.equal(r.verdict, expected, `${d.id} ${scene}`);
    if (expected === 'safe') assert.deepEqual([d.id, r.a, r.b, r.answer], [d.id, r.startA, 5000, 'FAILED']);
  }
});

test('the same faults always give the same run', () => {
  const faults = [{ type: 'dup', m: 3, d: 300 }, { type: 'crash', node: 'bankB', at: 190 }, { type: 'delay', m: 5, d: 700 }];
  for (const d of ALL) assert.deepEqual(simulate(d, { faults }), simulate(d, { faults }));
});

test('the judge', () => {
  const j = (a, b, answer, more = {}) => judge({ a, b, answer, phoneOff: false, ...more });
  assert.equal(j(4500, 5500, 'PAID'), 'safe');
  assert.equal(j(5000, 5000, 'FAILED'), 'safe');
  assert.equal(j(4500, 5000, 'FAILED'), 'lost');
  assert.equal(j(4000, 5500, 'PAID'), 'lost');
  assert.equal(j(5000, 5500, 'FAILED'), 'created');
  assert.equal(j(4000, 6000, 'PAID'), 'repeated');
  assert.equal(j(4500, 5500, 'FAILED'), 'lied');
  assert.equal(j(5000, 5000, 'PAID'), 'lied');
  assert.equal(j(4500, 5500, null), 'silent');
  assert.equal(j(4500, 5500, null, { phoneOff: true }), 'safe');
  assert.equal(j(4500, 5500, 'PAID', { scene: 'closed' }), 'forced');
  assert.equal(j(-400, 5500, 'PAID', { startA: 100, scene: 'poor' }), 'overdrawn');
  assert.equal(j(NaN, 5500, 'PAID'), 'corrupt');
});

// A tiny probe design, to test the machine and not the payment code.
const probe = (app, bank = { *onMessage() { return { ok: true }; } }) => ({ app, bank });

test('messages can be lost, repeated and late', () => {
  const count = (faults) => {
    let heard = [];
    simulate(probe({ *onMessage(ctx) { yield ctx.call('bankA', { type: 'x' }); return { status: 'FAILED' }; } }, { *onMessage(ctx) { heard.push(ctx.now); return { ok: true }; } }), { faults });
    return heard;
  };
  assert.deepEqual(count([]), [80]);
  assert.deepEqual(count([{ type: 'drop', m: 2 }]), []);
  assert.deepEqual(count([{ type: 'dup', m: 2, d: 30 }]), [80, 110]);
  assert.deepEqual(count([{ type: 'delay', m: 2, d: 100 }]), [180]);
});

test('a crash wipes memory, keeps the disk, and drops unfinished work', () => {
  const seen = [];
  const app = {
    *onStart(ctx) { seen.push(['restart', ctx.now, ctx.mem.note, yield ctx.db.get('a'), yield ctx.db.get('b')]); },
    *onMessage(ctx) {
      ctx.mem.note = 'in memory';
      yield ctx.db.put('a', 1); // commits at 60
      yield ctx.db.put('b', 2); // would commit at 82
      seen.push('should not get here');
    },
  };
  simulate(probe(app), { faults: [{ type: 'crash', node: 'app', at: 70 }, { type: 'crash', node: 'phone', at: 71 }] });
  assert.deepEqual(seen, [['restart', 270, undefined, 1, undefined]]);
});

test('a transaction that throws writes nothing', () => {
  const app = { *onMessage(ctx) { yield ctx.db.tx((t) => { t.put('a', 1); throw new Error('stop'); }); } };
  const r = simulate(probe(app), { faults: [{ type: 'crash', node: 'phone', at: 1 }] });
  assert.equal(r.disk.length, 0);
  assert.equal(r.errors[0].message, 'stop');
});

test('a call gives up after its timeout and ignores the late reply', () => {
  const got = [];
  const app = { *onMessage(ctx) { got.push([yield ctx.call('bankA', {}), ctx.now]); return { status: 'FAILED' }; } };
  simulate(probe(app), { faults: [{ type: 'delay', m: 3, d: 900 }] });
  assert.deepEqual(got, [[null, 40 + RULES.timeout]]);
});

test('the phone asks again until it hears a final answer, and then stops', () => {
  const app = { *onMessage(ctx) { return ctx.now > 2000 ? { status: 'FAILED' } : { status: 'PENDING' }; } };
  const r = simulate(probe(app));
  assert.equal(r.messages.filter((m) => m.from === 'phone').length, 3);
  assert.equal(r.answer, 'FAILED');
});

test('a server can die after saving and before replying', () => {
  const bank = { *onMessage(ctx) { yield ctx.db.put('balance', 1); return { ok: true }; } };
  const app = { *onMessage(ctx) { yield ctx.call('bankA', {}); return { status: 'FAILED' }; } };
  const r = simulate(probe(app, bank), { faults: [{ type: 'crash', node: 'bankA', at: 101 }] });
  assert.equal(r.a, 1);
  assert.equal(r.messages.filter((m) => m.from === 'bankA').length, 0);
});

test('two repeats of one message make three arrivals, and a message cannot change in flight', () => {
  const heard = [];
  const app = { *onMessage(ctx) { const b = { n: 1 }; yield ctx.call('bankA', b, 10); b.n = 2; return { status: 'FAILED' }; } };
  simulate(probe(app, { *onMessage(ctx, msg) { heard.push([ctx.now, msg.n]); } }), { faults: [{ type: 'dup', m: 2, d: 20 }, { type: 'dup', m: 2, d: 300 }] });
  assert.deepEqual(heard, [[80, 1], [100, 1], [380, 1]]);
});

test('very late messages still get time to settle', () => {
  const r = simulate(by('journal'), { faults: [{ type: 'crash', node: 'phone', at: 1 }, { type: 'delay', m: 1, d: 19850 }] });
  assert.equal(r.verdict, 'safe');
});
