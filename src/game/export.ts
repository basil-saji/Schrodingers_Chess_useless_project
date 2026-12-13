import type { AiSearchReport, GameState, Move, Piece, Power, Side, Square } from './engine';
import { moveKey } from './engine';
import { SEARCH_EXPLANATIONS_ENABLED, formatSearchExplanations, type SearchExplanation } from '../ai/searchExplanation';
import { aiBuildIdentity } from '../ai/buildIdentity';

const files = 'ABCDEFGH';
const name = (square: Square) => `${files[square.col]}${8 - square.row}`;
const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const pieceForMove = (move: Move, state: GameState) => state.initialPieces?.find(piece => piece.id === move.pieceId);

export type ExportOptions = { humanSide: Side; aiSide: Side; telemetry?: Array<AiSearchReport & { ply: number }>; explanations?: readonly SearchExplanation[] };

export type GameOverBoardView = 'reveal' | 'final';

export interface GameOverDisplayPiece {
  id: string;
  side: Side;
  square: Square;
  glyphType: Power;
  visual: Power;
  power: Power;
}

/** Returns the complete initialized arrangement for the end-game reveal. */
export function revealPieces(state: GameState): Piece[] {
  return (state.initialPieces ?? state.pieces).map(piece => ({
    ...piece,
    square: { ...piece.initialSquare },
  }));
}

/** Returns pieces positioned and typed for the chosen Game Over board view. */
export function getGameOverBoardPieces(state: GameState, view: GameOverBoardView): GameOverDisplayPiece[] {
  if (view === 'reveal') {
    return revealPieces(state).map(piece => ({
      id: piece.id,
      side: piece.side,
      square: { ...piece.square },
      glyphType: piece.power,
      visual: piece.visual,
      power: piece.power,
    }));
  }
  return state.pieces.map(piece => ({
    id: piece.id,
    side: piece.side,
    square: { ...piece.square },
    glyphType: piece.visual,
    visual: piece.visual,
    power: piece.power,
  }));
}

