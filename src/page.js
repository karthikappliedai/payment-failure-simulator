import { simulate, RULES, SERVERS } from './sim.js';
import { DESIGNS, sourceOf } from './designs.js';
import { AI_DESIGNS, AI_NOTE } from '../ai/designs.js';
import { findBreak, everyRun, toLink, fromLink } from './search.js';
import { rupees, PLACES, messageName, faultName, verdictText, isBad } from './story.js';
import { RESULTS } from '../results.js';

const $ = (id) => document.getElementById(id);
const ALL = [...DESIGNS, ...AI_DESIGNS];
const LANES = { phone: 34, app: 112, bankA: 190, bankB: 268 };
const SHOWN = 90, HEIGHT = 396, MOST = 12;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let design = DESIGNS[0], faults = [], scene = 'normal', TOTAL = 0, extra = '', placed = [], run = null, map = null, head = 0, frame = 0, opener = null;

/* Time to pixels. Quiet stretches are squeezed so a one-second wait does not fill the screen. */
function timeMap(r, room) {
  const ts = new Set([0, r.end + 40]);
  for (const m of r.messages.slice(0, SHOWN)) { ts.add(m.sent); for (const a of m.arrivals) ts.add(a.t); if (m.due) ts.add(m.due); }
  for (const d of r.disk) { ts.add(d.from); ts.add(d.t); }
  for (const o of r.outages) { ts.add(o.from); if (o.to) ts.add(o.to); }
  const t = [...ts].sort((a, b) => a - b), x = [0], gaps = [];
  for (let i = 1; i < t.length; i++) {
    const g = t[i] - t[i - 1], w = g <= 80 ? g * 2.3 : 184 + Math.min(60, (g - 80) / 10);
    x.push(x[i - 1] + w);
    if (g > 180) gaps.push(i);
  }
  const pad = 14, fit = (room - pad * 2) / x[x.length - 1], k = fit >= .72 ? fit : 1; // squeeze a little if that shows it all
  const px = x.map((v) => pad + v * k);
  const between = (from, to, v) => {
    if (v <= from[0]) return to[0];
    for (let i = 1; i < from.length; i++) if (v <= from[i]) return to[i - 1] + ((v - from[i - 1]) / (from[i] - from[i - 1])) * (to[i] - to[i - 1]);
    return to[to.length - 1];
  };
  return {
    x: (v) => between(t, px, v), t: (v) => Math.round(between(px, t, v)), width: px[px.length - 1] + pad, end: t[t.length - 1],
    gaps: gaps.map((i) => ({ x: (px[i] + px[i - 1]) / 2, ms: t[i] - t[i - 1] })),
  };
}

function wire(m) {
  const x1 = map.x(m.sent), y1 = LANES[m.from], y2 = LANES[m.to], down = y2 > y1 ? 1 : -1;
  const hurt = faults.some((f) => f.m === m.m) || m.arrivals.some((a) => !a.heard);
  const lines = [], marks = [], own = m.from === m.to;
  const natural = m.sent + RULES.net;
  if (m.from === m.to) {
    // a note the server sends itself: a small arch below its own line
    for (const t of m.arrivals.map((a) => a.t)) lines.push(`M${x1} ${y1}Q${(x1 + map.x(t)) / 2} ${y1 + 44} ${map.x(t)} ${y1}`);
    for (const a of m.arrivals) if (!a.heard) marks.push([map.x(a.t), y1]);
  } else if (m.lost) {
    const x2 = x1 + (map.x(m.due) - x1) * .4, y = y1 + (y2 - y1) * .4; // never on another server's line
    lines.push(`M${x1} ${y1}L${x2} ${y}`);
    marks.push([x2, y]);
  }
  if (m.from !== m.to) m.arrivals.forEach((a, i) => {
    const xe = map.x(a.t);
    if (a.t <= natural) lines.push(`M${x1} ${y1}L${xe} ${y2}`);
    else {
      // a late or second copy: travels normally, waits just short of the server, then lands
      const xm = map.x(natural), ym = y2 - down * (i ? 20 : 14);
      lines.push(`M${x1} ${y1}L${xm} ${ym}L${xe - 8} ${ym}L${xe} ${y2}`);
    }
    if (!a.heard) marks.push([xe, y2 - down * 3]);
  });
  const d = lines.join(''), name = messageName(m), wide = name.length * 7;
  let along = .3, mid, ty;
  do { // slide the label along its line until it is clear of the others
    mid = x1 + (map.x(natural) - x1) * along + 5; ty = own ? y1 + 37 : y1 + (y2 - y1) * along + (down > 0 ? 3 : 7);
    along += .17;
  } while (along < .95 && placed.some((p) => Math.abs(p.y - ty) < 14 && mid < p.x + p.w && p.x < mid + wide));
  placed.push({ x: mid, y: ty, w: wide });
  const fate = m.lost ? 'lost' : m.arrivals.some((a) => !a.heard) ? 'not heard' : m.arrivals.length > 1 ? 'arrived twice' : 'arrived';
  return `<g class="msg${m.reply ? ' reply' : ''}${hurt ? ' hurt' : ''}${own ? ' own' : ''}" ${own ? '' : `tabindex="0" role="button" aria-haspopup="dialog"`} data-m="${m.m}" aria-label="${esc(`${messageName(m)}, from ${PLACES[m.from]} to ${PLACES[m.to]}, sent at ${m.sent} ms, ${fate}`)}">
    <path class="hit" d="${d}"/><path class="wire" d="${d}"/><text x="${mid}" y="${ty}">${esc(name)}</text>
    ${marks.map(([x, y]) => `<path class="x" d="M${x - 5} ${y - 5}l10 10m0 -10l-10 10"/>`).join('')}</g>`;
}

