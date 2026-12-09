import {describe, expect, it} from 'vitest';
import {allPowerMask, beliefPowers, inferAssignments, originalInventory, powerBit, type PowerEvent} from './jointBelief';
import {eventProbability, initialMemory, projectMemory, remember} from './beliefMemory';

const roster = Array.from({length:16}, (_, id) => ({
  id: `p${id}`, side: 'white' as const, visual: 'pawn' as const, initialSquare: {row: Math.floor(id / 8), col: id % 8},
}));

describe('joint original-power posterior', () => {
  it('propagates a uniform opening prior and both Knight identifications through all inventory slots', () => {
    const start = initialMemory(roster);
    const initial = projectMemory(start);
    expect(Object.values(initial.originals.p0)).toEqual([.5, .125, .125, .125, .0625, .0625]);
    const one = remember(start, 1, [], undefined, {p0: powerBit('knight')});
    const first = projectMemory(one);
    expect(first.originals.p0.knight).toBe(1);
    expect(first.originals.p1.knight).toBeCloseTo(1 / 15, 14);
    const two = remember(one, 2, [], undefined, {p2: powerBit('knight')});
    const second = projectMemory(two);
    expect(second.originals.p1.knight).toBe(0);
    expect(second.originals.p2.knight).toBe(1);
    for (const [index,power] of beliefPowers.entries()) {
      expect(Object.values(second.originals).reduce((sum, distribution) => sum + distribution[power], 0))
        .toBeCloseTo(originalInventory[index], 13);
    }
    for (const distribution of Object.values(second.originals)) {
      expect(Object.values(distribution).reduce((sum, probability) => sum + probability, 0)).toBeCloseTo(1, 14);
    }
    expect(eventProbability(start,{p0:powerBit('king'),p1:powerBit('king')})).toBeCloseTo(2 / 16, 14);
  });

  it('matches brute force and conditional draw frequencies with overlapping clauses', () => {
    const [pawn, knight, bishop] = ['pawn','knight','bishop'].map(power => powerBit(power as 'pawn'|'knight'|'bishop'));
    const allowed = {a:pawn|knight,b:pawn|knight|bishop,c:knight|bishop,d:pawn|bishop};
    const clauses: PowerEvent[] = [{a:knight,b:bishop}, {c:knight,d:pawn}];
    const inventory = [2,1,1,0,0,0];
    const exact = inferAssignments(allowed,clauses,inventory);
    const ids = Object.keys(allowed) as (keyof typeof allowed)[];
    const brute: Record<string,typeof beliefPowers[number]>[] = [];
    const visit = (index:number, allocation:Record<string,typeof beliefPowers[number]>, remaining:number[]) => {
      if (index === ids.length) {
        if (clauses.every(clause=>Object.entries(clause).some(([id,mask])=>powerBit(allocation[id]) & (mask ?? 0)))) brute.push(allocation);
        return;
      }
      for (const [powerIndex,power] of beliefPowers.entries()) {
        const id=ids[index];
        if (!remaining[powerIndex] || !(allowed[id] & powerBit(power))) continue;
        const next = [...remaining]; next[powerIndex]--;
        visit(index+1,{...allocation,[id]:power},next);
      }
    };
    visit(0,{},inventory);
    expect(brute.length).toBeGreaterThan(1);
    expect(exact.total).toBe(brute.length);
    const expected = exact.probabilities();
    let seed=29;
    const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
    const draws = Array.from({length:8000}, () => exact.sample(random)!);
    for (const id of ids) for (const power of beliefPowers) {
      const probability=brute.filter(assignment=>assignment[id]===power).length/brute.length;
      expect(expected[id][power]).toBe(probability);
      expect(draws.filter(assignment=>assignment[id]===power).length/draws.length).toBeCloseTo(probability, 1);
    }
  });

  it('retrospectively identifies a captured piece and preserves original pawn inventory after promotion', () => {
    let memory=initialMemory(roster);
    memory=remember(memory,2,[],{from:{row:0,col:0},to:{row:1,col:0},capturedPieceId:'p1'},
      {p1:powerBit('knight')|powerBit('bishop')});
    expect(projectMemory(memory).originals.p1.knight).toBeGreaterThan(0);
    memory=remember(memory,3,[],undefined,{p2:powerBit('knight'),p3:powerBit('knight')});
    expect(projectMemory(memory).originals.p1.bishop).toBe(1);
    expect(memory.pieces.p1.capturedAt).toBe(2);
    memory=remember(memory,4,[],{from:{row:1,col:0},to:{row:0,col:0},pieceId:'p4',promotion:'rook'},
      {p4:powerBit('pawn')});
    const after=projectMemory(memory);
    expect(after.originals.p4.pawn).toBe(1);
    expect(after.probabilities.p4.rook).toBe(1);
    expect(after.probabilities.p4.pawn).toBe(0);
    expect(memory.pieces.p4.moves).toEqual([4]);
  });

  it('reports unsatisfiable and bounded computations without treating either as a posterior', () => {
    const allowed = Object.fromEntries(roster.map(piece=>[piece.id,allPowerMask]));
    expect(inferAssignments(allowed,[{}]).total).toBe(0);
    const bounded=inferAssignments(allowed,[],originalInventory,1);
    expect(bounded.limited).toBe(true);
    expect(bounded.sample(()=>.5)).toBeUndefined();
    const expired=inferAssignments(allowed,[],originalInventory,972,performance.now()-1);
    expect(expired.limitReason).toBe('deadline');
    expect(expired.sample(()=>.5)).toBeUndefined();
  });
});