export function buildGameExport(state: GameState, options: ExportOptions): string {
  const originals = state.initialPieces ?? state.pieces;
  const result = state.status === 'playing' ? 'In Progress' : state.winner ? `${state.winner === options.humanSide ? 'Human' : 'AI'} — ${title(state.winner)}` : 'Draw';
  const lines = [
    '# Schrödinger\'s Chess — Game Debug Export', '',
    '## Game', '',
    `- Human: ${title(options.humanSide)}`, `- AI: ${title(options.aiSide)}`, `- Result: ${result}`, `- End reason: ${state.status === 'playing' ? '—' : state.reason ?? '—'}`, '',
    `- Engine version: ${aiBuildIdentity.version}`, `- Client build commit: ${aiBuildIdentity.commit} (${aiBuildIdentity.workingTree})`,
    `- Client engine identifier: ${aiBuildIdentity.engine}`, `- Expected worker identifier: ${aiBuildIdentity.worker}`, '',
    '## Piece Mapping', '', '`Side | Initial Square | Visual Identity | Movement Power`', '',
    ...[...originals].sort((a, b) => a.side.localeCompare(b.side) || a.initialSquare.row - b.initialSquare.row || a.initialSquare.col - b.initialSquare.col)
      .map(piece => `${title(piece.side)} | ${name(piece.initialSquare)} | ${title(piece.visual)} | ${title(piece.power)}`), '',
    '## Move History', '', '`Ply | Side | Piece | From → To | Event`', '',
    ...(state.history.length ? state.history.map((move, index) => moveLine(move, index + 1, state, originals)) : ['No moves recorded.']), '',
  ];
  if (options.telemetry?.length) {
    lines.push('## AI Search Telemetry', '',
      '`Ply | Decision | Termination | Depth complete/attempted | Main/Q/Mate nodes | TT hits/stores | Roots generated/screened | Worlds sampled/distinct/searched | Elapsed ms | Selected move`', '',
      ...options.telemetry.flatMap(report => {
        const move=report.selectedMove;
        const scores=report.perWorldRootScores.map(score=>Math.round(score)).join(', ');
        const ply=`${report.ply} | ${report.source??'—'} | ${report.termination??'—'} | ${report.completedDepth}/${report.attemptedDepth??'—'} | ${report.nodes}/${report.quiescenceNodes}/${report.mateNodes??'—'} | ${report.ttHits}/${report.ttStores} | ${report.rootCandidates}/${report.screenedCandidates??'—'} | ${report.sampledWorlds}/${report.distinctWorlds??'—'}/${report.deeplySearchedWorlds??'—'} | ${Math.round(report.elapsedMs)} | ${move?`${name(move.from)} → ${name(move.to)}${move.promotion?`=${title(move.promotion)}`:''}`:'—'}`;
        const extra=[];
        if(report.matePlies) extra.push(`mate in ${report.matePlies} plies (${report.proofScope})`);
        if(scores) extra.push(`world scores [${scores}]`);
        if(move) {
          const evidence=report.finalCandidateScores.find(candidate=>moveKey(candidate.move)===moveKey(move))?.evidence;
          if(evidence?.screenedWorlds) extra.push(`worst screened exchange loss ${evidence.worstReplyLoss}`);
          if(report.perWorldRootScores.length>1) extra.push(`score spread ${Math.round(Math.max(...report.perWorldRootScores)-Math.min(...report.perWorldRootScores))}`);
        }
        if(report.stages) extra.push(Object.entries(report.stages).map(([stage,ms])=>`${stage} ${ms.toFixed(1)} ms`).join(', '));
        if(report.transport) extra.push(Object.entries(report.transport).filter(([,ms])=>ms!==undefined)
          .map(([stage,ms])=>`${stage} ${ms!.toFixed(1)} ms`).join(', '));
        const diagnostic=report.diagnostics;
        if(diagnostic) {
          if(diagnostic.requestedBackend&&diagnostic.appliedBackend) {
            extra.push(`requested engine ${diagnostic.requestedBackend}, applied engine ${diagnostic.appliedBackend}`);
          if(diagnostic?.fairyReady) {
            const {game,version,startupMs,preparationMs,recoveredFrom}=diagnostic.fairyReady;
            extra.push(`Fairy READY ${version}, session ${game}, WASM startup ${startupMs.toFixed(1)} ms, preparation outside decision ${preparationMs.toFixed(1)} ms`);
            if(recoveredFrom) extra.push(`Fairy initialization recovered after ${recoveredFrom.kind} (${recoveredFrom.message})`);
          }
          }
          if(diagnostic.fairy) extra.push(`backend ${JSON.stringify(diagnostic.fairy)}`);
          if(diagnostic.refereeRejections?.length) extra.push(`referee rejected ${diagnostic.refereeRejections.map(({move,reason})=>
            `${name(move.from)}→${name(move.to)}${move.promotion?`=${title(move.promotion)}`:''} (${reason})`).join(', ')}`);
          const build=diagnostic.workerBuild;
          extra.push(build?`worker build ${build.commit}/${build.worker} (engine ${build.engine})`:'worker build unobserved');
          extra.push(`budget configured/effective/grace/watchdog ${diagnostic.configuredBudgetMs??'—'}/${diagnostic.effectiveBudgetMs?.toFixed(1)??'—'}/${diagnostic.graceAllowanceMs?.toFixed(1)??'—'}/${diagnostic.watchdogMs??'—'} ms`);
          if(diagnostic.ambiguousPieces!==undefined) extra.push(`ambiguous enemy pieces ${diagnostic.ambiguousPieces}`);
          if(diagnostic.excludedRoots) {
            const {incomplete,legalityCoverage,mateRisk}=diagnostic.excludedRoots;
            extra.push(`eligible roots ${diagnostic.eligibleRoots}; excluded incomplete/coverage/mate ${incomplete}/${legalityCoverage}/${mateRisk}`);
          }
          if(diagnostic.layers?.length) extra.push(`root layers depth:completed/allocated ${diagnostic.layers.map(layer=>`${layer.depth}:${layer.completed}/${layer.allocated}`).join(', ')}`);
          if(diagnostic.usablePartialDepth) extra.push(`comparable partial layer depth ${diagnostic.usablePartialDepth}`);
          if(diagnostic.decisionPath) extra.push(`decision path ${diagnostic.decisionPath}`);
          if(diagnostic.diagnosticsError) extra.push(`optional diagnostics error ${JSON.stringify(diagnostic.diagnosticsError)}`);
          const execution=diagnostic.workerExecution;
          if(execution) {
            extra.push(`worker stage ${execution.stage}, ready ${execution.ready}, recovery ${execution.recovered}, checkpoint ${execution.checkpoint}`);
            if(execution.failure) extra.push(`worker exception ${JSON.stringify(execution.failure)}; runtime ${execution.runtime}`);
          }
        }
        if(report.terminalValidation) {
          const validation=report.terminalValidation;
          extra.push(`terminal validation ${validation.status}, ${validation.roots} roots, ${validation.ms.toFixed(1)} ms`);
        }
        if(report.interruptedStages?.length) extra.push(`interrupted ${report.interruptedStages.join(', ')}`);
        if(report.softOverrunMs) extra.push(`soft overrun ${report.softOverrunMs.toFixed(1)} ms`);
        if(report.graceUsedMs) extra.push(`grace ${report.graceUsedMs.toFixed(1)} ms; completed layer ${report.graceCompletedLayer?'yes':'no'}; changed move ${report.graceChangedMove?'yes':'no'}`);
        if(report.hardFailure) extra.push('worker failure');
        return extra.length?[ply,`  - ${extra.join(' · ')}`]:[ply];
      }), '');
  }
  if (SEARCH_EXPLANATIONS_ENABLED&&state.status==='over'&&options.explanations?.length) {
    lines.push(...formatSearchExplanations(options.explanations));
  }
  const beliefSnapshots = options.telemetry?.flatMap(report => report.diagnostics?.belief ?
    [JSON.stringify({ply: report.ply, ...report.diagnostics.belief})] : []);
  if (beliefSnapshots?.length) {
    lines.push('## AI Belief Snapshots', '',
      'Each JSON record describes the AI view before its move. Probability vectors follow the given power order. Move references index the public move history. Compare successive snapshots for probability changes.',
      '', '```jsonl', ...beliefSnapshots, '```', '');
  }
  lines.push('## Final Position', '', state.status === 'playing' ? 'Current position (game in progress):' : 'Final position:', '',
    ...(state.pieces.length ? state.pieces.map(piece => `${title(piece.side)} | ${name(piece.square)} | ${title(piece.visual)} | ${title(piece.power)} (original ${name(piece.initialSquare)})`) : ['No pieces remain.']), '');
  return lines.join('\n');
}

