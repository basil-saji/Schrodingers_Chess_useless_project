import { useEffect, useRef, useState, type ReactNode } from 'react';
import { applyAiIntent, applyMove, createBeliefs, createGame, forfeitGame, inCheck, legalMoves, moveKey, toPublicState, updateBeliefs, workerFallbackReport, type AiSearchReport, type BeliefState, type GameState, type Move, type Piece, type Power, type Side } from '../game/engine';
import { SEARCH_EXPLANATIONS_ENABLED, explainAiMove, type SearchExplanation } from '../ai/searchExplanation';
import { downloadGameExport, getGameOverBoardPieces, type GameOverBoardView } from '../game/export';
import { MultiplayerGame } from './MultiplayerGame';
import { MatchMoveTable, MatchView } from './MatchView';
import { ChessPiece } from './ChessPiece';
import { createSoundPlayer, moveCue } from './gameSound';
import { BeliefInspector } from './BeliefInspector';
import { createBrowserAiWorker, watchdogFor } from '../ai/browserWorker';
import {fairyPreset} from '../ai/fairy/config';
import {toUci} from '../ai/fairy/position';
import type {BackendName} from '../ai/fairy/search';

const files = 'abcdefgh';
const previewPosition: Record<number, [Power, Side]> = {
  6:['king','black'], 9:['pawn','black'], 13:['rook','black'], 14:['pawn','black'],
  19:['knight','black'], 21:['pawn','black'], 26:['bishop','black'], 28:['pawn','black'],
  34:['pawn','white'], 37:['knight','white'], 42:['queen','white'], 44:['pawn','white'],
  48:['pawn','white'], 53:['pawn','white'], 54:['pawn','white'], 56:['rook','white'], 62:['king','white'],
};
const other = (side: Side): Side => side === 'white' ? 'black' : 'white';
const same = (a:{row:number;col:number},b:{row:number;col:number}) => a.row === b.row && a.col === b.col;
const squareName = (s:{row:number;col:number}) => `${files[s.col]}${8-s.row}`;
const backend:BackendName='fairy';

