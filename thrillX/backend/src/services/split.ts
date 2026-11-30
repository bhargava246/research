/** Shared-expense splitting (UC-11). Works in integer paise to avoid float drift. */
export interface Exp { amount: number; paid_by: string; split_among: string[] }
export interface Settlement { from: string; to: string; amount: number }

export function balances(expenses: Exp[]): Map<string, number> {
  const bal = new Map<string, number>();
  for (const e of expenses) {
    const total = Math.round(e.amount * 100);
    const people = e.split_among.length ? e.split_among : [e.paid_by];
    const base = Math.floor(total / people.length);
    let rem = total - base * people.length; // distribute leftover paise deterministically
    bal.set(e.paid_by, (bal.get(e.paid_by) ?? 0) + total);
    for (const p of people) {
      const share = base + (rem-- > 0 ? 1 : 0);
      bal.set(p, (bal.get(p) ?? 0) - share);
    }
  }
  return bal; // positive = is owed, negative = owes (paise)
}

/** Greedy minimal-ish settlement. */
export function settle(expenses: Exp[]): { balances: Record<string, number>; settlements: Settlement[] } {
  const bal = balances(expenses);
  const cred = [...bal].filter(([, v]) => v > 0).map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v);
  const debt = [...bal].filter(([, v]) => v < 0).map(([k, v]) => ({ k, v: -v })).sort((a, b) => b.v - a.v);
  const out: Settlement[] = [];
  let i = 0, j = 0;
  while (i < cred.length && j < debt.length) {
    const amt = Math.min(cred[i].v, debt[j].v);
    if (amt > 0) out.push({ from: debt[j].k, to: cred[i].k, amount: amt / 100 });
    cred[i].v -= amt; debt[j].v -= amt;
    if (cred[i].v === 0) i++;
    if (debt[j].v === 0) j++;
  }
  return { balances: Object.fromEntries([...bal].map(([k, v]) => [k, v / 100])), settlements: out };
}
