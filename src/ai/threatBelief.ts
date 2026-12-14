import type {BeliefDistribution, Power} from '../game/engine.ts';
import {eventProbability, type BeliefMemory} from './beliefMemory.ts';
import {powerBit} from './jointBelief.ts';

export type ThreatHypothesis = {id: string; target: string; power: Power; royal: boolean; marginal: number};

export function threatHypotheses(
  attacks: readonly Omit<ThreatHypothesis, 'marginal'>[],
  probabilities: Record<string, BeliefDistribution> = {},
) {
  return attacks.flatMap(attack => {
    const marginal = probabilities[attack.id]?.[attack.power] ?? 0;
    return marginal ? [{...attack, marginal}] : [];
  }).sort((a,b) => Number(b.royal) - Number(a.royal) || b.marginal - a.marginal);
}

/** The geometric event is an upper bound on the probability of a legal capture. */
export function geometricThreatProbability(memory: BeliefMemory, attacks: readonly ThreatHypothesis[], deadline = Infinity) {
  if (!attacks.length) return 0;
  const event: Record<string, number> = {};
  for (const {id,power} of attacks) {
    const origin = memory.pieces[id]?.promotion ? 'pawn' : power;
    event[id] = (event[id] ?? 0) | powerBit(origin);
  }
  return eventProbability(memory,event,deadline);
}