export function App() {
  const [sound] = useState(createSoundPlayer);
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem('schrodinger-sound-muted') === 'true'; }
    catch { return false; }
  });
  const [screen,setScreen] = useState<'landing'|'game'|'over'|'multiplayer'>('landing');
  const [showResult,setShowResult] = useState(false);
  const [game,setGame] = useState<GameState|null>(null);
  const [playerSide,setPlayerSide] = useState<Side>('white');
  const [opening,setOpening] = useState<GameState|null>(null);
  const [beliefs,setBeliefs] = useState<BeliefState|null>(null);
  const [selected,setSelected] = useState<Piece|null>(null);
  const [moves,setMoves] = useState<Move['to'][]>([]);
  const [thinking,setThinking] = useState(false);
  const [promotionMove,setPromotionMove] = useState<Move|null>(null);
  const [telemetry,setTelemetry] = useState<Array<AiSearchReport & { ply:number; explanation?:SearchExplanation }>>([]);
  const [aiWorker] = useState(createBrowserAiWorker);
  const [engineStatus,setEngineStatus] = useState<'warming'|'ready'|'unavailable'>('warming');
  const mountedRef = useRef(true);
  const epochRef = useRef(0);

  useEffect(() => {
    sound.setEnabled(!muted);
  }, [sound, muted]);
  useEffect(() => {
    window.addEventListener('pointerdown', sound.unlock);
    window.addEventListener('keydown', sound.unlock);
    return () => {
      window.removeEventListener('pointerdown', sound.unlock);
      window.removeEventListener('keydown', sound.unlock);
      sound.close();
    };
  }, [sound]);
  const soundControl = (
    <button type="button" className="game-button sound-toggle" aria-label="Game sound" aria-pressed={!muted}
      onClick={() => {
        const next = !muted;
        setMuted(next);
        sound.setEnabled(!next);
        if (!next) { sound.unlock(); sound.play('move'); }
        try { localStorage.setItem('schrodinger-sound-muted', String(next)); } catch { /* Session setting still applies. */ }
      }}>
      Sound <span>{muted ? 'Off' : 'On'}</span>
    </button>
  );

  const exitToMenu = () => { epochRef.current += 1; aiWorker.cancelTurn(); setThinking(false); setScreen('landing'); };
  const forfeit = () => { if (!game || game.status === 'over') return; epochRef.current += 1; aiWorker.cancelTurn(); setThinking(false); finish(forfeitGame(game,other(playerSide))); };
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; epochRef.current += 1; aiWorker.reset(); };
  }, [aiWorker]);
  useEffect(() => {
    if (screen!=='landing') return;
    let visible=true;
    void aiWorker.prepareFairy().then(result=>{
      if(visible) setEngineStatus('kind' in result?'unavailable':'ready');
    });
    return ()=>{visible=false;};
  }, [aiWorker,screen]);
  useEffect(() => {
    if (screen !== 'game' || game?.status !== 'over') return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => setShowResult(true), reducedMotion ? 0 : 650);
    return () => window.clearTimeout(timer);
  }, [screen, game?.status]);

  const finish = (next:GameState, listener = playerSide) => {
    if (!mountedRef.current || next === game) return;
    const move = next.reason === 'Forfeit' ? undefined : next.lastMove;
    if (move) sound.play(moveCue(move, next.turn !== listener));
    const checked = !!move && inCheck(next, next.turn);
    if (checked) sound.play('check', move?.promotion ? .32 : .095);
    if (next.status === 'over') {
      const endDelay = move?.promotion ? .48 : checked ? .29 : move ? .12 : 0;
      sound.play(next.winner ? next.winner === listener ? 'win' : 'loss' : 'draw', endDelay);
    }
    setGame(next);
    setSelected(null);
    setMoves([]);
    setPromotionMove(null);
    if (next.reason === 'Forfeit') setScreen('over');
  };
  const start = () => {
    sound.unlock(); sound.play('start'); epochRef.current += 1; aiWorker.cancelTurn();
    setShowResult(false);
    const next = createGame();
    const side:Side = Math.random() < .5 ? 'white' : 'black';
    const aiSide = other(side);
    const initialBeliefs = createBeliefs(toPublicState(next,aiSide),aiSide);
    setPlayerSide(side); setGame(next); setOpening(next); setBeliefs(initialBeliefs); setTelemetry([]);
    setSelected(null); setMoves([]); setPromotionMove(null); setThinking(false); setScreen('game');
    if (side === 'black') void makeAiMove(next,initialBeliefs,aiSide);
    else void aiWorker.prepareFairy(epochRef.current);
  };
  const makeAiMove = async (current:GameState,currentBeliefs:BeliefState,aiSide:Side,started=performance.now()) => {
    setThinking(true);
    const epoch=epochRef.current;
    const publicState=toPublicState(current,aiSide);
    const preparationMs=performance.now()-started;
    const waitStarted=performance.now();
    setEngineStatus('warming');
    const readiness=await aiWorker.prepareFairy(epoch);
    if(epoch!==epochRef.current) return;
    setEngineStatus('kind' in readiness?'unavailable':'ready');
    // Keep observer-view preparation in the turn budget, but start its clock
    // again after the engine is ready to receive the search.
    started+=performance.now()-waitStarted;
    const analysis:AiSearchReport|null='kind' in readiness
      ? {...workerFallbackReport('ERROR_FALLBACK',0),termination:readiness.message,
        diagnostics:{workerExecution:{stage:'startup',failure:readiness,ready:false,runtime:navigator.userAgent,recovered:false,checkpoint:false}}}
      : await aiWorker.request(publicState,currentBeliefs,started,SEARCH_EXPLANATIONS_ENABLED,undefined,backend,epoch,
        import.meta.env.VITE_FAIRY_CONCEALMENT==='1',undefined,import.meta.env.VITE_FAIRY_TACTICAL_VERIFICATION!=='0');
    if (epoch!==epochRef.current || !analysis) return;
    const applyStarted=performance.now();
    const accepted=applyAiIntent(current,publicState,analysis.finalCandidateScores.map(item=>item.move),currentBeliefs);
    const applyMs=performance.now()-applyStarted;
    if (accepted) {
      const move=accepted.next.lastMove!;
      const ply=accepted.next.history.length;
      const explanation=SEARCH_EXPLANATIONS_ENABLED?explainAiMove(analysis,move,ply,accepted.fallback,accepted.mechanism):undefined;
      const matched=analysis.finalCandidateScores.find(candidate=>moveKey(candidate.move)===moveKey(move));
      const sameProof=matched?.evidence?.forcedMatePlies;
      const source=accepted.fallback&&analysis.source!=='WORKER_FALLBACK'&&analysis.source!=='ERROR_FALLBACK'
        ?'BUDGET_FALLBACK':analysis.source==='PROVEN_MATE'&&!sameProof?'TACTICAL_SHORTCUT':analysis.source;
      const elapsedMs=performance.now()-started;
      const transport=analysis.transport&&{...analysis.transport,apply:applyMs,preparation:preparationMs};
      const alternative=analysis.diagnostics?.fairy?.alternatives?.find(item=>item.move===toUci(move));
      const appliedBackend:NonNullable<AiSearchReport['diagnostics']>['appliedBackend']=accepted.fallback
        ? (accepted.mechanism==='tactical'?'tactical-fallback':'legal-fallback')
        : alternative?'fairy-safety-alternative' as const:analysis.diagnostics?.fairy?.used??'legacy';
      const configuredBudgetMs=analysis.diagnostics?.configuredBudgetMs??fairyPreset().budgetMs;
      const diagnostics={...analysis.diagnostics,requestedBackend:backend,appliedBackend,
        refereeRejections:accepted.rejections,
        configuredBudgetMs,
        watchdogMs:analysis.diagnostics?.watchdogMs??watchdogFor(configuredBudgetMs),
        decisionPath:accepted.fallback ? accepted.mechanism==='tactical' ? 'tactical-fallback' as const : 'legal-fallback' as const
          : alternative?'safety-alternative' as const
          : analysis.diagnostics?.workerExecution?.checkpoint ? 'degraded-search' as const : 'search' as const};
      setTelemetry(items=>[...items,{...analysis,elapsedMs,transport,diagnostics,softOverrunMs:Math.max(0,elapsedMs-configuredBudgetMs),
        selectedMove:move,ply,explanation,source,matePlies:sameProof,
        proofScope:sameProof?analysis.proofScope:undefined,perWorldRootScores:matched?.perWorld??[],finalCandidateScores:matched?[matched]:[],
        termination:accepted.fallback&&source==='BUDGET_FALLBACK'
          ? `no ranked intent passed rules validation${analysis.termination ? ` (${analysis.termination})` : ''}` : analysis.termination}]);
      setBeliefs(updateBeliefs(currentBeliefs, publicState, toPublicState(accepted.next, aiSide)));
      finish(accepted.next, other(aiSide));
    }
    setThinking(false);
  };
  const continueAfterHuman = (next:GameState,previous:GameState) => { if (!beliefs) return; const started=performance.now(); const aiSide=other(playerSide); const revised=updateBeliefs(beliefs,toPublicState(previous,aiSide),toPublicState(next,aiSide)); setBeliefs(revised); finish(next); if (next.status === 'playing') makeAiMove(next,revised,aiSide,started); };
  const choosePromotion = (power:Power) => { if (!game||!promotionMove) return; const next=applyMove(game,{...promotionMove,promotion:power}); if(next)continueAfterHuman(next,game); };
  const clickSquare = (row:number,col:number) => {
    if (!game || !beliefs || game.status === 'over' || thinking || game.turn !== playerSide || promotionMove) return;
    const destination = {row,col};
    const piece = game.pieces.find(item => same(item.square,destination));
    if (selected && moves.some(square => same(square,destination))) {
      const move = {from:selected.square,to:destination};
      setSelected(null);
      setMoves([]);
      if (selected.power === 'pawn' && (row === 0 || row === 7)) {
        setPromotionMove(move);
        return;
      }
      const next = applyMove(game,move);
      if (next) continueAfterHuman(next,game);
      else sound.play('illegal');
    } else if (piece?.side === playerSide) {
      setSelected(piece);
      setMoves(legalMoves(game,piece));
    } else if (selected) {
      sound.play('illegal');
      setSelected(null);
      setMoves([]);
    }
  };

  if (screen === 'landing') return (
    <main className="match-home">
      <div className="home-arena">
        <div className="home-preview chesscom-board" aria-hidden="true">
          {Array.from({length:64}, (_, index) => {
            const unit = previewPosition[index];
            return <div key={index} className={index === 37 || index === 47 ? 'preview-last' : undefined}>
              {unit && <ChessPiece type={unit[0]} side={unit[1]} />}
            </div>;
          })}
        </div>
        <section className="match-home-card" aria-labelledby="game-title">
          <h1 id="game-title">Schrödinger’s <span>Chess</span></h1>
          <p>Every match shuffles how your pieces move. Figure out what your opponent’s pieces can do as they play.</p>
          <div className="home-modes">
            <button type="button" className="match-home-primary game-button game-button-primary" onClick={start}>
              <ChessPiece type="knight" side="white" /><span><strong>SINGLEPLAYER</strong><small>Play against the computer</small></span><b aria-hidden="true">›</b>
            </button>
            <button type="button" className="match-home-secondary game-button" onClick={() => setScreen('multiplayer')}>
              <ChessPiece type="rook" side="white" /><span><strong>MULTIPLAYER</strong><small>Play a friend with a room code</small></span><b aria-hidden="true">›</b>
            </button>
          </div>
          {engineStatus==='unavailable' && <p role="status">Fairy-Stockfish is unavailable. Starting a game will retry.</p>}
          <details className="home-rules">
            <summary>How to play</summary>
            <p>Select one of your pieces to see its movement power and legal moves. Watch your opponent’s moves to work out their powers. The piece with king power is the one you must protect.</p>
          </details>
        </section>
      </div>
    </main>
  );
  if (screen === 'multiplayer') return <MultiplayerGame onExit={exitToMenu} playSound={sound.play} soundControl={soundControl} />;
  if (!game || !opening) return null;
  if (screen === 'over') return (
    <GameOverReveal game={game} playerSide={playerSide} initialView={game.reason === 'Forfeit' ? 'reveal' : 'final'}
      onPlay={start} onExit={exitToMenu} soundControl={soundControl}
      onExport={() => downloadGameExport(game, { humanSide:playerSide, aiSide:other(playerSide), telemetry,
        explanations:telemetry.flatMap(item=>item.explanation?[item.explanation]:[]) })} />
  );
  const snapshot = import.meta.env.DEV ? telemetry.at(-1)?.diagnostics?.belief?.snapshot : undefined;
  const lastDecision=telemetry.at(-1);
  const lastSearch=lastDecision?.diagnostics?.fairy;
  return (
    <>
    <MatchView game={game} opening={opening} side={playerSide} selected={selected} legalTargets={moves}
      thinking={thinking} promotion={promotionMove} onSquare={clickSquare}
      onPromote={choosePromotion} onExit={exitToMenu} onForfeit={forfeit} soundControl={soundControl}
      onIllegalMove={() => sound.play('illegal')}
      developerPanel={<>
        {thinking && engineStatus==='warming' && <p className="match-history" role="status">Preparing Fairy-Stockfish…</p>}
        {lastDecision && <p className="match-history" role="status">
          {lastDecision.diagnostics?.decisionPath==='tactical-fallback'||
            lastDecision.diagnostics?.decisionPath==='legal-fallback'
              ? `Referee · emergency move${lastDecision.termination?` · ${lastDecision.termination}`:''}`:
            lastDecision.hardFailure?'AI worker interrupted · emergency move':
            lastDecision.diagnostics?.decisionPath==='safety-alternative'?'Fairy-Stockfish · royal-safety alternative':
            lastSearch?.used==='fairy'?'Fairy-Stockfish':
            lastSearch?`Legacy fallback · ${lastSearch.reason}`:'AI worker interrupted · recovered decision'}
        </p>}
        {snapshot && <BeliefInspector snapshot={snapshot} history={game.history} evidence={beliefs?.memory?.evidence ?? snapshot.evidence} />}
      </>} />
    {showResult && game.status === 'over' && <MatchResultDialog game={game} playerSide={playerSide}
      onReview={() => { setShowResult(false); setScreen('over'); }} onPlay={start} />}
    </>
  );
}

