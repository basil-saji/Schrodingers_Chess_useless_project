import type {Move, Power, PublicPiece, Square} from '../game/engine.ts';
import {allPowerMask, beliefPowers, inferAssignments, powerBit, powersInMask, type PowerEvent} from './jointBelief.ts';

export type RosterPiece = Pick<PublicPiece, 'id' | 'side' | 'visual' | 'initialSquare'>;
type Evidence = {ply: number; reason: string; pieces: PowerEvent; check?: boolean};
type RememberedPiece = {
  visual: Power;
  start: Square;
  square?: Square;
  moves: number[];
  capturedAt?: number;
  promotion?: {ply: number; power: Power};
  mask: number;
};

export type BeliefMemory = {
  pieces: Record<string, RememberedPiece>;
  clauses: PowerEvent[];
  evidence: Evidence[];
  ply: number;
  recovery?: string;
};
const inferenceCache = new WeakMap<BeliefMemory, ReturnType<typeof solveMemory>>();

export function initialMemory(roster: readonly RosterPiece[]): BeliefMemory {
  return {pieces: Object.fromEntries(roster.map(piece => [piece.id, {
    visual: piece.visual, start: piece.initialSquare, square: piece.initialSquare, moves: [], mask: allPowerMask,
  }])), clauses: [], evidence: [], ply: 0};
}

/** All observations address persistent IDs and use original-power masks. */
export function remember(memory: BeliefMemory, ply: number, current: readonly PublicPiece[], move?: Move,
  movement?: PowerEvent, check?: {present: boolean; attackers: PowerEvent; reason?: string}, movementReason = 'Observed legal movement',
  royalSafety: PowerEvent = {}) {
  const pieces = {...memory.pieces};
  const evidence = [...memory.evidence];
  const clauses = [...memory.clauses];
  if (movement) evidence.push({ply, reason: movementReason, pieces: movement});
  if (Object.keys(royalSafety).length) evidence.push({ply, reason: 'Opponent royal cannot remain attacked after moving', pieces: royalSafety});
  const present = new Map(current.map(piece => [piece.id, piece.square]));
  for (const [id, prior] of Object.entries(pieces)) {
    const observed = move?.pieceId === id || (move?.isCastling && !!movement && id in movement);
    const promotion = move?.pieceId === id && move.promotion ? {ply, power: move.promotion} : prior.promotion;
    const capture = move?.capturedPieceId === id;
    const nextSquare = present.get(id);
    const noCheckMask = check && !check.present ? ~(check.attackers[id] ?? 0) : allPowerMask;
    pieces[id] = {...prior, square: nextSquare, promotion,
      capturedAt: capture ? ply : prior.capturedAt, moves: observed ? [...prior.moves, ply] : prior.moves,
      mask: prior.mask & (movement?.[id] ?? allPowerMask) & noCheckMask & (royalSafety[id] ?? allPowerMask)};
  }
  if (check) {
    evidence.push({ply, reason: check.reason ?? (check.present ? 'Announced check' : 'Announced absence of check'), pieces: check.attackers, check: check.present});
    if (check.present) clauses.push(check.attackers);
  }
  return {...memory, pieces, evidence, clauses, ply};
}

function solveMemory(memory: BeliefMemory, constraints: PowerEvent, stateLimit = 8_000, deadline = Infinity) {
  const allowed = Object.fromEntries(Object.entries(memory.pieces).map(([id, piece]) => [id, piece.mask & (constraints[id] ?? allPowerMask)]));
  const distinct = new Map<string, PowerEvent>();
  for (const clause of memory.clauses) {
    const relevant = Object.fromEntries(Object.entries(allowed).flatMap(([id, mask]) => {
      const intersection = mask & (clause[id] ?? 0);
      return intersection ? [[id, intersection]] : [];
    }));
    if (Object.entries(relevant).some(([id, mask]) => mask === allowed[id])) continue;
    distinct.set(JSON.stringify(relevant), relevant);
  }
  const clauses = [...distinct.values()];
  const exact = inferAssignments(allowed, clauses, undefined, stateLimit, deadline - 5);
  if (!exact.limited) return {allowed, clauses, model: exact, method: 'exact' as const, approximation: undefined};
  // A bounded factorized proposal can overstate support. Worlds are still
  // required to satisfy all clauses by rejection conditioning.
  return {allowed, clauses, model: inferAssignments(allowed, [], undefined, 972, deadline),
    method: 'factorized proposal' as const, approximation: exact.limitReason};
}

export function inferMemory(memory: BeliefMemory, constraints: PowerEvent = {}, deadline = Infinity) {
  if (Object.keys(constraints).some(id => (memory.pieces[id]?.mask & constraints[id]) !== memory.pieces[id]?.mask)) {
    return solveMemory(memory, constraints, 8_000, deadline);
  }
  const cached = inferenceCache.get(memory);
  if (cached) return cached;
  const inference = solveMemory(memory, constraints,8_000,deadline);
  if (inference.approximation!=='deadline'&&!inference.model.limited) inferenceCache.set(memory, inference);
  return inference;
}

/** Exact probability that at least one literal is true, accounting for shared inventory. */
export function eventProbability(memory: BeliefMemory, event: PowerEvent, deadline = Infinity): number | undefined {
  const base = inferMemory(memory,{},deadline);
  if (!base.model.total || base.method !== 'exact') return;
  const excluded = solveMemory(memory,Object.fromEntries(Object.entries(event).map(([id,mask])=>[id,allPowerMask^mask])),2500,deadline);
  if (excluded.method !== 'exact') return;
  return 1 - excluded.model.total / base.model.total;
}

export function projectMemory(memory: BeliefMemory, inference = inferMemory(memory)) {
  const originals = inference.model.probabilities();
  const candidates: Record<string, Power[]> = {};
  const probabilities: Record<string, Partial<Record<Power, number>>> = {};
  for (const [id, piece] of Object.entries(memory.pieces)) {
    const original = originals[id];
    const supported = powersInMask(inference.allowed[id]).filter(power => original[power] > 0);
    candidates[id] = inference.model.total ? piece.promotion ? [piece.promotion.power] : supported : [];
    probabilities[id] = piece.promotion && inference.model.total ?
      {...Object.fromEntries(Object.keys(original).map(power => [power, 0])), [piece.promotion.power]: 1} : original;
  }
  return {originals, probabilities, candidates, method: inference.method, assignments: inference.model.total};
}

export function matchesEvents(assignment: Record<string, Power>, clauses: readonly PowerEvent[]) {
  return clauses.every(clause => Object.entries(clause).some(([id, mask]) => powerBit(assignment[id]) & mask));
}

export function inspectMemory(memory: BeliefMemory) {
  const projected = projectMemory(memory);
  const vector = (distribution: Partial<Record<Power, number>>) => beliefPowers.map(power =>
    Number((distribution[power] ?? 0).toPrecision(8)));
  return {
    ply: memory.ply, method: projected.method, assignments: projected.assignments, recovery: memory.recovery,
    powers: beliefPowers,
    pieces: Object.fromEntries(Object.entries(memory.pieces).map(([id,piece]) => [id,{
      visual: piece.visual, start: piece.start, square: piece.square, capturedAt: piece.capturedAt,
      moves: piece.moves, promotion: piece.promotion, originalMask: piece.mask,
      possible: projected.candidates[id], original: vector(projected.originals[id]), current: vector(projected.probabilities[id]),
    }])),
    evidence: memory.evidence.filter(event=>event.ply>=memory.ply-1),
  };
}
export type BeliefInspection = ReturnType<typeof inspectMemory>;
