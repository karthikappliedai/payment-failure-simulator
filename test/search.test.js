import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simulate } from '../src/sim.js';
import { DESIGNS, sourceOf } from '../src/designs.js';
import { AI_DESIGNS } from '../ai/designs.js';
import { findBreak, everyRun, randomCase, shrink, toLink, fromLink } from '../src/search.js';
import { verdictText, faultName } from '../src/story.js';
import { RESULTS } from '../results.js';

const ALL = [...DESIGNS, ...AI_DESIGNS];

test('every flawed design breaks, and every sound one survives all single faults and pairs', () => {
  for (const d of DESIGNS) {
    const found = findBreak(d);
    assert.equal(found === null, d.flaw === null, d.id);
    if (found) assert.equal(simulate(d, found).verdict, found.verdict);
  }
});

test('sound designs survive 20,000 random storms', () => {
  for (const d of DESIGNS.filter((x) => !x.flaw)) {
    for (let seed = 1; seed <= 20000; seed++) assert.equal(simulate(d, randomCase(seed)).verdict, 'safe', `${d.id} seed ${seed}`);
  }
});

test('a minimal break needs every one of its faults', () => {
  for (const d of ALL) {
    const found = findBreak(d);
    if (!found) continue;
    found.faults.forEach((_, i) => {
      const fewer = found.faults.filter((__, j) => j !== i);
      assert.equal(simulate(d, { scene: found.scene, faults: fewer }).verdict, 'safe', `${d.id} without fault ${i + 1}`);
    });
  }
});

test('shrinking keeps the same bad ending with fewer faults', () => {
  const d = DESIGNS[0];
  for (let seed = 1, n = 0; n < 50; seed++) {
    const c = randomCase(seed), { verdict } = simulate(d, c);
    if (verdict === 'safe') continue;
    n++;
    const small = shrink(d, c);
    assert.ok(small.faults.length <= c.faults.length);
    assert.equal(simulate(d, small).verdict, verdict);
  }
});

test('links survive a round trip, and junk links are ignored', () => {
  for (let seed = 1; seed < 500; seed++) {
    const c = randomCase(seed), back = fromLink(toLink('journal', c));
    assert.deepEqual(back, { design: 'journal', scene: c.scene, faults: c.faults });
  }
  assert.deepEqual(fromLink('#d=<b>&f=crash.moon.3,drop.-1,dup.2,delay.1.99999,drop.1e9,x').faults, []);
});

test('published counts, fewest faults and the first 5,000 storms match a fresh run', () => {
  for (const d of ALL) {
    const r = RESULTS[d.id];
    for (const [depth, key] of [[1, 'one'], [2, 'two']]) {
      let tried = 0, broken = 0;
      for (const { run } of everyRun(d, depth)) { tried++; if (run.verdict !== 'safe') broken++; }
      assert.deepEqual([d.id, key, tried, broken], [d.id, key, r[key].tried, r[key].broken]);
    }
    assert.equal((findBreak(d) || { faults: { length: null } }).faults.length, r.fewest, d.id);
    let early = 0;
    for (let seed = 1; seed <= 5000; seed++) if (simulate(d, randomCase(seed)).verdict !== 'safe') early++;
    assert.equal(early, r.first5000, `${d.id}, first 5,000 storms`);
    if (r.link) assert.equal(simulate(d, fromLink(r.link)).verdict, r.verdict, d.id);
  }
});

test('every kind of ending and fault has words', () => {
  for (const d of ALL) for (const { faults, run } of everyRun(d, 1)) {
    assert.ok(verdictText(run).every((t) => t && !/undefined|NaN/.test(t)));
    assert.ok(!/undefined|NaN/.test(faultName(faults[0], run)));
  }
});

test('the built page is up to date and shows real source', () => {
  const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const f of ['src/sim.js', 'src/designs.js', 'src/search.js', 'src/story.js', 'src/page.js', 'ai/designs.js', 'results.js']) {
    const body = readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    assert.ok(page.includes(body), `${f} changed: run npm run build`);
  }
  for (const d of DESIGNS) assert.match(sourceOf(d), /onMessage/);
});

test('the README table matches the results', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const d of DESIGNS) {
    const r = RESULTS[d.id], row = readme.split('\n').find((l) => l.startsWith(`| ${d.name} |`));
    assert.ok(row && row.includes(`| ${r.one.broken} of ${r.one.tried} |`), `${d.name}: run npm run build`);
  }
});

test('the AI versions are the raw answers, unedited', () => {
  const { answers } = JSON.parse(readFileSync(new URL('../ai/answers.json', import.meta.url), 'utf8'));
  for (const a of answers) assert.equal(AI_DESIGNS.find((d) => d.id === a.id).source, a.code.trim());
});