function MatchResultDialog({game, playerSide, onReview, onPlay}: {
  game: GameState; playerSide: Side; onReview: () => void; onPlay: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.open = true;
    }
  }, []);
  const heading = !game.winner ? 'Game drawn' : game.winner === playerSide ? 'You won' : 'Schrödinger AI won';
  return (
    <dialog ref={ref} className="match-result-dialog" aria-labelledby="match-outcome" aria-describedby="match-end-reason"
      onCancel={event => { event.preventDefault(); onReview(); }}>
      <div className="match-result-piece"><ChessPiece type="king" side={game.winner ?? playerSide} /></div>
      <h2 id="match-outcome">{heading}</h2>
      <p id="match-end-reason">{resultMessage(game)}</p>
      <div className="match-result-actions">
        <button type="button" className="game-button game-button-primary" autoFocus onClick={onReview}>Review game</button>
        <button type="button" className="game-button" onClick={onPlay}>Start new game</button>
      </div>
    </dialog>
  );
}

export function resultTitle(game:GameState):string {
  if(game.reason==='Checkmate') return 'CHECKMATE';
  if(game.reason==='King captured') return 'KING CAPTURED';
  if(game.reason==='Forfeit') return 'FORFEIT';
  if(game.reason?.startsWith('Draw')) return 'DRAW';
  return game.status==='over' ? 'GAME OVER' : 'GAME IN PROGRESS';
}

