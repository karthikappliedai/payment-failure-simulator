import { simulate, MONEY_WRONG, SERVERS, SCENES } from './sim.js';

const DUP = [20, 300, 1500], LATE = [300, 1500];

// Every single fault worth trying against one run: each message lost, repeated or late, and
// each server crashed just before and just after everything it did.
export function faultsFor(run) {
  const out = [];
  for (const { m, from, to } of run.messages) {
    if (from === to) continue; // never on the network
    out.push({ type: 'drop', m });
    for (const d of DUP) out.push({ type: 'dup', m, d });
    for (const d of LATE) out.push({ type: 'delay', m, d });
  }
  for (const node of [...SERVERS, 'phone']) {
    const at = new Set();
    for (const t of run.times[node]) { if (t > 0) at.add(t - 1); at.add(t + 1); }
    for (const t of [...at].sort((x, y) => x - y)) out.push({ type: 'crash', node, at: t });
  }
  return out;
}

export function* everyRun(design, depth) {
  for (const scene of SCENES) {
    const base = simulate(design, { scene }), seen = new Set();
    if (depth === 0) { yield { faults: [], run: base }; continue; }
    for (const f of faultsFor(base)) {
      const run = simulate(design, { scene, faults: [f] });
      if (depth === 1) { yield { faults: [f], run }; continue; }
      for (const g of faultsFor(run)) {
        const faults = [f, g], pair = faults.map(faultText).sort().join();
        if (faultText(f) === faultText(g) || seen.has(pair)) continue; // each pair once, in either order
        seen.add(pair);
        yield { faults, run: simulate(design, { scene, faults }) };
      }
    }
  }
}

// Fewest faults that break a design. Prefers wrong money over a wrong or missing answer,
// then a case where all is in order, then the shortest run.
export function findBreak(design, maxDepth = 2) {
  for (let depth = 0; depth <= maxDepth; depth++) {
    let best = null, bestScore = Infinity;
    for (const { faults, run } of everyRun(design, depth)) {
      if (run.verdict === 'safe') continue;
      const score = (MONEY_WRONG.has(run.verdict) ? 0 : 1e6) + (run.scene === 'normal' ? 0 : 1e5) + run.end;
      if (score < bestScore) { best = { faults, scene: run.scene, verdict: run.verdict }; bestScore = score; }
    }
    if (best) return best;
  }
  return null;
}

export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function randomCase(seed) {
  const r = random(seed), pick = (n) => Math.floor(r() * n), faults = [];
  for (let n = 1 + pick(6); n > 0; n--) {
    const kind = pick(4);
    if (kind === 0) faults.push({ type: 'drop', m: 1 + pick(18) });
    if (kind === 1) faults.push({ type: 'dup', m: 1 + pick(18), d: 1 + pick(2000) });
    if (kind === 2) faults.push({ type: 'delay', m: 1 + pick(18), d: 1 + pick(2500) });
    if (kind === 3) faults.push({ type: 'crash', node: ['app', 'bankA', 'bankB', 'phone'][pick(4)], at: pick(2500) });
  }
  return { scene: ['normal', 'normal', 'normal', 'closed', 'poor'][pick(5)], faults };
}

// Drop faults one at a time while the run still ends the same bad way.
export function shrink(design, { faults, scene }) {
  const { verdict } = simulate(design, { faults, scene });
  let kept = faults, again = true;
  while (again) {
    again = false;
    for (let i = 0; i < kept.length; i++) {
      const fewer = kept.filter((_, j) => j !== i);
      if (simulate(design, { faults: fewer, scene }).verdict === verdict) { kept = fewer; again = true; break; }
    }
  }
  return { faults: kept, scene, verdict };
}

const faultText = (x) => (x.type === 'crash' ? `crash.${x.node}.${x.at}` : x.type === 'drop' ? `drop.${x.m}` : `${x.type}.${x.m}.${x.d}`);
export function toLink(designId, { faults, scene }) {
  const f = faults.map(faultText);
  return `#d=${designId}${scene === 'normal' ? '' : `&case=${scene}`}${f.length ? `&f=${f.join(',')}` : ''}`;
}
export function fromLink(hash) {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const whole = (v, max) => (/^\d{1,5}$/.test(v || '') && +v <= max ? +v : null);
  const faults = [];
  for (const part of (p.get('f') || '').split(',').slice(0, 12)) {
    const [type, x, y] = part.split('.');
    if (type === 'crash' && [...SERVERS, 'phone'].includes(x) && whole(y, 5000) !== null) faults.push({ type, node: x, at: +y });
    else if (type === 'drop' && whole(x, 999)) faults.push({ type, m: +x });
    else if ((type === 'dup' || type === 'delay') && whole(x, 999) && whole(y, 5000)) faults.push({ type, m: +x, d: +y });
  }
  return { design: p.get('d'), scene: SCENES.includes(p.get('case')) ? p.get('case') : 'normal', faults };
}