const totalAt = (t) => { let e = run.money[0]; for (const m of run.money) if (m.t <= t) e = m; return e; };

function moneyBand() {
  const mid = 334, scale = (v) => mid - Math.max(-40, Math.min(26, ((v - TOTAL) / RULES.amount) * 13));
  const pts = run.money.map((m) => ({ t: m.t, v: m.a + m.b })), end = map.end;
  let line = '', areas = '', labels = '';
  pts.forEach((p, i) => {
    const x1 = map.x(p.t), last = i === pts.length - 1, x2 = last ? map.width : map.x(pts[i + 1].t), y = scale(p.v);
    line += `${i ? 'L' : 'M'}${x1} ${y}L${x2} ${y}`;
    if (p.v !== TOTAL && x2 - x1 > .5) {
      areas += `<rect class="${last ? 'wrong' : 'moving'}" x="${x1}" y="${Math.min(y, mid)}" width="${x2 - x1}" height="${Math.abs(y - mid)}"/>`;
      const text = p.v < TOTAL ? `${rupees(TOTAL - p.v)} ${last ? 'missing' : 'on its way'}` : `${rupees(p.v - TOTAL)} too much`;
      if (x2 - x1 > 90) labels += `<text class="band" x="${x1 + 6}" y="${p.v < TOTAL ? y + 13 : y - 5}">${text}</text>`;
    }
  });
  return `${areas}<path class="right" d="M0 ${mid}H${map.width}"/><path class="money" d="${line}"/>${labels}`;
}

function draw() {
  run = simulate(design, { faults, scene });
  TOTAL = run.startA + RULES.start; placed = [];
  const svg = $('svg'), room = $('scroll').clientWidth || 700;
  map = timeMap(run, room);
  svg.setAttribute('width', map.width); svg.setAttribute('height', HEIGHT); svg.setAttribute('viewBox', `0 0 ${map.width} ${HEIGHT}`);
  let s = '';
  for (const [name, y] of Object.entries(LANES)) {
    s += `<path class="lane" d="M0 ${y}H${map.width}"/>`;
    s += `<rect class="lane-hit" data-node="${name}" x="0" y="${y - 17}" width="${map.width}" height="34"/>`;
  }
  for (const g of map.gaps) s += `<text class="gap" text-anchor="middle" x="${g.x}" y="${HEIGHT - 4}">${g.ms} ms wait</text>`;
  for (const o of run.outages) {
    const y = LANES[o.node], x = map.x(o.from), x2 = o.to ? map.x(o.to) : map.width;
    s += `<rect class="down" x="${x}" y="${y - 11}" width="${Math.max(3, x2 - x)}" height="22" rx="4"/><text class="tag bolt" x="${x + 4}" y="${y - 15}">${o.to ? 'crashed' : 'phone off'}</text>`;
  }
  for (const d of run.disk) {
    const y = LANES[d.node], x = map.x(d.from);
    s += `<rect class="write" x="${x}" y="${y - 4}" width="${Math.max(3, map.x(d.t) - x)}" height="8" rx="2"></rect>`;
  }
  s += run.messages.slice(0, SHOWN).map(wire).join('');
  let was = run.money[0];
  for (const m of run.money.slice(1)) {
    for (const [k, n] of [['a', 'bankA'], ['b', 'bankB']]) if (m[k] !== was[k]) s += `<text class="tag" text-anchor="middle" x="${map.x(m.t)}" y="${LANES[n] + 21}">${m[k] > was[k] ? '+' : '−'}${rupees(Math.abs(m[k] - was[k]))}</text>`;
    was = m;
  }
  s += moneyBand();
  s += `<rect class="future" id="future" y="0" height="${HEIGHT}" x="0" width="0"/><path class="head" id="head" d=""/>`;
  s += `<g class="ghost" id="ghost" visibility="hidden"><path d="M2 -13L-7 2H-1L-3 13L7 -3H1Z"/><text x="10" y="-6"></text></g>`;
  svg.innerHTML = s;

  $('faults').innerHTML = faults.map((f, i) => `<li>${esc(faultName(f, run))}<button type="button" data-i="${i}" aria-label="Remove: ${esc(faultName(f, run))}">×</button></li>`).join('');
  $('clear').disabled = !faults.length;
  $('scene').value = scene;
  $('time').max = map.end;
  history.replaceState(null, '', toLink(design.id, { faults, scene }));
}