export function resultMessage(game:GameState):string {
  if(game.winner) {
    const reason=game.reason==='King captured'?'king capture':(game.reason ?? 'victory').toLowerCase();
    return `${game.winner === 'white' ? 'White' : 'Black'} won by ${reason}`;
  }
  return game.reason ?? 'Draw';
}

export function GameOverReveal({
  game,
  playerSide,
  onPlay,
  onExport,
  onExit,
  soundControl,
  initialView = 'reveal',
}: {
  game: GameState;
  playerSide: Side;
  onPlay: () => void;
  onExport: () => void;
  onExit?: () => void;
  soundControl?: ReactNode;
  initialView?: GameOverBoardView;
}) {
  const [view, setView] = useState<GameOverBoardView>(initialView);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (initialView === 'final') heading.current?.focus({preventScroll:true});
  }, [initialView]);
  const aiSide = other(playerSide);
  const outcome = !game.winner ? 'draw' : game.winner === playerSide ? 'won' : 'lost';

  const score = outcome === 'draw' ? '½ – ½' : outcome === 'won' ? '1 – 0' : '0 – 1';
  const playerRow = (human: boolean, side: Side) => (
    <div className="match-player">
      <div className="match-avatar"><ChessPiece type={human ? 'rook' : 'knight'} side={side} /></div>
      <div className="match-player-info"><strong>{human ? 'You' : 'Schrödinger AI'}</strong><div className="match-captures">{side === 'white' ? 'White' : 'Black'}</div></div>
    </div>
  );

  return (
    <main className="match-screen result-screen">
      <header className="match-header">
        <div className="match-brand"><ChessPiece type="knight" side="white" /><strong>Schrödinger’s Chess</strong></div>
        <div className="match-header-controls">{soundControl}
          {onExit && <button type="button" className="match-menu game-button" onClick={onExit}>Main menu</button>}
        </div>
      </header>
      <div className="match-layout">
        <section className="match-board-column" aria-label="Post-game board">
          {playerRow(false, aiSide)}
          <GameOverBoard game={game} playerSide={playerSide} view={view} />
          {playerRow(true, playerSide)}
        </section>
        <aside className="match-panel result-panel" aria-label="Match result">
          <div className="match-panel-toolbar view-toggle" role="tablist" aria-label="Board view selection">
            <button type="button" role="tab" aria-selected={view === 'reveal'} className={view === 'reveal' ? 'game-button active' : 'game-button'}
              onClick={() => setView('reveal')}>Original reveal</button>
            <button type="button" role="tab" aria-selected={view === 'final'} className={view === 'final' ? 'game-button active' : 'game-button'}
              onClick={() => setView('final')}>Final position</button>
          </div>
          <div className={`match-status result-status result-${outcome}`}>
            <span className={`match-status-dot${outcome === 'won' ? ' is-ready' : ''}`} aria-hidden="true" />
            <div><h1 ref={heading} tabIndex={-1}>{resultTitle(game)}</h1><p>{resultMessage(game)}</p></div>
            <strong className="result-score" aria-label={`You versus computer, ${score}`}>{score}</strong>
          </div>
          <div className="match-history-header">
            <strong>Move history</strong>
            <span>{view === 'reveal' ? 'Movement powers shown' : 'Original appearances shown'}</span>
          </div>
          <div className="match-history">
            {game.history.length
              ? <MatchMoveTable moves={game.history} initialPieces={game.initialPieces ?? game.pieces} currentPly={game.history.length} />
              : <div className="match-empty"><span>No moves recorded.</span></div>}
          </div>
          <footer className="match-panel-footer gameover-actions">
            <button type="button" className="game-button" onClick={onExport}>Export game</button>
            <button type="button" className="game-button game-button-primary" onClick={onPlay}>Start new game</button>
          </footer>
        </aside>
      </div>
    </main>
  );
}