function moveLine(move: Move, ply: number, state: GameState, originals: Piece[]): string {
  const original = pieceForMove(move, state) ?? originals.find(piece => piece.initialSquare.row === move.from.row && piece.initialSquare.col === move.from.col);
  const events: string[] = [];
  if (move.capturedPieceId) {
    const captured = originals.find(piece => piece.id === move.capturedPieceId);
    events.push(`Captured ${captured ? `${title(captured.side)} ${name(captured.initialSquare)}` : move.capturedPieceId}`);
  }
  if (move.promotion) events.push(`Promotion to ${title(move.promotion)}`);
  if (move.isCastling) events.push(move.to.col === 6 ? 'Castling kingside' : 'Castling queenside');
  if (move.isEnPassant) events.push('En passant');
  return `${ply} | ${title(original?.side ?? state.turn)} | ${original ? name(original.initialSquare) : move.pieceId ?? 'Unknown'} | ${name(move.from)} → ${name(move.to)}${events.length ? ` | ${events.join('; ')}` : ''}`;
}

export function downloadGameExport(state: GameState, options: ExportOptions, now = new Date()): void {
  const stamp = now.toISOString().replace('T', '-').replace(/:/g, '-').slice(0, 19);
  const blob = new Blob([buildGameExport(state, options)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `schrodingers-chess-game-${stamp}.md`;
  anchor.click();
  URL.revokeObjectURL(url);
}