function seek(t, follow) {
  head = Math.max(0, Math.min(map.end, t));
  const done = head >= map.end, x = map.x(head), now = totalAt(head), sum = now.a + now.b;
  $('time').value = head;
  $('clock').textContent = `${Math.round(head)} ms`;
  $('head').setAttribute('d', done ? '' : `M${x} 8V352`);
  $('future').setAttribute('x', x); $('future').setAttribute('width', done ? 0 : Math.max(0, map.width - x));
  $('total').textContent = rupees(sum);
  $('customer').textContent = rupees(now.a); $('merchant').textContent = rupees(now.b);
  const said = run.answeredAt !== null && run.answeredAt <= head, off = run.outages.some((o) => o.node === 'phone' && o.from <= head);
  $('says').textContent = said ? (run.answer === 'PAID' ? 'Paid' : 'Failed') : off ? 'Off' : 'Waiting';
  const settled = done && sum !== TOTAL;
  $('total-note').textContent = sum === TOTAL ? 'in the two banks' : done ? (sum < TOTAL ? `in the two banks, ${rupees(TOTAL - sum)} short` : `in the two banks, ${rupees(sum - TOTAL)} too much`) : 'in the two banks, payment in progress';
  document.querySelector('.sum').classList.toggle('bad', settled);
  if (follow) {
    const box = $('scroll'), left = x - box.clientWidth * .6;
    if (left > box.scrollLeft || x < box.scrollLeft) box.scrollLeft = Math.max(0, left);
  }
  if (done) tell(); else { $('verdict').className = 'verdict'; $('verdict').innerHTML = ''; }
}
function tell() {
  const [title, text] = verdictText(run);
  $('verdict').className = `verdict${isBad(run) ? ' bad' : ''}`;
  $('verdict').innerHTML = `<b>${esc(title)}</b> ${esc(text)}${extra ? ` ${esc(extra)}` : ''}`;
}
function stop() { cancelAnimationFrame(frame); frame = 0; $('play').textContent = 'Play'; }
function play(from = 0) {
  stop();
  if (calm) return seek(map.end, true);
  // steady speed on screen, not in time, so squeezed waits pass quickly
  const x0 = map.x(from), distance = map.width - x0, length = Math.max(700, Math.min(9000, distance * 3.2)), began = performance.now();
  $('play').textContent = 'Pause';
  const tick = (now) => {
    const k = Math.min(1, (now - began) / length);
    seek(k === 1 ? map.end : map.t(x0 + distance * k), true);
    if (k < 1) frame = requestAnimationFrame(tick); else stop();
  };
  frame = requestAnimationFrame(tick);
}
function update({ from = 0, focus = '' } = {}) {
  closeMenu(); extra = ''; draw(); play(from);
  const el = focus && (document.querySelector(focus) || $('break'));
  if (el) el.focus({ preventScroll: true });
}
function addFault(f, from, focus) {
  // a new fault replaces one it contradicts: lost beats late, and a phone can only go off once
  const rest = faults.filter((g) => !(f.m && g.m === f.m && (g.type === f.type || f.type === 'drop' || g.type === 'drop')) && !(f.node === 'phone' && g.node === 'phone'));
  if (rest.length >= MOST) { stop(); closeMenu(); seek(map.end, true); extra = `${MOST} faults is the most. Remove one to add another.`; return tell(); }
  faults = [...rest, f];
  update({ from: Math.max(0, from - 30), focus });
}

