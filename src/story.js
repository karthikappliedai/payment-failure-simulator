import { RULES, MONEY_WRONG } from './sim.js';

export const rupees = (n) => (Number.isFinite(n) ? '₹' + n.toLocaleString('en-IN') : '₹?');
export const PLACES = { phone: 'Customer’s phone', app: 'Payment app', bankA: 'Customer’s bank', bankB: 'Merchant’s bank' };
const place = (n) => 'The ' + PLACES[n][0].toLowerCase() + PLACES[n].slice(1);

export function messageName({ body, to, reply }) {
  const b = body && typeof body === 'object' ? body : {};
  if (reply) {
    if (b.status) return { PAID: 'Paid', FAILED: 'Failed', OK: 'Done', CLOSED: 'Refused' }[b.status] || String(b.status).toLowerCase();
    if ('found' in b) return b.found ? 'It arrived' : 'Not here';
    return b.ok === true ? 'Done' : b.ok === false ? 'Refused' : 'Reply';
  }
  if (b.type === 'pay') return 'Pay ₹500';
  if (b.type === 'debit') return 'Take ₹500';
  if (b.type === 'credit') return to === 'bankA' ? 'Refund ₹500' : 'Give ₹500';
  const known = { refund: 'Refund ₹500', void: 'Refund ₹500', hold: 'Hold ₹500', capture: 'Take ₹500', release: 'Let go of ₹500', status: 'Did it arrive?', cancel: 'Cancel it', later: 'Finish later' };
  if (known[b.type]) return known[b.type];
  return String(b.type || 'Request').toLowerCase().slice(0, 18);
}

export function faultName(f, run) {
  if (f.type === 'crash') return f.node === 'phone' ? `The customer’s phone goes off at ${f.at} ms` : `${place(f.node)} crashes at ${f.at} ms`;
  const msg = run.messages[f.m - 1], what = msg ? `“${messageName(msg)}” to ${place(msg.to).toLowerCase()}` : `Message ${f.m} (not sent in this run)`;
  if (f.type === 'drop') return `${what} is lost`;
  if (f.type === 'dup') return `${what} arrives again ${f.d} ms later`;
  return `${what} is ${f.d} ms late`;
}

export function verdictText(run) {
  const left = run.startA - run.a, arrived = run.b - RULES.start, gap = rupees(Math.abs(left - arrived));
  const paid = left === 0 ? 'The customer paid nothing' : left < 0 ? `The customer gained ${rupees(-left)}` : `The customer paid ${rupees(left)}`;
  const got = arrived === 0 ? 'The merchant received nothing' : `The merchant received ${rupees(arrived)}`;
  switch (run.verdict) {
    case 'lost': return [`${gap} is gone.`, `${paid}. ${got}.`];
    case 'created': return [`${gap} came from nowhere.`, `${paid}. ${got}.`];
    case 'repeated': return left < 0 ? ['Money moved the wrong way.', `${paid}.`] : [`The customer was charged ${rupees(left)} for a ₹500 payment.`, 'The books balance, so a totals check would miss this.'];
    case 'overdrawn': return ['The customer’s account is overdrawn.', `It had ${rupees(run.startA)} and the bank took ${rupees(left)}.`];
    case 'forced': return ['Money landed in a closed account.', `${paid}. ${got}.`];
    case 'corrupt': return ['A balance is no longer a number.', 'The bank’s record is damaged.'];
    case 'lied': return ['The customer was told the wrong thing.', left ? 'The app said it failed, but the money moved.' : 'The app said it was paid, but nothing moved.'];
    case 'silent': return ['The customer never got an answer.', left ? 'The money moved, but the app never said so.' : 'Nothing moved, and the app never said so.'];
    default:
      if (run.answer === null) return ['Safe.', left ? 'The phone is off, but the ₹500 still arrived once.' : 'The phone is off and no money moved.'];
      return ['Safe.', left ? '₹500 moved once, and the customer was told it was paid.' : 'Nothing moved, and the customer was told it failed.'];
  }
}
export const isBad = (run) => run.verdict !== 'safe';
export const isMoneyBad = (run) => MONEY_WRONG.has(run.verdict);
