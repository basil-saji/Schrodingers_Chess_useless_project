import type {Power, RandomSource} from '../game/engine.ts';

export const beliefPowers = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'] as const;
export const originalInventory = [8, 2, 2, 2, 1, 1] as const;
export const allPowerMask = (1 << beliefPowers.length) - 1;
export const powerBit = (power: Power) => 1 << beliefPowers.indexOf(power);
export const powersInMask = (mask: number) => beliefPowers.filter(power => mask & powerBit(power));
export type PowerEvent = Readonly<Record<string, number>>;
export type Assignment = Record<string, Power>;

/** Uniform original assignments conditioned on unary masks and disjunctive public events. */
export function inferAssignments(
  allowed: PowerEvent, clauses: readonly PowerEvent[] = [], inventory: readonly number[] = originalInventory,
  stateLimit = 24_000, deadline = Infinity,
) {
  const ids = Object.keys(allowed).sort((a,b) => powersInMask(allowed[a]).length - powersInMask(allowed[b]).length || a.localeCompare(b));
  if (ids.length !== inventory.reduce((total, count) => total + count, 0)) throw new Error('Roster and inventory sizes differ');
  const strides = inventory.map((_, index) => inventory.slice(0, index).reduce((product, count) => product * (count + 1), 1));
  const full = inventory.reduce((state, count, index) => state + count * strides[index], 0);
  const options = ids.map(id => beliefPowers.map((_, index) => index).filter(index => allowed[id] & (1 << index)));
  const fulfilled = ids.map(id => beliefPowers.map((_, power) => clauses.reduce((mask, clause, index) =>
    (clause[id] & (1 << power)) ? mask | (1n << BigInt(index)) : mask, 0n)));
  const available = Array<bigint>(ids.length + 1).fill(0n);
  for (let index = ids.length - 1; index >= 0; index--) {
    available[index] = options[index].reduce((mask, power) => mask | fulfilled[index][power], available[index + 1]);
  }
  const initialClauses = (1n << BigInt(clauses.length)) - 1n;
  const memo: (Map<bigint, number> | undefined)[] = Array(full + 1);
  let states = 0;
  let limitReason: 'state-cap'|'deadline'|undefined;
  const hasPower = (state: number, power: number) => Math.floor(state / strides[power]) % (inventory[power] + 1) > 0;
  function count(index: number, state: number, pending: bigint): number {
    if ((pending & available[index]) !== pending) return 0;
    if (!state) return pending ? 0 : 1;
    const table = memo[state] ??= new Map();
    const cached = table.get(pending);
    if (cached !== undefined) return cached;
    if (limitReason) return 0;
    if (++states > stateLimit) {
      limitReason = 'state-cap';
      return 0;
    }
    if ((states & 31) === 1 && performance.now()>=deadline) {
      limitReason = 'deadline';
      return 0;
    }
    let total = 0;
    for (const power of options[index]) {
      if (hasPower(state, power)) total += count(index + 1, state - strides[power], pending & ~fulfilled[index][power]);
    }
    table.set(pending, total);
    return total;
  }
  const total = count(0, full, initialClauses);
  const limited = limitReason!==undefined;

  function probabilities() {
    const marginals: Record<string, Record<Power, number>> = {};
    let frontier = new Map([[full, new Map([[initialClauses, 1]])]]);
    for (let index = 0; index < ids.length; index++) {
      const weights = beliefPowers.map(() => 0);
      const next = new Map<number, Map<bigint, number>>();
      if (!limited && total) for (const [state, entries] of frontier) for (const [pending, prefixCount] of entries) {
        for (const power of options[index]) {
          if (!hasPower(state, power)) continue;
          const remaining = state - strides[power], suffix = pending & ~fulfilled[index][power];
          const completions = count(index + 1, remaining, suffix);
          if (!completions) continue;
          weights[power] += prefixCount * completions;
          const group = next.get(remaining) ?? new Map<bigint, number>();
          group.set(suffix, (group.get(suffix) ?? 0) + prefixCount);
          next.set(remaining, group);
        }
      }
      marginals[ids[index]] = Object.fromEntries(beliefPowers.map((power, i) => [power, total && !limited ? weights[i] / total : 0])) as Record<Power, number>;
      frontier = next;
    }
    return marginals;
  }

  function sample(random: RandomSource): Assignment | undefined {
    if (!total || limited) return;
    let state = full, pending = initialClauses;
    const assignment: Assignment = {};
    for (const [index, id] of ids.entries()) {
      let draw = random() * count(index, state, pending);
      for (const power of options[index]) {
        if (!hasPower(state, power)) continue;
        const remaining = state - strides[power], suffix = pending & ~fulfilled[index][power];
        const completions = count(index + 1, remaining, suffix);
        if (completions && draw < completions) {
          assignment[id] = beliefPowers[power];
          state = remaining;
          pending = suffix;
          break;
        }
        draw -= completions;
      }
    }
    return assignment;
  }

  return {total: limited ? 0 : total, limited, limitReason, states, probabilities, sample};
}
