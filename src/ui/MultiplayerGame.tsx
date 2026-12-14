import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChessPiece } from './ChessPiece';
import { supabase } from '../lib/supabase';
import { createMultiplayerGame, joinMultiplayerGame, loadSeat, MultiplayerError, mutateMultiplayerGame, saveSeat, syncMultiplayerGame, type MultiplayerSession } from '../multiplayer/api';
import type { Move, Power, PublicPiece, Side, Square } from '../game/engine';
import { createRoomSync } from '../multiplayer/roomSync';
import { moveCue, type PlayCue } from './gameSound';

const files = 'abcdefgh';
const promotionPowers: Power[] = ['queen', 'rook', 'bishop', 'knight'];
const same = (a: Square, b: Square) => a.row === b.row && a.col === b.col;

type Props = { onExit: () => void; playSound?: PlayCue; soundControl?: ReactNode };

export function MultiplayerGame({ onExit, playSound, soundControl }: Props) {
  const [restoredSeat] = useState(loadSeat);
  const [session, setSession] = useState<MultiplayerSession | null>(null);
  const [view, setView] = useState<'lobby' | 'join' | 'waiting' | 'game'>('lobby');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<PublicPiece | null>(null);
  const [promotionMove, setPromotionMove] = useState<Move | null>(null);
  const leaving = useRef(false);
  const submitting = useRef(false);
  const refreshRoom = useRef<() => void>(() => {});
  const [connection, setConnection] = useState('Connecting');
  const [opponent, setOpponent] = useState(false);
  const pendingMove = useRef<{ version: number; key: string; id: string } | undefined>(undefined);
  const previousSession = useRef<MultiplayerSession | null>(null);

  const updateSession = (next: MultiplayerSession) => {
    if (leaving.current) return;
    const previous = previousSession.current?.gameId === next.gameId ? previousSession.current : null;
    if (previous && next.stateVersion <= previous.stateVersion) return;
    previousSession.current = next;
    if (!previous && next.status === 'waiting') playSound?.('notify');
    if (next.status === 'active' && (!previous || previous.status === 'waiting')) playSound?.('start');
    const moved = previous && next.state.lastMove &&
      (previous.state.moveNumber !== next.state.moveNumber || previous.state.turn !== next.state.turn);
    const move = moved ? next.state.lastMove : undefined;
    if (move && previous) {
      const oneMove = next.stateVersion === previous.stateVersion + 1;
      const captured = oneMove && previous.state.pieces.length > next.state.pieces.length;
      const castled = oneMove && Math.abs(move.from.col - move.to.col) === 2 && move.from.row === move.to.row &&
        next.state.pieces.some(piece => !same(piece.square, move.to) && previous.state.pieces.some(old => old.id === piece.id && !same(old.square, piece.square)));
      const cue = moveCue(move, next.state.turn !== next.side);
      const inferredCue = captured ? 'capture' : castled ? 'castle' : cue;
      playSound?.(cue === 'move' || cue === 'opponent' ? inferredCue : cue);
      if (next.inCheck) playSound?.('check', move.promotion ? .32 : .095);
    }
    if (previous && next.status === 'finished' && previous.status !== 'finished') {
      const delay = move?.promotion ? .48 : move && next.inCheck ? .29 : move ? .12 : 0;
      playSound?.(next.winner ? next.winner === next.side ? 'win' : 'loss' : 'draw', delay);
    }
    setSession(next);
    saveSeat(next);
    setSelected(null);
    setPromotionMove(null);
    setView(next.status === 'waiting' ? 'waiting' : 'game');
  };
  const restore = async (seat = restoredSeat) => {
    if (!seat || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await syncMultiplayerGame(seat);
      if (next) updateSession(next);
    } catch (cause) {
      if (cause instanceof MultiplayerError && cause.status === 401) saveSeat();
      if (!leaving.current) setError(cause instanceof Error ? cause.message : 'Could not restore the room.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    void restore();
  }, []);

  const running = session?.status === 'waiting' || session?.status === 'active';
  const gameId = session?.gameId;
  const topic = session?.topic;
  const side = session?.side;
  useEffect(() => {
    const client = supabase;
    if (!running || !gameId || !topic || !side || !client) return;
    let closed = false;
    const sync = createRoomSync({
      version: () => previousSession.current?.stateVersion ?? -1,
      refresh: async () => {
        const current = previousSession.current;
        if (current?.gameId !== gameId || leaving.current || closed) return true;
        try {
          const next = await syncMultiplayerGame(current, current.stateVersion);
          if (closed) return true;
          if (next) updateSession(next);
          return true;
        } catch (cause) {
          if (!closed && !leaving.current) {
            if (cause instanceof MultiplayerError && cause.status === 401) {
              sync.stop();
              void client.removeChannel(channel);
              saveSeat();
              previousSession.current = null;
              setSession(null);
              setView('lobby');
            }
            setError(cause instanceof Error ? cause.message : 'Could not refresh the room.');
          }
          return false;
        }
      },
    });
    refreshRoom.current = sync.recover;
    const channel = client.channel('fair:' + topic)
      .on('broadcast', { event: 'version' }, ({ payload }) => sync.notify(payload?.version))
      .on('presence', { event: 'sync' }, () => {
        const seats = Object.values(channel.presenceState<{ side?: Side }>()).flat();
        setOpponent(seats.some(seat => seat.side === (side === 'white' ? 'black' : 'white')));
      })
      .subscribe(status => {
        if (closed) return;
        if (status === 'SUBSCRIBED') {
          setConnection('Live');
          sync.connected();
          void channel.track({ side });
        } else {
          setConnection('Reconnecting');
          setOpponent(false);
          sync.disconnected();
        }
      });
    sync.disconnected();
    const visibility = () => {
      if (document.visibilityState === 'hidden') sync.pause();
      else sync.resume();
    };
    const offline = () => {
      setConnection('Offline');
      sync.pause();
    };
    window.addEventListener('online', visibility);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visibility);
    if (document.visibilityState === 'hidden') sync.pause();
    return () => {
      closed = true;
      refreshRoom.current = () => {};
      sync.stop();
      window.removeEventListener('online', visibility);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibility);
      void client.removeChannel(channel);
    };
  }, [running, gameId, topic, side]);

  useEffect(() => {
    leaving.current = false;
    return () => { leaving.current = true; };
  }, []);

  const open = async (join: boolean) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await (join ? joinMultiplayerGame(joinCode) : createMultiplayerGame());
      // Retain the credential even if the user closed the screen during the request.
      saveSeat(next);
      updateSession(next);
    } catch (cause) {
      if (!leaving.current) setError(cause instanceof Error ? cause.message : 'Could not open the room.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const submit = async (move?: Move) => {
    const current = previousSession.current;
    if (!current || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const key = JSON.stringify(move ?? 'resign');
    const pending = pendingMove.current;
    const id = pending?.version === current.stateVersion && pending.key === key ? pending.id : crypto.randomUUID();
    pendingMove.current = { version: current.stateVersion, key, id };
    try {
      let next;
      try {
        next = await mutateMultiplayerGame(current, id, move);
      } catch (cause) {
        if (!(cause instanceof MultiplayerError) || (cause.status !== 0 && cause.status !== 503)) throw cause;
        next = await mutateMultiplayerGame(current, id, move);
      }
      if (previousSession.current?.gameId === current.gameId) updateSession(next);
      pendingMove.current = undefined;
    } catch (cause) {
      if (!leaving.current) {
        setError(cause instanceof Error ? cause.message : 'Request rejected.');
        refreshRoom.current();
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const done = () => {
    previousSession.current = null;
    pendingMove.current = undefined;
    saveSeat();
    setSession(null);
    setView('lobby');
    setError('');
  };
  const returnToMenu = () => {
    leaving.current = true;
    if (session && !running) saveSeat();
    onExit();
  };
  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); }
    catch { setError('Could not copy the room code. Select it to copy manually.'); }
  };
  if (!session || view === 'waiting') {
    const joining = view === 'join';
    const waiting = view === 'waiting' && session;
    return (
      <main className="online-shell">
        <section className="online-card">
          <div className="online-room-controls"><button type="button" className="online-back game-button"
            onClick={waiting ? returnToMenu : joining ? () => { setView('lobby'); setError(''); } : onExit}>Back</button>
            {soundControl}</div>
          <div className="online-emblem"><ChessPiece type={joining ? 'knight' : 'rook'} side="white" /></div>
          <h1>{waiting ? 'Waiting for opponent' : joining ? 'Join a game' : 'Play a friend'}</h1>
          {waiting ? (
            <>
              <p>Share this room code with your opponent.</p>
              <output className="room-code" aria-label="Room code">{waiting.joinCode}</output>
              <button type="button" className="game-button" onClick={() => waiting.joinCode && void copyCode(waiting.joinCode)}>Copy code</button>
              <div className="online-wait" role="status"><span className="live-dot" /> {connection}</div>
              <button type="button" className="game-button" onClick={() => refreshRoom.current()}>Refresh room</button>
              <button type="button" className="game-button" disabled={busy} onClick={() => void submit()}>Close room</button>
            </>
          ) : joining ? (
            <form className="online-choices" onSubmit={event => { event.preventDefault(); void open(true); }}>
              <label htmlFor="join-code">Room code</label>
              <input id="join-code" value={joinCode} onChange={event => setJoinCode(event.target.value.toUpperCase())} maxLength={5} placeholder="K7P4X" autoFocus />
              <button className="game-button game-button-primary" disabled={busy || joinCode.length !== 5}>{busy ? 'Joining…' : 'Join game'}</button>
            </form>
          ) : (
            <>
              <p>Create a room or enter the code from a friend.</p>
              {restoredSeat && error && <button type="button" className="game-button" disabled={busy} onClick={() => void restore()}>Retry reconnect</button>}
              <div className="online-choices">
                <button type="button" className="game-button game-button-primary" onClick={() => void open(false)} disabled={busy}>{busy ? 'Creating…' : 'Create room'}</button>
                <button type="button" className="game-button" onClick={() => { setView('join'); setError(''); }}>Enter room code</button>
              </div>
            </>
          )}
          {error && <p className="online-error" role="alert">{error}</p>}
        </section>
      </main>
    );
  }
  return <MultiplayerBoard session={session} selected={selected} setSelected={setSelected} promotionMove={promotionMove} setPromotionMove={setPromotionMove} submit={submit} busy={busy} error={error} onExit={returnToMenu} onResign={() => void submit()} onRematch={done} onRefresh={() => refreshRoom.current()} presence={connection === "Live" ? opponent ? "Connected" : "Disconnected" : connection} soundControl={soundControl} playSound={playSound}/>;
}

function MultiplayerBoard({ session, selected, setSelected, promotionMove, setPromotionMove, submit, busy, error, onExit, onResign, onRematch, onRefresh, presence, soundControl, playSound }: { session: MultiplayerSession; selected: PublicPiece | null; setSelected: (piece: PublicPiece | null) => void; promotionMove: Move | null; setPromotionMove: (move: Move | null) => void; submit: (move: Move) => Promise<void>; busy: boolean; error: string; onExit: () => void; onResign: () => void; onRematch: () => void; onRefresh: () => void; presence: string; soundControl?: ReactNode; playSound?: PlayCue }) {
  const pieces = session.state.pieces;
  const ordered = useMemo(() => Array.from({ length: 64 }, (_, index) => { const screenRow = Math.floor(index / 8); const screenCol = index % 8; return session.side === 'white' ? { row: screenRow, col: screenCol } : { row: 7 - screenRow, col: 7 - screenCol }; }), [session.side]);
  const legal = selected ? session.legalMoves[selected.id] ?? [] : [];
  const click = (square: Square) => {
    if (busy || session.state.turn !== session.side || session.status !== 'active' || promotionMove) return;
    const piece = pieces.find(candidate => same(candidate.square, square));
    if (selected && legal.some(target => same(target, square))) {
      const move = { from: selected.square, to: square };
      if (selected.power === 'pawn' && (square.row === 0 || square.row === 7)) setPromotionMove(move);
      else void submit(move);
      return;
    }
    if (piece?.side === session.side) setSelected(piece);
    else if (selected) {
      playSound?.('illegal');
      setSelected(null);
    }
  };
  const checkSquare = session.inCheck ? session.checkSquare : undefined;
  const humanTurn = session.state.turn === session.side;
  const status = session.status === 'finished'
    ? `${session.winner ? session.winner === session.side ? "You win" : "Opponent wins" : "Draw"} · ${session.reason ?? "Game complete"}`
    : session.status === 'abandoned' || session.status === 'expired' ? session.reason ?? 'Room closed'
    : humanTurn ? checkSquare ? 'You’re in check' : 'Your turn' : 'Opponent’s turn';
  return (
    <main className="match-screen online-match">
      <header className="match-header">
        <div className="match-brand"><ChessPiece type="knight" side="white" /><strong>Schrödinger’s Chess</strong></div>
        <div className="match-header-controls">{soundControl}<button type="button" className="match-menu game-button" onClick={onExit}>Main menu</button></div>
      </header>
      <div className="match-layout">
        <section className="match-board-column" aria-label="Multiplayer board">
          <div className="match-player"><div className="match-avatar"><ChessPiece type="knight" side={session.side === 'white' ? 'black' : 'white'} /></div><strong>Opponent</strong>{session.status === "active" && <span>{presence}</span>}</div>
          <div className="chess-board multiplayer-board chesscom-board">
            {ordered.map((square, index) => {
              const piece = pieces.find(candidate => same(candidate.square, square));
              const isMove = legal.some(target => same(target, square));
              const isLast = session.state.lastMove && (same(session.state.lastMove.from, square) || same(session.state.lastMove.to, square));
              const isCheck = checkSquare && piece?.side === session.side && piece.power === 'king' && same(checkSquare, square);
              const label = `${files[square.col]}${8 - square.row}`;
              return (
                <button type="button" key={label} className={`square ${(square.row + square.col) % 2 ? 'dark' : 'light'} ${selected && selected.id === piece?.id ? 'selected' : ''} ${isLast ? 'last-move' : ''} ${isCheck ? 'in-check' : ''}`}
                  onClick={() => click(square)} aria-label={piece ? `${label} ${piece.side} ${piece.visual}` : label}>
                  {piece && <ChessPiece type={piece.visual} side={piece.side} />}
                  {isMove && <span className={piece ? 'capture-ring' : 'move-dot'} />}
                  {index >= 56 && <span className="coord file">{files[square.col]}</span>}
                  {index % 8 === 0 && <span className="coord rank">{8 - square.row}</span>}
                </button>
              );
            })}
          </div>
          <div className="match-player"><div className="match-avatar"><ChessPiece type="rook" side={session.side} /></div><strong>You · {session.side}</strong></div>
        </section>
        <aside className="match-panel online-match-panel" aria-label="Online match">
          <header className="online-panel-heading"><ChessPiece type="rook" side="white" /><h1>Online match</h1></header>
          <div className="match-status" role="status"><span className={`match-status-dot ${humanTurn ? 'is-ready' : ''}`} /><div><strong>{status}</strong>
            {selected?.power && <p>{selected.visual} moves as {selected.power}</p>}</div></div>
          <div><div className="online-room"><span>Room code</span><strong>{session.joinCode}</strong></div>
            {error && !promotionMove && <p className="online-error" role="alert">{error}</p>}
          </div>
          <footer className="match-panel-footer">
            {session.status === 'active' ? <>
              <button type="button" className="game-button" onClick={onRefresh}>Refresh room</button>
              <button type="button" className="game-button" disabled={busy}
                onClick={() => { if (window.confirm('Resign this match?')) onResign(); }}>Resign</button>
            </> : <button type="button" className="game-button" onClick={onRematch}>Play again</button>}
          </footer>
        </aside>
      </div>
      {promotionMove && (
        <div className="promotion-modal match-promotion" role="dialog" aria-modal="true" aria-label="Choose promotion power">
          <div className="promotion-card"><h2>Promote pawn power</h2><button type="button" className="game-button" disabled={busy} onClick={() => setPromotionMove(null)}>Cancel</button>
            <div className="match-promotion-choices">
              {promotionPowers.map(power => <button type="button" className="game-button" key={power} disabled={busy} onClick={() => void submit({...promotionMove, promotion:power})}><ChessPiece type={power} side={session.side} /><span>{power}</span></button>)}
            </div>
            {error && <p className="online-error" role="alert">{error}</p>}
          </div>
        </div>
      )}
    </main>
  );
}
