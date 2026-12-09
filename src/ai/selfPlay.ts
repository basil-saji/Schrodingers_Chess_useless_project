import {
  AI_SEARCH_GRACE_MS, AI_SEARCH_TIME_BUDGET_MS, applyAiIntent, chooseAiMoveReport, createBeliefs,
  createGame, moveKey, toPublicState, updateBeliefs, workerFallbackReport,
  type AiSearchReport, type BeliefPosterior, type RandomSource, type Side,
} from '../game/engine';
import {buildGameExport, type ExportTelemetry} from '../game/export';
import {explainAiMove, SEARCH_EXPLANATIONS_ENABLED, type SearchExplanation} from './searchExplanation';

export {buildGameExport};
export const searchConfiguration =
  `Production defaults, ${AI_SEARCH_TIME_BUDGET_MS} ms search budget, up to ${AI_SEARCH_GRACE_MS} ms grace, diagnostics ${SEARCH_EXPLANATIONS_ENABLED ? 'on' : 'off'}, direct Node execution`;

type GameOptions = {
  openingRandom: RandomSource;
  searchRandom: Record<Side, RandomSource>;
  maxPlies: number;
  beforePly: (ply: number) => Promise<boolean>;
};

function failureMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ');
}

export async function playSelfPlayGame({openingRandom, searchRandom, maxPlies, beforePly}: GameOptions) {
  let state = createGame(openingRandom);
  const makeSeat = (side: Side) => ({
    beliefs: createBeliefs(toPublicState(state, side), side),
    posterior: {particles: []} as BeliefPosterior,
  });
  const seats = {white: makeSeat('white'), black: makeSeat('black')};
  const telemetry: ExportTelemetry[] = [];
  const explanations: SearchExplanation[] = [];
  let endReason: string | undefined;

  while (state.status === 'playing') {
    const ply = state.history.length + 1;
    if (ply > maxPlies) {
      endReason = `Safety ply limit reached (${maxPlies})`;
      break;
    }
    if (!await beforePly(ply)) {
      endReason = 'Batch interrupted';
      break;
    }

    const side = state.turn;
    const seat = seats[side];
    const view = toPublicState(state, side);
    const searchStarted = performance.now();
    let report: AiSearchReport;
    try {
      // Only the referee below sees the authoritative state. The time budget and
      // grace are the production defaults, with no browser transport deduction.
      report = await chooseAiMoveReport(view, seat.beliefs, {
        diagnostics: SEARCH_EXPLANATIONS_ENABLED, posterior: seat.posterior, random: searchRandom[side],
      });
    } catch (error) {
      endReason = `Engine failure at ply ${ply} (AI ${side}): ${failureMessage(error)}`;
      report = {...workerFallbackReport('ERROR_FALLBACK', performance.now() - searchStarted), termination: endReason};
    }
    const computationMs = performance.now() - searchStarted;
    const diagnostics = {
      ...report.diagnostics,
      configuredBudgetMs: AI_SEARCH_TIME_BUDGET_MS,
      effectiveBudgetMs: AI_SEARCH_TIME_BUDGET_MS,
      graceAllowanceMs: AI_SEARCH_GRACE_MS,
    };
    const entry = {...report, ply, side, computationMs, diagnostics};
    if (report.hardFailure) {
      endReason ??= `Engine failure at ply ${ply} (AI ${side}): ${report.termination ?? 'search failed'}`;
      telemetry.push({...entry, selectedMove: null});
      break;
    }

    let accepted: ReturnType<typeof applyAiIntent>;
    try {
      accepted = applyAiIntent(state, view, report.finalCandidateScores.map(candidate => candidate.move));
    } catch (error) {
      endReason = `Move execution failure at ply ${ply} (AI ${side}): ${failureMessage(error)}`;
      telemetry.push({...entry, selectedMove: null});
      break;
    }
    if (!accepted) {
      endReason = `Illegal-move error at ply ${ply} (AI ${side}): no ranked intent or production fallback passed rules validation`;
      telemetry.push({...entry, selectedMove: null});
      break;
    }

    const move = accepted.next.lastMove!;
    explanations.push(explainAiMove(report, move, ply, accepted.fallback));
    const matched = report.finalCandidateScores.find(candidate => moveKey(candidate.move) === moveKey(move));
    const matePlies = matched?.evidence?.forcedMatePlies;
    const source = accepted.fallback ? 'BUDGET_FALLBACK'
      : report.source === 'PROVEN_MATE' && !matePlies ? 'TACTICAL_SHORTCUT' : report.source;
    telemetry.push({
      ...entry, source, selectedMove: move, matePlies, proofScope: matePlies ? report.proofScope : undefined,
      searchSource: source !== report.source ? report.source : undefined,
      termination: accepted.fallback ? 'no ranked intent passed rules validation' : report.termination,
      perWorldRootScores: matched?.perWorld ?? [],
      // The export and explanation only need evidence for the accepted move.
      finalCandidateScores: matched ? [matched] : [],
    });

    const previous = state;
    state = accepted.next;
    if (state.status === 'over') break;
    const observer = state.turn;
    try {
      seats[observer].beliefs = updateBeliefs(
        seats[observer].beliefs, toPublicState(previous, observer), toPublicState(state, observer),
      );
    } catch (error) {
      endReason = `Engine failure updating AI ${observer} beliefs after ply ${ply}: ${failureMessage(error)}`;
      break;
    }
  }
  return {state, endReason, telemetry, explanations};
}
