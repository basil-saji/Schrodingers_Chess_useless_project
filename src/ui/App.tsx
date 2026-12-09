import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AI_SEARCH_GRACE_MS, AI_SEARCH_TIME_BUDGET_MS, AI_WORKER_TRANSPORT_MS, applyAiIntent, applyMove, createBeliefs, createGame, forfeitGame, inCheck, legalMoves, moveKey, toPublicState, updateBeliefs, workerFallbackReport, type AiSearchReport, type BeliefState, type GameState, type Move, type Piece, type Power, type Side } from '../game/engine';
import { SEARCH_EXPLANATIONS_ENABLED, explainAiMove, type SearchExplanation } from '../ai/searchExplanation';
import { downloadGameExport, getGameOverBoardPieces, type GameOverBoardView } from '../game/export';
import { MultiplayerGame } from './MultiplayerGame';
import { MatchMoveTable, MatchView } from './MatchView';
import { ChessPiece } from './ChessPiece';
import { createSoundPlayer, moveCue } from './gameSound';
import { BeliefInspector } from './BeliefInspector';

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

export function App() {
  const [sound] = useState(createSoundPlayer);
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem('schrodinger-sound-muted') === 'true'; }
    catch { return false; }
  });
  const [screen,setScreen] = useState<'landing'|'game'|'over'|'multiplayer'>('landing');
  const [game,setGame] = useState<GameState|null>(null);
  const [playerSide,setPlayerSide] = useState<Side>('white');
  const [opening,setOpening] = useState<GameState|null>(null);
  const [beliefs,setBeliefs] = useState<BeliefState|null>(null);
  const [selected,setSelected] = useState<Piece|null>(null);
  const [moves,setMoves] = useState<Move['to'][]>([]);
  const [thinking,setThinking] = useState(false);
  const [promotionMove,setPromotionMove] = useState<Move|null>(null);
  const [telemetry,setTelemetry] = useState<Array<AiSearchReport & { ply:number; explanation?:SearchExplanation }>>([]);
  const workerRef = useRef<Worker|null>(null);
  const cancelAiRef = useRef<(() => void) | null>(null);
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

  const terminateWorker = () => {
    cancelAiRef.current?.();
    workerRef.current?.terminate();
    workerRef.current = null;
  };
  const exitToMenu = () => { epochRef.current += 1; terminateWorker(); setThinking(false); setScreen('landing'); };
  const forfeit = () => { if (!game || game.status === 'over') return; epochRef.current += 1; terminateWorker(); setThinking(false); finish(forfeitGame(game,other(playerSide))); };
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; epochRef.current += 1; terminateWorker(); };
  }, []);
  useEffect(() => {
    if (screen !== 'game') { epochRef.current += 1; terminateWorker(); }
  }, [screen]);
  useEffect(() => {
    if (screen !== 'game' || game?.status !== 'over') return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => setScreen('over'), reducedMotion ? 0 : 230);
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
  const start = () => { sound.unlock(); sound.play('start'); epochRef.current += 1; terminateWorker(); const next = createGame(); const side:Side = Math.random() < .5 ? 'white' : 'black'; const aiSide = other(side); const initialBeliefs = createBeliefs(toPublicState(next,aiSide),aiSide); setPlayerSide(side); setGame(next); setOpening(next); setBeliefs(initialBeliefs); setTelemetry([]); setSelected(null); setMoves([]); setPromotionMove(null); setThinking(false); setScreen('game'); if (side === 'black') makeAiMove(next,initialBeliefs,aiSide); };
  const requestAiMove = (publicState:ReturnType<typeof toPublicState>, currentBeliefs:BeliefState, started:number) => new Promise<AiSearchReport>(resolve => {
    const bootStart=workerRef.current?undefined:performance.timeOrigin+performance.now();
    const softDeadline=started+AI_SEARCH_TIME_BUDGET_MS;
    const hardDeadline=softDeadline+AI_SEARCH_GRACE_MS+AI_WORKER_TRANSPORT_MS;
    let postMessage=0, sentAt=0, settled=false;
    try {
      workerRef.current ??= new Worker(new URL('../ai/ai.worker.ts', import.meta.url), { type:'module' });
    } catch {
      resolve({...workerFallbackReport('ERROR_FALLBACK',performance.now()-started),termination:'worker construction failed'});
      return;
    }
    const worker = workerRef.current;
    const settle = (report:AiSearchReport) => {
      if(settled) return;
      settled=true;
      window.clearTimeout(timer);
      worker.removeEventListener('message',onMessage);
      worker.removeEventListener('error',onError);
      cancelAiRef.current = null;
      if (report.source==='WORKER_FALLBACK'||report.source==='ERROR_FALLBACK') {
        worker.terminate();
        workerRef.current = null;
      }
      const clocks=report.workerClocks, arrived=performance.timeOrigin+performance.now();
      const startup=bootStart!==undefined&&clocks?.ready!==undefined?Math.max(0,clocks.ready-bootStart):undefined;
      resolve({...report,transport:{startup,postMessage,requestTransit:clocks?Math.max(0,clocks.received-sentAt):undefined,
        resultTransit:clocks?Math.max(0,arrived-clocks.finished):undefined,apply:0,preparation:0}});
    };
    const onMessage = (event:MessageEvent<AiSearchReport>) => {
      if(performance.now()>=hardDeadline) onWatchdog();
      else settle(event.data);
    };
    const errorReport=(termination:string)=>({...workerFallbackReport('ERROR_FALLBACK',performance.now()-started),termination});
    const onError = () => settle(errorReport('worker error event'));
    const onWatchdog=()=>settle(workerFallbackReport('WORKER_FALLBACK',performance.now()-started));
    const timer = window.setTimeout(onWatchdog,Math.max(0,hardDeadline-performance.now()));
    cancelAiRef.current = onError;
    worker.addEventListener('message',onMessage);
    worker.addEventListener('error',onError);
    try {
      const sendStarted=performance.now();
      sentAt=performance.timeOrigin+sendStarted;
      worker.postMessage({publicState,beliefs:currentBeliefs,diagnostics:SEARCH_EXPLANATIONS_ENABLED,
        softDeadline:performance.timeOrigin+softDeadline});
      postMessage=performance.now()-sendStarted;
    }
    catch { settle(errorReport('worker request serialization failed')); }
  });

  const makeAiMove = async (current:GameState,currentBeliefs:BeliefState,aiSide:Side,started=performance.now()) => {
    setThinking(true);
    const epoch=epochRef.current;
    const publicState=toPublicState(current,aiSide);
    const preparationMs=performance.now()-started;
    const analysis=await requestAiMove(publicState,currentBeliefs,started);
    if (epoch!==epochRef.current) return;
    const applyStarted=performance.now();
    const accepted=applyAiIntent(current,publicState,analysis.finalCandidateScores.map(item=>item.move));
    const applyMs=performance.now()-applyStarted;
    if (accepted) {
      const move=accepted.next.lastMove!;
      const ply=accepted.next.history.length;
      const explanation=SEARCH_EXPLANATIONS_ENABLED?explainAiMove(analysis,move,ply,accepted.fallback):undefined;
      const matched=analysis.finalCandidateScores.find(candidate=>moveKey(candidate.move)===moveKey(move));
      const sameProof=matched?.evidence?.forcedMatePlies;
      const source=accepted.fallback&&analysis.source!=='WORKER_FALLBACK'&&analysis.source!=='ERROR_FALLBACK'
        ?'BUDGET_FALLBACK':analysis.source==='PROVEN_MATE'&&!sameProof?'TACTICAL_SHORTCUT':analysis.source;
      const elapsedMs=performance.now()-started;
      const transport=analysis.transport&&{...analysis.transport,apply:applyMs,preparation:preparationMs};
      const diagnostics={...analysis.diagnostics,configuredBudgetMs:AI_SEARCH_TIME_BUDGET_MS,
        watchdogMs:AI_SEARCH_TIME_BUDGET_MS+AI_SEARCH_GRACE_MS+AI_WORKER_TRANSPORT_MS};
      setTelemetry(items=>[...items,{...analysis,elapsedMs,transport,diagnostics,softOverrunMs:Math.max(0,elapsedMs-AI_SEARCH_TIME_BUDGET_MS),
        selectedMove:move,ply,explanation,source,matePlies:sameProof,
        proofScope:sameProof?analysis.proofScope:undefined,perWorldRootScores:matched?.perWorld??[],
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
    <GameOverReveal game={game} playerSide={playerSide} onPlay={start} onExit={exitToMenu} soundControl={soundControl}
      onExport={() => downloadGameExport(game, { humanSide:playerSide, aiSide:other(playerSide), telemetry,
        explanations:telemetry.flatMap(item=>item.explanation?[item.explanation]:[]) })} />
  );
  const snapshot = import.meta.env.DEV ? telemetry.at(-1)?.diagnostics?.belief?.snapshot : undefined;
  return (
    <MatchView game={game} opening={opening} side={playerSide} selected={selected} legalTargets={moves}
      thinking={thinking} promotion={promotionMove} onSquare={clickSquare}
      onPromote={choosePromotion} onExit={exitToMenu} onForfeit={forfeit} soundControl={soundControl}
      onIllegalMove={() => sound.play('illegal')}
      developerPanel={snapshot && <BeliefInspector snapshot={snapshot} history={game.history} evidence={beliefs?.memory?.evidence ?? snapshot.evidence} />} />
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
}: {
  game: GameState;
  playerSide: Side;
  onPlay: () => void;
  onExport: () => void;
  onExit?: () => void;
  soundControl?: ReactNode;
}) {
  const [view, setView] = useState<GameOverBoardView>('reveal');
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
          {onExit && <button type="button" className="match-menu game-button" onClick={onExit}>← Main menu</button>}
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
            <button type="button" role="tab" aria-selected={view === 'reveal'} className={view === 'reveal' ? 'active' : undefined}
              onClick={() => setView('reveal')}><span aria-hidden="true">◇</span>ORIGINAL REVEAL</button>
            <button type="button" role="tab" aria-selected={view === 'final'} className={view === 'final' ? 'active' : undefined}
              onClick={() => setView('final')}><span aria-hidden="true">▦</span>FINAL POSITION</button>
          </div>
          <div className={`match-status result-status result-${outcome}`}>
            <span className={`match-status-dot${outcome === 'won' ? ' is-ready' : ''}`} aria-hidden="true" />
            <div><h1>{resultTitle(game)}</h1><p>{resultMessage(game)}</p></div>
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
            <button type="button" className="game-button" onClick={onExport}><span aria-hidden="true">↓</span> EXPORT GAME</button>
            <button type="button" className="game-button game-button-primary" onClick={onPlay}>START NEW GAME <span>→</span></button>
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