/* Message menu */
function openMenu(g) {
  stop(); closeMenu();
  const m = run.messages[+g.dataset.m - 1], menu = $('menu'), box = g.querySelector('.wire').getBoundingClientRect();
  opener = m.m; g.classList.add('open');
  const own = faults.some((f) => f.m === m.m);
  menu.innerHTML = `<p>${esc(messageName(m))}, to ${esc(PLACES[m.to])}</p><button type="button" data-do="drop">Lose it</button><button type="button" data-do="dup">Deliver it twice</button><button type="button" data-do="delay">Deliver it 1.5 s late</button>${own ? '<button type="button" data-do="undo">Leave it alone</button>' : ''}`;
  menu.hidden = false;
  const left = Math.min(Math.max(8, box.left + Math.min(box.width, 90) / 2), document.documentElement.clientWidth - menu.offsetWidth - 8);
  menu.style.left = `${left + scrollX}px`; const under = box.bottom + 8 + menu.offsetHeight <= innerHeight - 8;
  menu.style.top = `${scrollY + (under ? box.bottom + 8 : Math.max(8, box.top - menu.offsetHeight - 8))}px`;
  menu.querySelector('button').focus({ preventScroll: true });
}
function closeMenu(back) {
  if ($('menu').hidden) return;
  $('menu').hidden = true;
  const g = document.querySelector(`.msg[data-m="${opener}"]`);
  if (g) { g.classList.remove('open'); if (back) g.focus(); }
}
$('menu').addEventListener('click', (e) => {
  const what = e.target.dataset.do, m = run.messages[opener - 1], focus = `.msg[data-m="${opener}"]`;
  if (!what) return;
  if (what === 'undo') { faults = faults.filter((f) => f.m !== m.m); return update({ from: Math.max(0, m.sent - 30), focus }); }
  addFault(what === 'drop' ? { type: 'drop', m: m.m } : what === 'dup' ? { type: 'dup', m: m.m, d: 300 } : { type: 'delay', m: m.m, d: 1500 }, m.sent, focus);
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(true); });
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#menu, .msg')) closeMenu(); });

/* Timeline */
const timeUnder = (e) => Math.max(1, map.t(e.clientX - $('svg').getBoundingClientRect().left));
$('svg').addEventListener('click', (e) => {
  const g = e.target.closest('.msg'), lane = e.target.closest('.lane-hit');
  if (g && !g.classList.contains('own')) openMenu(g);
  else if (lane) { const at = timeUnder(e); addFault({ type: 'crash', node: lane.dataset.node, at }, at); }
});
$('svg').addEventListener('keydown', (e) => {
  const g = e.target.closest('.msg');
  if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openMenu(g); }
});
$('svg').addEventListener('pointermove', (e) => {
  const lane = e.target.closest && e.target.closest('.lane-hit'), ghost = $('ghost');
  if (!ghost) return;
  if (!lane || e.pointerType === 'touch') return ghost.setAttribute('visibility', 'hidden');
  const x = e.clientX - $('svg').getBoundingClientRect().left;
  ghost.setAttribute('visibility', 'visible');
  ghost.setAttribute('transform', `translate(${x} ${LANES[lane.dataset.node]})`);
  ghost.lastElementChild.textContent = lane.dataset.node === 'phone' ? 'Switch off' : 'Crash';
  ghost.lastElementChild.setAttribute('x', x > map.width - 70 ? -68 : 10);
});
$('svg').addEventListener('pointerleave', () => $('ghost') && $('ghost').setAttribute('visibility', 'hidden'));
$('lanes').innerHTML = Object.entries(LANES).map(([n, y]) => `<div style="top:${y}px"><b>${PLACES[n]}</b><button type="button" data-node="${n}">${n === 'phone' ? 'Switch off' : 'Crash'}</button></div>`).join('') + '<div style="top:334px"><b>Money in both banks</b></div>';
$('lanes').addEventListener('click', (e) => {
  const node = e.target.dataset.node;
  if (node) { const at = Math.max(1, Math.round(head)); addFault({ type: 'crash', node, at }, at); }
});
for (const n of SERVERS) document.querySelector(`#lanes [data-node="${n}"]`).title = 'Crashes this server at the current time on the slider';

