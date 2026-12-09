import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChessPiece } from './ChessPiece';
import { supabase } from '../lib/supabase';
import { createMultiplayerGame, disconnectMultiplayerGame, joinMultiplayerGame, submitMultiplayerMove, syncMultiplayerGame, type MultiplayerSession } from '../multiplayer/api';
import type { Move, Power, PublicPiece, Side, Square } from '../game/engine';
import { moveCue, type PlayCue } from './gameSound';

const files = 'abcdefgh';
const promotionPowers: Power[] = ['queen', 'rook', 'bishop', 'knight'];
const same = (a: Square, b: Square) => a.row === b.row && a.col === b.col;

type Props = { onExit: () => void; playSound?: PlayCue; soundControl?: ReactNode };

export function MultiplayerGame({ onExit, playSound, soundControl }: Props) {
  const [session, setSession] = useState<MultiplayerSession | null>(null);
  const [view, setView] = useState<'lobby' | 'join' | 'waiting' | 'game'>('lobby');
  const [joinCode, setJoinCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<PublicPiece | null>(null);
  const [promotionMove, setPromotionMove] = useState<Move | null>(null);
  const leaving = useRef(false);
  const previousSession = useRef<MultiplayerSession | null>(null);

  const updateSession = (next: MultiplayerSession) => {
    if (leaving.current) return;
    const previous = previousSession.current?.gameId === next.gameId ? previousSession.current : null;
    if (previous && next.stateVersion < previous.stateVersion) return;
    previousSession.current = next;
    if (!previous && next.status === 'waiting') playSound?.('notify');
    if (next.status === 'active' && (!previous || previous.status === 'waiting')) playSound?.('start');
    const move = previous && next.stateVersion > previous.stateVersion ? next.state.lastMove : undefined;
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
    localStorage.setItem('schrodinger-multiplayer-session', JSON.stringify(next));
    setView(next.status === 'waiting' ? 'waiting' : 'game');
  };
  const sync = async (current: MultiplayerSession) => {
    if (leaving.current) return;
    try {
      const next = await syncMultiplayerGame(current);
      if (!leaving.current) updateSession({ ...current, ...next });
    } catch {
      if (!leaving.current) setError('Connection lost. Try reconnecting.');
    }
  };

  useEffect(() => {
    const stored = localStorage.getItem('schrodinger-multiplayer-session');
    if (!stored) return;
    try {
      const current = JSON.parse(stored) as MultiplayerSession;
      previousSession.current = current;
      setBusy(true);
      sync(current).finally(() => setBusy(false));
    } catch { localStorage.removeItem('schrodinger-multiplayer-session'); }
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!session || !client) return;
    let syncing = false;
    const refresh = async () => {
      if (syncing) return;
      syncing = true;
      try { await sync(session); } finally { syncing = false; }
    };
    const channel = client.channel(`game:${session.gameId}`)
      .on('broadcast', { event: 'state' }, () => void refresh())
      .on('broadcast', { event: 'opponent_joined' }, () => void refresh())
      .on('broadcast', { event: 'presence' }, () => void refresh())
      .subscribe();
    // Realtime broadcasts can be delayed or missed during a reconnect. Poll
    // while waiting and while active so both clients converge on the server's
    // authoritative state even when a broadcast is dropped.
    const statePoll = session.status === 'waiting' || session.status === 'active'
      ? window.setInterval(() => void refresh(), 1500)
      : undefined;
    const onUnload = () => { void disconnectMultiplayerGame(session); };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      if (statePoll !== undefined) window.clearInterval(statePoll);
      void client.removeChannel(channel);
    };
  }, [session?.gameId, session?.status]);

  const create = async () => { setBusy(true); setError(''); try { updateSession(await createMultiplayerGame()); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not create game.'); } finally { setBusy(false); } };
  const join = async () => { setBusy(true); setError(''); try { updateSession(await joinMultiplayerGame(joinCode)); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not join game.'); } finally { setBusy(false); } };
  const submit = async (move: Move) => {
    if (!session) return;
    setBusy(true); setError('');
    try { updateSession(await submitMultiplayerMove(session, move)); setSelected(null); setPromotionMove(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Move rejected.'); await sync(session); }
    finally { setBusy(false); }
  };
  const returnToMenu = () => {
    leaving.current = true;
    localStorage.removeItem('schrodinger-multiplayer-session');
    if (session) void disconnectMultiplayerGame(session);
    setSession(null);
    setView('lobby');
    onExit();
  };

  if (!session || view === 'waiting') {
    const joining = view === 'join';
    const waiting = view === 'waiting' && session;
    return (
      <main className="online-shell">
        <section className="online-card">
          <div className="online-room-controls"><button type="button" className="online-back game-button"
            onClick={waiting ? returnToMenu : joining ? () => { setView('lobby'); setError(''); } : onExit}>← Back</button>
            {soundControl}</div>
          <div className="online-emblem"><ChessPiece type={joining ? 'knight' : 'rook'} side="white" /></div>
          <h1>{waiting ? 'Waiting for opponent' : joining ? 'Join a game' : 'Play a friend'}</h1>
          {waiting ? (
            <>
              <p>Share this room code with your opponent.</p>
              <output className="room-code" aria-label="Room code">{waiting.joinCode}</output>
              <div className="online-wait" role="status"><span className="live-dot" /> Room open</div>
            </>
          ) : joining ? (
            <form className="online-choices" onSubmit={event => { event.preventDefault(); void join(); }}>
              <label htmlFor="join-code">Room code</label>
              <input id="join-code" value={joinCode} onChange={event => setJoinCode(event.target.value.toUpperCase())} maxLength={5} placeholder="K7P4X" autoFocus />
              <button className="game-button game-button-primary" disabled={busy || joinCode.length !== 5}>{busy ? 'Joining…' : 'Join game'}</button>
            </form>
          ) : (
            <>
              <p>Create a room or enter the code from a friend.</p>
              <div className="online-choices">
                <button type="button" className="game-button game-button-primary" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create room'}</button>
                <button type="button" className="game-button" onClick={() => { setView('join'); setError(''); }}>Enter room code</button>
              </div>
            </>
          )}
          {error && <p className="online-error" role="alert">{error}</p>}
        </section>
      </main>
    );
  }
  return <MultiplayerBoard session={session} selected={selected} setSelected={setSelected} promotionMove={promotionMove} setPromotionMove={setPromotionMove} submit={submit} busy={busy} error={error} onExit={returnToMenu} soundControl={soundControl} playSound={playSound}/>;
}

function MultiplayerBoard({ session, selected, setSelected, promotionMove, setPromotionMove, submit, busy, error, onExit, soundControl, playSound }: { session: MultiplayerSession; selected: PublicPiece | null; setSelected: (piece: PublicPiece | null) => void; promotionMove: Move | null; setPromotionMove: (move: Move | null) => void; submit: (move: Move) => Promise<void>; busy: boolean; error: string; onExit: () => void; soundControl?: ReactNode; playSound?: PlayCue }) {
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
    ? session.reason ?? 'Game complete'
    : session.status === 'abandoned' ? 'Game abandoned'
    : humanTurn ? checkSquare ? 'You’re in check' : 'Your turn' : 'Opponent’s turn';
  return (
    <main className="match-screen online-match">
      <header className="match-header">
        <div className="match-brand"><ChessPiece type="knight" side="white" /><strong>Schrödinger’s Chess</strong></div>
        <div className="match-header-controls">{soundControl}<button type="button" className="match-menu game-button" onClick={onExit}>← Main menu</button></div>
      </header>
      <div className="match-layout">
        <section className="match-board-column" aria-label="Multiplayer board">
          <div className="match-player"><div className="match-avatar"><ChessPiece type="knight" side={session.side === 'white' ? 'black' : 'white'} /></div><strong>Opponent</strong></div>
          <div className="chess-board multiplayer-board chesscom-board">
            {ordered.map((square, index) => {
              const piece = pieces.find(candidate => same(candidate.square, square));
              const isMove = legal.some(target => same(target, square));
              const isLast = session.state.lastMove && (same(session.state.lastMove.from, square) || same(session.state.lastMove.to, square));
              const isCheck = checkSquare && piece?.side === session.side && piece.power === 'king' && same(checkSquare, square);
              const label = `${files[square.col]}${8 - square.row}`;
              return (
                <button type="button" key={label} className={`square ${(square.row + square.col) % 2 ? 'dark' : 'light'} ${selected && selected.id === piece?.id ? 'selected' : ''} ${isLast ? 'last-move' : ''} ${isCheck ? 'in-check' : ''}`}
                  onClick={() => click(square)} aria-label={label}>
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
          <footer className="match-panel-footer"><button type="button" className="game-button" onClick={onExit}>Leave room</button></footer>
        </aside>
      </div>
      {promotionMove && (
        <div className="promotion-modal match-promotion" role="dialog" aria-modal="true" aria-label="Choose promotion power">
          <div className="promotion-card"><h2>Promote pawn power</h2>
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