export function GameOverBoard({
  game,
  playerSide,
  view,
}: {
  game: GameState;
  playerSide: Side;
  view: GameOverBoardView;
}) {
  const pieces = getGameOverBoardPieces(game, view);

  return (
    <div className="board-wrap reveal-board-wrap">
      <div className="chess-board reveal-board chesscom-board">
        {Array.from({ length: 64 }, (_, index) => {
          const displayRow = Math.floor(index / 8);
          const displayCol = index % 8;
          const row = playerSide === 'white' ? displayRow : 7 - displayRow;
          const col = playerSide === 'white' ? displayCol : 7 - displayCol;
          const destination = { row, col };
          const piece = pieces.find(item => same(item.square, destination));
          const isDark = (displayRow + displayCol) % 2 === 1;
          const isLast = view === 'final' && !!game.lastMove && (same(game.lastMove.from, destination) || same(game.lastMove.to, destination));

          return (
            <div
              key={index}
              className={`square reveal-square ${isDark ? 'dark' : 'light'} ${isLast ? 'last-move' : ''}`}
              aria-label={
                piece
                  ? view === 'reveal'
                    ? `${piece.side} ${piece.power} (originally ${piece.visual}) on ${squareName(destination)}`
                    : `${piece.side} ${piece.visual} on ${squareName(destination)}`
                  : squareName(destination)
              }
            >
              {piece && <ChessPiece type={piece.glyphType} side={piece.side} />}
              <span className="coord file">{displayRow === 7 && files[col]}</span>
              <span className="coord rank">{displayCol === 0 && 8 - row}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const GameOverReveal3 = GameOverReveal;
export const RevealBoard3 = GameOverBoard;

export default App;