/* Controls */
$('play').addEventListener('click', () => (frame ? stop() : play(head >= map.end ? 0 : head)));
$('time').addEventListener('input', (e) => { stop(); seek(+e.target.value, true); });
$('clear').addEventListener('click', () => { faults = []; update(); });
$('scene').addEventListener('change', (e) => { scene = e.target.value; update(); });
$('faults').addEventListener('click', (e) => { if (e.target.dataset.i) { const i = +e.target.dataset.i; faults = faults.filter((_, j) => j !== i); update({ focus: `#faults [data-i="${Math.min(i, faults.length - 1)}"]` }); } });
$('share').addEventListener('click', async () => {
  let done = 'Copied';
  try { await navigator.clipboard.writeText(location.href); } catch { done = 'Copy it from the address bar'; }
  $('share').textContent = done;
  setTimeout(() => { $('share').textContent = 'Copy link'; }, 2000);
});
$('break').addEventListener('click', () => {
  stop();
  const b = $('break'), target = design;
  b.disabled = true; b.textContent = 'Searching…';
  setTimeout(() => {
    b.disabled = false; b.textContent = 'Break it for me';
    if (target !== design) return;
    const found = findBreak(target);
    if (found) { faults = found.faults; scene = found.scene; return update({ focus: '#break' }); }
    let tried = 0;
    for (const depth of [1, 2]) for (const _ of everyRun(target, depth)) tried++;
    update({ focus: '#break' }); stop();
    faults = []; scene = 'normal'; draw(); seek(map.end, true);
    extra = `I tried ${tried.toLocaleString('en-IN')} runs with one or two faults and could not break it. Your turn.`;
    tell();
  }, 30);
});

/* Designs, code and scores */
const fewest = (d) => {
  const r = RESULTS[d.id];
  if (!r) return '';
  if (r.fewest === 0) return 'Breaks with no fault at all';
  return r.fewest === null ? 'Not broken yet' : `Breaks with ${r.fewest} fault${r.fewest === 1 ? '' : 's'}`;
};
const pick = (d) => `<button type="button" data-id="${d.id}" aria-pressed="false"><b>${esc(d.name)}</b><span>${fewest(d)}</span></button>`;
const flawed = DESIGNS.filter((d) => d.flaw), sound = DESIGNS.filter((d) => !d.flaw);
$('designs').innerHTML = `<h3>Built around a mistake</h3>${flawed.map(pick).join('')}<h3>Sound</h3>${sound.map(pick).join('')}<h3>Written by AI, unedited</h3>${AI_DESIGNS.map(pick).join('')}`;
$('designs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { choose(b.dataset.id); faults = []; update(); } });
function paint(source) {
  return esc(source).split('\n').map((l) => {
    const at = l.search(/(^|\s)\/\//);
    const code = at < 0 ? l : l.slice(0, at), note = at < 0 ? '' : `<i>${l.slice(at)}</i>`;
    return code.replace(/\byield\b\*?/g, '<b>$&</b>') + note;
  }).join('\n');
}
function choose(id) {
  design = ALL.find((d) => d.id === id) || DESIGNS[0];
  for (const b of $('designs').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.id === design.id));
  const on = $('designs').querySelector('[aria-pressed="true"]'), row = $('designs');
  if (row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - row.offsetLeft - 20;
  $('code-title').textContent = design.name;
  $('code-idea').textContent = [design.idea, design.flaw].filter(Boolean).join(' ');
  $('source').innerHTML = paint(design.source || sourceOf(design));
}
const share = (broken, tried) => {
  if (!broken) return `<td class="zero">0<small>of ${tried.toLocaleString('en-IN')}</small></td>`;
  const p = (100 * broken) / tried;
  return `<td>${p < .1 ? p.toFixed(2) : p.toFixed(1)}%<small>of ${tried.toLocaleString('en-IN')}</small></td>`;
};
$('rows').innerHTML = ALL.filter((d) => RESULTS[d.id]).map((d) => {
  const r = RESULTS[d.id];
  return `<tr><th scope="row">${esc(d.name)}</th>${share(r.one.broken, r.one.tried)}${share(r.two.broken, r.two.tried)}${share(r.stormsBroken, r.storms)}</tr>`;
}).join('');
$('ai-note').innerHTML = AI_NOTE;

let wide = 0;
new ResizeObserver(() => { const w = $('scroll').clientWidth; if (wide && Math.abs(w - wide) > 4) { const was = map.end, at = head; stop(); closeMenu(); draw(); seek(at >= was ? map.end : at, true); } wide = w; }).observe($('scroll'));
addEventListener('hashchange', () => { load(); update(); });
function load() { const l = fromLink(location.hash); choose(l.design); faults = l.faults; scene = l.scene; }
load(); update();
