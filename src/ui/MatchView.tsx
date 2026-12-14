import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { applyMove, inCheck, royal, type GameState, type Move, type Piece, type PublicPiece, type Power, type Side, type Square } from '../game/engine';
import { ChessPiece } from './ChessPiece';
import { ReplayIcon } from './ReplayIcon';
import './match.css';

const files = 'abcdefgh';
const choices = ['queen', 'rook', 'bishop', 'knight'] as const;
const name = ({ row, col }: Square) => `${files[col]}${8 - row}`;
const equal = (a: Square, b: Square) => a.row === b.row && a.col === b.col;
const opposite = (side: Side) => side === 'white' ? 'black' : 'white';
const title = (value: string) => value[0].toUpperCase() + value.slice(1);
const clock = (seconds: number) => [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');

type MatchProps = {
  game: GameState;
  opening: GameState;
  side: Side;
  selected: Piece | null;
  legalTargets: Square[];
  thinking: boolean;
  promotion: Move | null;
  onSquare: (row: number, col: number) => void;
  onPromote: (power: Power) => void;
  onExit: () => void;
  onForfeit: () => void;
  soundControl?: ReactNode;
  onIllegalMove?: () => void;
  developerPanel?: ReactNode;
};

function useTurnClocks(turn: Side, running: boolean) {
  const completed = useRef({ white: 0, black: 0 });
  const [seconds, setSeconds] = useState({ white: 0, black: 0 });
  useEffect(() => {
    const started = performance.now();
    const update = () => {
      const times = { ...completed.current };
      if (running) times[turn] += performance.now() - started;
      const white = Math.floor(times.white / 1000), black = Math.floor(times.black / 1000);
      setSeconds(previous => previous.white === white && previous.black === black ? previous : { white, black });
    };
    update();
    if (!running) return;
    const interval = window.setInterval(update, 200);
    return () => {
      window.clearInterval(interval);
      completed.current[turn] += performance.now() - started;
    };
  }, [turn, running]);
  return seconds;
}

export function MatchPlayer({ side, human, active, seconds, captured, label, connection }: {
  side: Side; human: boolean; active: boolean; seconds?: number; captured: Appearance[]; label?: string; connection?: string;
}) {
  return (
    <div className={`match-player ${active ? 'is-active' : ''}`}>
      <div className="match-avatar"><ChessPiece type={human ? 'rook' : 'knight'} side={side} /></div>
      <div className="match-player-info">
        <strong>{label ?? (human ? 'You' : 'Schrödinger AI')}</strong>
        <div className="match-captures" aria-label={captured.length ? `Captured ${captured.map(piece => piece.visual).join(', ')}` : undefined}>
          {captured.length ? captured.map(piece => <ChessPiece key={piece.id} type={piece.visual} side={piece.side} />) : <span>{title(side)}</span>}
        </div>
      </div>
      {seconds === undefined ? connection && <span className="match-clock" role="status">{connection}</span> : <time className="match-clock" aria-label={`${human ? 'Your' : 'Computer'} time used ${clock(seconds)}`}>
        {active && <span aria-hidden="true" />}{clock(seconds)}
      </time>}
    </div>
  );
}

type Appearance = Pick<Piece, 'id' | 'side' | 'visual'>;

function moveLabel(move: Move, initialPieces: Appearance[]) {
  if (move.isCastling) return move.to.col === 6 ? 'O-O' : 'O-O-O';
  const piece = initialPieces.find(unit => unit.id === move.pieceId);
  return (
    <>
      {piece && <ChessPiece type={piece.visual} side={piece.side} />}
      <span>{name(move.from)}{move.capturedPieceId ? ' × ' : ' – '}{name(move.to)}{move.promotion ? `=${move.promotion === 'knight' ? 'N' : move.promotion[0].toUpperCase()}` : ''}</span>
    </>
  );
}

export function MatchMoveTable({ moves, initialPieces, currentPly, onSelect, firstPly = 0 }: {
  moves: Move[];
  initialPieces: Appearance[];
  currentPly?: number;
  firstPly?: number;
  onSelect?: (ply: number) => void;
}) {
  const firstRow = Math.floor(firstPly / 2);
  return (
    <table>
      <thead><tr><th scope="col">#</th><th scope="col">White</th><th scope="col">Black</th></tr></thead>
      <tbody>
        {Array.from({ length: Math.ceil((firstPly + moves.length) / 2) - firstRow }, (_, offset) => (
          <tr key={offset}>
            <th scope="row">{firstRow + offset + 1}</th>
            {[0, 1].map(color => {
              const index = (firstRow + offset) * 2 + color;
              const move = moves[index - firstPly];
              const current = currentPly === index + 1 ? 'step' : undefined;
              return (
                <td key={index}>{move && (onSelect
                  ? <button type="button" aria-current={current} onClick={() => onSelect(index + 1)}>{moveLabel(move, initialPieces)}</button>
                  : <span className="match-move-label" aria-current={current}>{moveLabel(move, initialPieces)}</span>
                )}</td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MatchHeader({ onExit, soundControl }: { onExit: () => void; soundControl?: ReactNode }) {
  return (
      <header className="match-header">
        <button type="button" className="match-brand" onClick={onExit} aria-label="Return to main menu">
          <ChessPiece type="knight" side="white" /><strong>Schrödinger’s Chess</strong>
        </button>
        <div className="match-header-controls">{soundControl}<button type="button" className="match-menu game-button" onClick={onExit}>Main menu</button></div>
      </header>
  );
}

export function MatchBoard({ pieces, lastMove, side, bottomSide, selected, legalTargets, checkSquare, live, canMove,
  captured, captureSquare, ply, onSquare, onIllegalMove, className }: {
  pieces: PublicPiece[]; lastMove?: Move; side: Side; bottomSide: Side; selected: PublicPiece | null;
  legalTargets: Square[]; checkSquare?: Square; live: boolean; canMove: boolean;
  captured?: Appearance; captureSquare?: Square; ply: number; className?: string;
  onSquare: (row: number, col: number) => void; onIllegalMove?: () => void;
}) {
  const press = useRef<{ pointer: number; piece: PublicPiece; x: number; y: number; moved: boolean } | null>(null);
  const skipClick = useRef(false);
  const [drag, setDrag] = useState<{ piece: PublicPiece; x: number; y: number } | null>(null);
  const orient = (index: number) => bottomSide === 'white' ? index : 7 - index;
  const squares = new Map(pieces.map(piece => [name(piece.square), piece]));
  const positionStyle = (square: Square) => ({
    '--piece-row': orient(square.row),
    '--piece-col': orient(square.col),
  }) as CSSProperties;
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || start.pointer !== event.pointerId) return;
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
      start.moved = true;
      if (selected?.id !== start.piece.id) onSquare(start.piece.square.row, start.piece.square.col);
    }
    const board = event.currentTarget.getBoundingClientRect();
    setDrag({ piece: start.piece, x: event.clientX - board.left, y: event.clientY - board.top });
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>, drop: boolean) => {
    const start = press.current;
    if (!start || start.pointer !== event.pointerId) return;
    press.current = null;
    if (!start.moved) return;
    setDrag(null);
    skipClick.current = true;
    if (!drop || !live) return;
    const board = event.currentTarget.getBoundingClientRect();
    const row = orient(Math.floor((event.clientY - board.top) * 8 / board.height));
    const col = orient(Math.floor((event.clientX - board.left) * 8 / board.width));
    if (legalTargets.some(target => equal(target, {row,col}))) onSquare(row, col);
    else if (!equal(start.piece.square, {row,col})) onIllegalMove?.();
  };
  return (
          <div className={['chess-board match-board chesscom-board', className].filter(Boolean).join(' ')} onPointerMove={moveDrag}
            onPointerUp={event => endDrag(event, true)} onPointerCancel={event => endDrag(event, false)}>
            {Array.from({ length: 64 }, (_, index) => {
              const displayRow = Math.floor(index / 8), displayCol = index % 8;
              const square = { row: orient(displayRow), col: orient(displayCol) };
              const label = name(square), piece = squares.get(label);
              const target = live && legalTargets.some(item => equal(item, square));
              const last = lastMove && (equal(lastMove.from, square) || equal(lastMove.to, square));
              const checked = checkSquare && equal(checkSquare, square);
              const active = live && selected?.id === piece?.id && !!selected;
              const description = piece
                ? `${label}, ${piece.side} ${piece.visual}${piece.side === side && piece.power ? `, moves as ${piece.power}` : ''}`
                : label;
              const capture = target && (piece || (selected?.power === 'pawn' && square.col !== selected.square.col));
              const canDrag = live && canMove && piece?.side === side;
              return (
                <button type="button" key={label} aria-label={description} title={piece?.side === side && piece.power ? `Moves as ${piece.power}` : undefined}
                  aria-pressed={active || undefined}
                  data-grabbable={canDrag || undefined}
                  className={`match-square ${(displayRow + displayCol) % 2 ? 'is-dark' : 'is-light'}${last ? ' is-last' : ''}${active ? ' is-selected' : ''}${checked ? ' is-checked' : ''}`}
                  onPointerDown={event => {
                    skipClick.current = false;
                    // A swipe on a piece should scroll the page on a phone.
                    if (event.pointerType === 'touch' || !canDrag || !piece || !event.isPrimary || event.button !== 0) return;
                    press.current = { pointer:event.pointerId, piece, x:event.clientX, y:event.clientY, moved:false };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onClick={event => {
                    if (live && (!skipClick.current || event.detail === 0)) onSquare(square.row, square.col);
                    skipClick.current = false;
                  }}>
                  {displayCol === 0 && <span className="board-rank">{8 - square.row}</span>}
                  {displayRow === 7 && <span className="board-file">{files[square.col]}</span>}
                  {target && <span className={capture ? 'match-target is-capture' : 'match-target'} />}
                </button>
              );
            })}
            <div className="match-piece-layer" aria-hidden="true">
              {captured && captureSquare && <div key={`capture-${ply}`} className="match-piece captured-piece" style={positionStyle(captureSquare)}><ChessPiece type={captured.visual} side={captured.side} /></div>}
              {pieces.map(piece => (
                <div key={piece.id} className="match-piece" style={positionStyle(piece.square)} hidden={drag?.piece.id === piece.id}>
                  <ChessPiece type={piece.visual} side={piece.side} />
                </div>
              ))}
              {drag && <div className="match-drag-piece" style={{left:drag.x,top:drag.y}}><ChessPiece type={drag.piece.visual} side={drag.piece.side} /></div>}
            </div>
          </div>
  );
}

export function MatchView({ game, opening, side, selected, legalTargets, thinking, promotion, onSquare, onPromote, onExit, onForfeit, soundControl, onIllegalMove, developerPanel }: MatchProps) {
  const [reviewPly, setReviewPly] = useState<number | null>(null);
  const [panel, setPanel] = useState<'moves' | 'powers'>('moves');
  const [flipped, setFlipped] = useState(false);
  const [playingReplay, setPlayingReplay] = useState(false);
  const historyRef = useRef<HTMLDivElement>(null);
  const total = game.history.length;
  const times = useTurnClocks(game.turn, game.status === 'playing');
  const live = game.status === 'over' || reviewPly === null || reviewPly === total;
  const shownPly = live ? total : reviewPly;
  const shown = useMemo(() => {
    if (live) return game;
    let position = opening;
    for (const move of game.history.slice(0, shownPly)) position = applyMove(position, move) ?? position;
    return position;
  }, [game, live, opening, shownPly]);

  useEffect(() => {
    const history = historyRef.current;
    if (!history) return;
    if (live) history.scrollTop = history.scrollHeight;
    else {
      const step = history.querySelector('[aria-current="step"]');
      if (!step || history.scrollHeight <= history.clientHeight) return;
      const bounds = history.getBoundingClientRect(), row = step.getBoundingClientRect();
      const heading = history.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      if (row.top < bounds.top + heading) history.scrollTop += row.top - bounds.top - heading;
      else if (row.bottom > bounds.bottom) history.scrollTop += row.bottom - bounds.bottom;
    }
  }, [shownPly, live, panel]);

  useEffect(() => {
    if (!playingReplay || game.status === 'over') return;
    const timer = window.setTimeout(() => {
      if (shownPly + 1 >= total) {
        setPlayingReplay(false);
        setReviewPly(null);
      } else {
        setReviewPly(shownPly + 1);
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [playingReplay, shownPly, total, game.status]);

  const bottomSide = flipped ? opposite(side) : side;
  const checkedSide = shown.status === 'over' ? shown.turn : side;
  const ownCheck = inCheck(shown, checkedSide) ? royal(shown, checkedSide)?.square : undefined;
  const missing = opening.pieces.filter(piece => !shown.pieces.some(unit => unit.id === piece.id));
  const captured = live ? missing.find(piece => piece.id === game.lastMove?.capturedPieceId) : undefined;
  const captureSquare = captured && game.lastMove
    ? { row: game.lastMove.isEnPassant ? game.lastMove.from.row : game.lastMove.to.row, col: game.lastMove.to.col }
    : undefined;
  const goTo = (ply: number) => {
    setPlayingReplay(false);
    setReviewPly(ply >= total ? null : Math.max(0, ply));
  };
  const toggleReplay = () => {
    if (!playingReplay && live) setReviewPly(0);
    setPlayingReplay(!playingReplay);
  };
  const playerRow = (player: Side) => (
    <MatchPlayer side={player} human={player === side} active={live && game.status === 'playing' && game.turn === player}
      seconds={times[player]} captured={missing.filter(piece => piece.side !== player)} />
  );
  const reviewKey = (key: string) => {
    if (key === 'ArrowLeft') goTo(shownPly - 1);
    if (key === 'ArrowRight') goTo(shownPly + 1);
  };
  return (
    <main className="match-screen">
      <MatchHeader onExit={onExit} soundControl={soundControl} />
      <div className="match-layout">
        <section className="match-board-column" aria-label="Singleplayer board">
          {playerRow(opposite(bottomSide))}
          <MatchBoard pieces={shown.pieces} lastMove={shown.lastMove} bottomSide={bottomSide} side={side} selected={selected}
            legalTargets={legalTargets} checkSquare={ownCheck} live={live} canMove={game.status === 'playing' && game.turn === side && !thinking && !promotion}
            captured={captured} captureSquare={captureSquare} ply={total} onSquare={onSquare} onIllegalMove={onIllegalMove} />
          {playerRow(bottomSide)}
        </section>

        <aside className="match-panel" aria-label="Match details">
          <div className="match-panel-toolbar" role="group" aria-label="Match controls">
            <button type="button" className="game-button" aria-pressed={panel === 'moves'} onClick={() => setPanel('moves')}>Moves</button>
            <button type="button" className="game-button" aria-pressed={panel === 'powers'} onClick={() => setPanel('powers')}>My powers</button>
            <button type="button" className="game-button" aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>Flip board</button>
          </div>
          <div className="match-status" aria-live="polite">
            <span className={`match-status-dot${live && game.turn === side ? ' is-ready' : ''}`} aria-hidden="true" />
            <div>
              <strong>{game.status === 'over' ? 'Match complete' : !live ? (shownPly ? `Reviewing move ${Math.ceil(shownPly / 2)}` : 'Starting position') : game.turn === side ? (ownCheck ? 'You’re in check' : 'Your turn') : thinking ? 'Computer is thinking' : 'Computer’s turn'}</strong>
              <p>{game.status === 'over' ? game.reason : live && selected ? `${title(selected.visual)} on ${name(selected.square)} moves as ${selected.power}.` : live ? 'Opponent powers stay hidden.' : 'Return to live to make your next move.'}</p>
            </div>
          </div>
          <div className="match-history-header">
            <strong>{panel === 'moves' ? (shownPly ? `Move ${Math.ceil(shownPly / 2)}` : 'Starting position') : 'Your pieces'}</strong>
            {panel === 'moves' && <span>{total} {total === 1 ? 'half-move' : 'half-moves'}</span>}
          </div>
          {panel === 'moves' ? <div className="match-history" ref={historyRef} onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              reviewKey(event.key);
            }
          }}>
            {total ? (
              <MatchMoveTable moves={game.history} initialPieces={opening.pieces} currentPly={shownPly} onSelect={goTo} />
            ) : <div className="match-empty">
              <ChessPiece type="knight" side="white" />
              <strong>The board is ready</strong>
              <span>Your moves will appear here as you play.</span>
            </div>}
          </div> : <ul className="match-powers">
            {shown.pieces.filter(piece => piece.side === side).map(piece => (
              <li key={piece.id}>
                <ChessPiece type={piece.visual} side={piece.side} />
                <strong>{name(piece.square)}</strong>
                <span>{title(piece.visual)} moves as {piece.power}</span>
              </li>
            ))}
          </ul>}
          {developerPanel}
          <footer className="match-panel-footer">
            <div className="match-navigation" role="group" aria-label="Review moves">
              <button type="button" className="game-button" aria-label="Starting position" title="Starting position" disabled={game.status === 'over' || shownPly === 0} onClick={() => goTo(0)}><ReplayIcon name="first" /></button>
              <button type="button" className="game-button" aria-label="Previous move" title="Previous move" disabled={game.status === 'over' || shownPly === 0} onClick={() => goTo(shownPly - 1)}><ReplayIcon name="previous" /></button>
              <button type="button" className="game-button game-button-primary" aria-label={playingReplay ? 'Pause replay' : 'Play replay'} title={playingReplay ? 'Pause replay' : 'Play replay'} disabled={game.status === 'over' || !total} onClick={toggleReplay}><ReplayIcon name={playingReplay ? 'pause' : 'play'} /></button>
              <button type="button" className="game-button" aria-label="Next move" title="Next move" disabled={live} onClick={() => goTo(shownPly + 1)}><ReplayIcon name="next" /></button>
              <button type="button" className="game-button" aria-label="Latest position" title="Latest position" disabled={live} onClick={() => goTo(total)}><ReplayIcon name="last" /></button>
            </div>
            <div className="match-panel-actions">
              <button type="button" className="game-button match-live" disabled={live} onClick={() => goTo(total)}><span aria-hidden="true" />Live</button>
              <button type="button" className="game-button match-forfeit" aria-label="Forfeit" disabled={game.status === 'over'} onClick={onForfeit}>Forfeit</button>
            </div>
          </footer>
        </aside>
      </div>
      {promotion && (
        <div className="promotion-modal match-promotion" role="dialog" aria-modal="true" aria-label="Choose promotion power">
          <div className="promotion-card">
            <h2>Promote pawn power</h2>
            <div className="match-promotion-choices">
              {choices.map((power, index) => (
                <button type="button" className="game-button" key={power} autoFocus={index === 0} onClick={() => onPromote(power)}><ChessPiece type={power} side={side} />{title(power)}</button>
              ))}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export function MatchOutcome({ heading, reason, side, onReview, onPlay, onMenu, playLabel = 'Play again' }: {
  heading: string; reason: string; side: Side; onReview: () => void; onPlay: () => void; onMenu?: () => void; playLabel?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.open = true;
    }
  }, []);
  return (
    <dialog ref={ref} className="match-result-dialog" aria-labelledby="match-outcome" aria-describedby="match-end-reason"
      onCancel={event => { event.preventDefault(); onReview(); }}>
      <div className="match-result-piece"><ChessPiece type="king" side={side} /></div>
      <h2 id="match-outcome">{heading}</h2>
      <p id="match-end-reason">{reason}</p>
      <div className="match-result-actions">
        <button type="button" className="game-button game-button-primary" autoFocus onClick={onReview}>Review game</button>
        <button type="button" className="game-button" onClick={onPlay}>{playLabel}</button>
        {onMenu && <button type="button" className="game-button" onClick={onMenu}>Main menu</button>}
      </div>
    </dialog>
  );
}
