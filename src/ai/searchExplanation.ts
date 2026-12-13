import { moveKey, type AiSearchReport, type Move } from '../game/engine';
import {toUci} from './fairy/position';

export const SEARCH_EXPLANATIONS_ENABLED = true;

export type SearchExplanation = { ply:number; move:Move; reason:string };

export function explainAiMove(report:AiSearchReport, move:Move, ply:number, fallback:boolean,
  mechanism?:'engine'|'tactical'|'legal'):SearchExplanation {
  const derived=report.diagnostics?.fairy;
  if (!fallback&&derived?.used==='fairy') {
    const alternative=derived.alternatives?.find(item=>item.move===toUci(move));
    return {ply,move,reason:alternative
      ? `Earlier Fairy-Stockfish candidates failed referee validation. The referee accepted a safety alternative supported by ${alternative.source}.`
      : `Fairy-Stockfish evaluated this candidate in the representative positions where it was legal. The referee accepted the move.`};
  }
  const index=report.finalCandidateScores.findIndex(candidate=>moveKey(candidate.move)===moveKey(move));
  const evidence=report.finalCandidateScores[index]?.evidence;
  const facts:string[]=[];
  if(fallback||index<0) {
    facts.push(mechanism==='tactical'?'Emergency tactical ranking based on public threats, material and move history.'
      : 'Rules-engine fallback after the search candidates were unavailable or illegal.');
    if(report.source==='WORKER_FALLBACK'||report.source==='ERROR_FALLBACK') facts.push(`${report.source}. ${report.termination}.`);
  } else {
    facts.push(index===0?'Top-ranked search move.':`Accepted candidate #${index+1} after earlier candidates failed rules validation.`);
    if(evidence?.forcedMatePlies) facts.push(`Forced win proved in ${evidence.forcedMatePlies} plies in the resolved position.`);
    else if(evidence?.sharedReplyScore!==undefined) facts.push('Scored a shared continuation across sampled positions with the same observed reply.');
    else if(evidence?.searchedDepth) facts.push(evidence.searchedDepth===report.diagnostics?.usablePartialDepth?
      `Compared fully evaluated candidates at depth ${evidence.searchedDepth} before the layer was interrupted.`:
      `Search completed depth ${evidence.searchedDepth}.`);
    else if(report.source==='FORCED_LEGAL_MOVE') facts.push('Only legal move in the resolved position.');
    else if(report.source==='BUDGET_FALLBACK'||report.finalCandidateScores[index].worldEvidence?.some(world=>world.status==='not-screened'||world.status==='not-generated')) {
      facts.push('Decision deadline reached before screening completed.');
    }
    else facts.push('Ranked by the immediate safety pass.');
    if(evidence) {
      facts.push(`Rules-checked in ${evidence.coverage}/${report.sampledWorlds} sampled positions.`);
      if(evidence.validation) facts.push(`Rechecked terminal or exchange assumptions in ${evidence.validation.representatives.length} additional sampled positions.`);
      if(evidence.tacticalExtensions) facts.push('Search extended a fork or a line attack.');
      if(evidence.draws) facts.push(`Immediate draw in ${evidence.draws} sampled positions.`);
      if(evidence.immediateMates) facts.push(`Allows an immediate forced loss in ${evidence.immediateMates} sampled positions.`);
      else if(!evidence.forcedMatePlies&&!evidence.draws&&evidence.screenedWorlds) facts.push(`Worst screened immediate exchange loss estimated at ${(evidence.worstReplyLoss/100).toFixed(1)} pawns.`);
    }
  }
  return {ply,move,reason:facts.join(' ')};
}

export function formatSearchExplanations(entries:readonly SearchExplanation[]):string[] {
  const square=(position:Move['from'])=>`${'abcdefgh'[position.col]}${8-position.row}`;
  return ['## AI Move Explanations','',...entries.map(({ply,move,reason})=>
    `- Ply ${ply}, ${square(move.from)} → ${square(move.to)}${move.promotion?` (${move.promotion})`:''}. ${reason}`),''];
}
