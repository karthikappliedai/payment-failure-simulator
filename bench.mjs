// Runs every design against every single fault, every pair of faults, and random storms.
// Usage: node bench.mjs [storms per design]   Designs are shared out over worker threads.
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { DESIGNS } from './src/designs.js';
import { AI_DESIGNS } from './ai/designs.js';
import { simulate } from './src/sim.js';
import { everyRun, findBreak, randomCase, shrink, toLink } from './src/search.js';

const ALL = [...DESIGNS, ...AI_DESIGNS];

function measure(d, storms) {
  const row = { storms, stormsBroken: 0, first5000: 0 };
  for (const [depth, key] of [[1, 'one'], [2, 'two']]) {
    const kinds = {};
    let tried = 0, broken = 0;
    for (const { run } of everyRun(d, depth)) {
      tried++;
      if (run.verdict !== 'safe') { broken++; kinds[run.verdict] = (kinds[run.verdict] || 0) + 1; }
    }
    row[key] = { tried, broken, kinds };
  }
  let example = null;
  for (let seed = 1; seed <= storms; seed++) {
    const c = randomCase(seed);
    if (simulate(d, c).verdict !== 'safe') { row.stormsBroken++; if (seed <= 5000) row.first5000++; if (!example) example = shrink(d, c); }
  }
  const best = findBreak(d) || example;
  row.fewest = best ? best.faults.length : null;
  row.verdict = best ? best.verdict : null;
  row.link = best ? toLink(d.id, best) : null;
  return row;
}

if (!isMainThread) {
  parentPort.on('message', (i) => parentPort.postMessage([i, measure(ALL[i], workerData)]));
} else {
  const storms = Number(process.argv[2] || 200000), rows = {};
  const threads = Math.min(ALL.length, Math.max(1, availableParallelism() - 2));
  let next = 0;
  await Promise.all(Array.from({ length: threads }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: storms });
    const more = () => (next < ALL.length ? w.postMessage(next++) : w.terminate().then(resolve));
    w.on('error', reject);
    w.on('message', ([i, row]) => { rows[ALL[i].id] = row; more(); });
    more();
  })));
  const results = Object.fromEntries(ALL.map((d) => [d.id, rows[d.id]]));
  for (const [id, r] of Object.entries(results)) {
    console.log(id.padEnd(12), `one ${r.one.broken}/${r.one.tried}`.padEnd(14), `two ${r.two.broken}/${r.two.tried}`.padEnd(18), `storms ${r.stormsBroken}/${storms}`.padEnd(24), r.link ? `${r.verdict} ${r.link}` : 'never broken');
  }
  writeFileSync(new URL('./results.js', import.meta.url), `// Written by bench.mjs\nexport const RESULTS = ${JSON.stringify(results, null, 1)};\n`);
}
