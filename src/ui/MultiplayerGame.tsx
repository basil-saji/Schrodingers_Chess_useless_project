import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChessPiece } from './ChessPiece';
import { supabase } from '../lib/supabase';
import { clearSeat, createMultiplayerGame, joinMultiplayerGame, loadSeat, MultiplayerError, mutateMultiplayerGame, saveSeat, syncMultiplayerGame, type MultiplayerSession } from '../multiplayer/api';
import type { Move, Power, PublicPiece, Side, Square } from '../game/engine';
import { createRoomSync } from '../multiplayer/roomSync';
import type { RoomAction } from '../multiplayer/protocol';
import { positionPly, reviewPieces } from '../multiplayer/review';
import { traceMatch } from '../multiplayer/trace';
import { MatchBoard, MatchHeader, MatchMoveTable, MatchOutcome, MatchPlayer } from './MatchView';
import { moveCue, type PlayCue } from './gameSound';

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
  const announce = useRef<(version: number) => void>(() => {});
  const submittedVersion = useRef<number | undefined>(undefined);
  const refreshRoom = useRef<() => void>(() => {});
  const [connection, setConnection] = useState('Connecting');
  const [opponent, setOpponent] = useState('Disconnected');
  const pendingMove = useRef<{ version: number; key: string; id: string } | undefined>(undefined);
  const previousSession = useRef<MultiplayerSession | null>(null);

  const updateSession = (next: MultiplayerSession, restoring = false) => {
    if (leaving.current) return;
    const previous = previousSession.current?.gameId === next.gameId ? previousSession.current : null;
    if (previous && next.stateVersion <= previous.stateVersion) return;
    const ply = positionPly(next.state);
    const oldPly = previous ? positionPly(previous.state) : 0;
    const incoming = next.moves ?? [];
    const combined = [...(previous?.moves ?? []).slice(0, Math.max(0,
      (previous?.moves?.length ?? 0) - Math.max(0, oldPly - (ply - incoming.length)))), ...incoming];
    const moved = previous && ply > oldPly;
    const move = moved ? next.state.lastMove : undefined;
    next = { ...next, moves: combined };
    previousSession.current = next;
    if (!previous && next.status === 'waiting' && !restoring) playSound?.('notify');
    if (next.status === 'active' && (previous?.status === 'waiting' || (!previous && !restoring))) playSound?.('start');
    const heard = moved ? incoming.slice(Math.max(0, incoming.length - (ply - oldPly))) : [];
    if (move && !heard.length) heard.push(move);
    heard.forEach((item, index) => {
      const movePly = ply - heard.length + index + 1;
      playSound?.(moveCue(item, (movePly % 2 ? 'white' : 'black') === next.side), index * .17 || undefined);
    });
    const audioOffset = Math.max(0, heard.length - 1) * .17;
    if (move && next.inCheck) playSound?.('check', audioOffset + (move.promotion ? .32 : .095));
    if (previous && next.status === 'active' && next.drawOffer && next.drawOffer !== next.side && !previous.drawOffer) playSound?.('notify');
    if (previous && next.status === 'finished' && previous.status !== 'finished') {
      const delay = move?.promotion ? .48 : move && next.inCheck ? .29 : move ? .12 : 0;
      playSound?.(next.winner ? next.winner === next.side ? 'win' : 'loss' : 'draw', audioOffset + delay);
    }
    if (previous && (previous.status === 'active' || previous.status === 'waiting') &&
        (next.status === 'abandoned' || next.status === 'expired')) playSound?.('notify');
    setSession(next);
    if (!previous) saveSeat(next);
    if (!previous || moved || next.status !== 'active') {
      setSelected(null);
      setPromotionMove(null);
    }
    setView(next.status === 'waiting' ? 'waiting' : 'game');
  };
  useLayoutEffect(() => {
    if (!session) return;
    traceMatch('render', { version: session.stateVersion, ply: positionPly(session.state) });
  }, [session]);
  const restore = async (seat = restoredSeat) => {
    if (!seat || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await syncMultiplayerGame(seat);
      if (next) updateSession(next, true);
    } catch (cause) {
      if (cause instanceof MultiplayerError && cause.status === 401) clearSeat(seat);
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
    let peerWasPresent = false;
    let peerTimer: ReturnType<typeof setTimeout> | undefined;
    const sync = createRoomSync({
      version: () => previousSession.current?.stateVersion ?? -1,
      refresh: async () => {
        const current = previousSession.current;
        if (current?.gameId !== gameId || leaving.current || closed) return true;
        try {
          traceMatch('fetch-start', { version: current.stateVersion });
          const next = await syncMultiplayerGame(current, current.stateVersion);
          traceMatch('fetch-response', { version: next?.stateVersion ?? current.stateVersion, ...next?.timing });
          if (closed) return true;
          if (next) updateSession(next);
          return true;
        } catch (cause) {
          if (!closed && !leaving.current) {
            if (cause instanceof MultiplayerError && cause.status === 401) {
              sync.stop();
              void client.removeChannel(channel);
              clearSeat(current);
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
      .on('broadcast', { event: 'version' }, ({ payload }) => {
        traceMatch('notice', { version: payload?.version });
        if (payload?.version !== submittedVersion.current) sync.notify(payload?.version);
      })
      .on('presence', { event: 'sync' }, () => {
        const seats = Object.values(channel.presenceState<{ side?: Side }>()).flat();
        const present = seats.some(seat => seat.side === (side === 'white' ? 'black' : 'white'));
        if (present) {
          clearTimeout(peerTimer);
          setOpponent('Connected');
        } else if (peerWasPresent) {
          playSound?.('notify');
          setOpponent('Reconnecting');
          peerTimer = setTimeout(() => setOpponent('Disconnected'), 10000);
        }
        peerWasPresent = present;
      })
      .subscribe(status => {
        if (closed) return;
        if (status === 'SUBSCRIBED') {
          setConnection('Live');
          announce.current = version => {
            void channel.send({ type: 'broadcast', event: 'version', payload: { version } });
          };
          const version = previousSession.current?.stateVersion;
          if (version !== undefined) announce.current(version);
          sync.connected();
          void channel.track({ side });
        } else {
          announce.current = () => {};
          setConnection('Reconnecting');
          peerWasPresent = false;
          clearTimeout(peerTimer);
          setOpponent('Disconnected');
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
      announce.current = () => {};
      sync.stop();
      clearTimeout(peerTimer);
      window.removeEventListener('online', visibility);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibility);
      void client.removeChannel(channel);
    };
  }, [running, gameId, topic, side]);

  useEffect(() => {
    if (!running || !session?.deadline) return;
    const delay = Math.max(0, Date.parse(session.deadline) - Date.now() + 1000);
    if (!Number.isFinite(delay) || delay > 2147483647) return;
    const timer = setTimeout(() => refreshRoom.current(), delay);
    return () => clearTimeout(timer);
  }, [running, session?.deadline]);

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
  const submit = async (intent: Move | RoomAction) => {
    const current = previousSession.current;
    if (!current || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    const key = JSON.stringify(intent);
    submittedVersion.current = current.stateVersion + 1;
    traceMatch('submit', { version: current.stateVersion, action: typeof intent === 'string' ? intent : 'move' });
    const pending = pendingMove.current;
    const id = pending?.version === current.stateVersion && pending.key === key ? pending.id : crypto.randomUUID();
    pendingMove.current = { version: current.stateVersion, key, id };
    try {
      let next;
      try {
        next = await mutateMultiplayerGame(current, id, intent);
      } catch (cause) {
        if (!(cause instanceof MultiplayerError) || (cause.status !== 0 && cause.status !== 503)) throw cause;
        next = await mutateMultiplayerGame(current, id, intent);
      }
      traceMatch('mutation-response', { version: next.stateVersion, ...next.timing });
      if (previousSession.current?.gameId === current.gameId && !leaving.current) {
        announce.current(next.stateVersion);
        updateSession(next);
      }
      pendingMove.current = undefined;
    } catch (cause) {
      if (!leaving.current) {
        if (typeof intent !== 'string' && cause instanceof MultiplayerError && cause.status === 422) playSound?.('illegal');
        setError(cause instanceof Error ? cause.message : 'Request rejected.');
        refreshRoom.current();
      }
    } finally {
      submittedVersion.current = undefined;
      submitting.current = false;
      setBusy(false);
    }
  };
  const done = () => {
    if (previousSession.current) clearSeat(previousSession.current);
    previousSession.current = null;
    pendingMove.current = undefined;
    setSession(null);
    setView('lobby');
    setError('');
  };
  const returnToMenu = () => {
    leaving.current = true;
    if (session && !running) clearSeat(session);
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
              <button type="button" className="game-button" disabled={busy} onClick={() => void submit('close')}>Close room</button>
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
  return <MultiplayerBoard key={session.gameId} session={session} selected={selected} setSelected={setSelected}
    promotionMove={promotionMove} setPromotionMove={setPromotionMove} submit={submit} busy={busy} error={error}
    onExit={returnToMenu} onRematch={done} onRefresh={() => refreshRoom.current()} onCopy={copyCode}
    presence={connection === 'Live' ? opponent : connection}
    soundControl={soundControl} playSound={playSound} />;
}

function MultiplayerBoard({ session, selected, setSelected, promotionMove, setPromotionMove, submit, busy, error,
  onExit, onRematch, onRefresh, onCopy, presence, soundControl, playSound }: {
  session: MultiplayerSession; selected: PublicPiece | null; setSelected: (piece: PublicPiece | null) => void;
  promotionMove: Move | null; setPromotionMove: (move: Move | null) => void;
  submit: (intent: Move | RoomAction) => Promise<void>; busy: boolean; error: string;
  onExit: () => void; onRematch: () => void; onRefresh: () => void; onCopy: (code: string) => Promise<void>;
  presence: string; soundControl?: ReactNode; playSound?: PlayCue;
}) {
  const { state, status, side, winner, reason } = session;
  const active = status === 'active';
  const moves = session.moves ?? [];
  const completeHistory = moves.length === positionPly(state) && !!state.roster;
  const [review, setReview] = useState<number | null>(null);
  const [resultDismissed, setResultDismissed] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [powers, setPowers] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const historyPanel = useRef<HTMLDivElement>(null);
  const other = side === 'white' ? 'black' : 'white';
  const bottom = flipped ? other : side;
  const atLive = review === null || !completeHistory;
  const ply = atLive ? moves.length : review;
  const pieces = useMemo(() => atLive ? state.pieces : reviewPieces(state, side, moves, ply),
    [atLive, state, side, moves, ply]);
  const latest = atLive ? state.lastMove : moves[ply - 1];
  const roster = state.roster ?? state.pieces;
  const captured = roster.filter(piece => !pieces.some(unit => unit.id === piece.id));
  const justCaptured = captured.find(piece => piece.id === latest?.capturedPieceId);
  const captureSquare = latest && { row: latest.isEnPassant ? latest.from.row : latest.to.row, col: latest.to.col };
  const humanTurn = state.turn === side;
  const playable = active && atLive && humanTurn && !busy && !promotionMove;
  const legal = selected && active && atLive ? session.legalMoves[selected.id] ?? [] : [];
  const result = status === 'finished' ? winner ? winner === side ? 'You win' : 'Opponent wins' : 'Draw'
    : status === 'expired' ? 'Room expired' : 'Match ended';
  const statusText = active ? atLive ? humanTurn ? session.inCheck ? 'You’re in check' : 'Your turn' : 'Opponent’s turn'
    : ply ? 'Reviewing move ' + Math.ceil(ply / 2) : 'Starting position'
    : [result, reason].filter(Boolean).join(' · ');

  useEffect(() => {
    if (active && leaving && leaveDialog.current && !leaveDialog.current.open) {
      if (typeof leaveDialog.current.showModal === 'function') leaveDialog.current.showModal();
      else leaveDialog.current.open = true;
    }
  }, [active, leaving]);
  useEffect(() => {
    if (atLive && historyPanel.current) historyPanel.current.scrollTop = historyPanel.current.scrollHeight;
  }, [atLive, moves.length, powers]);

  const click = (row: number, col: number) => {
    if (!playable) return;
    const square = { row, col };
    const piece = pieces.find(candidate => same(candidate.square, square));
    if (selected && legal.some(target => same(target, square))) {
      const move = { from: selected.square, to: square };
      if (selected.power === 'pawn' && (row === 0 || row === 7)) setPromotionMove(move);
      else void submit(move);
    } else if (piece?.side === side) setSelected(piece);
    else if (selected) {
      playSound?.('illegal');
      setSelected(null);
    }
  };
  const menu = () => active ? setLeaving(true) : onExit();
  const player = (color: Side) => <MatchPlayer side={color} human={color === side}
    label={color === side ? 'You · ' + color : 'Opponent · ' + color}
    connection={active && color !== side ? presence : undefined}
    active={atLive && active && state.turn === color} captured={captured.filter(piece => piece.side !== color)} />;

  return (
    <main className="match-screen">
      <MatchHeader onExit={menu} soundControl={soundControl} />
      <div className="match-layout">
        <section className="match-board-column" aria-label="Multiplayer board">
          {player(bottom === side ? other : side)}
          <MatchBoard className="multiplayer-board" pieces={pieces} lastMove={latest} bottomSide={bottom} side={side} selected={atLive ? selected : null}
            legalTargets={legal} checkSquare={atLive ? session.checkSquare : undefined} live={atLive} canMove={playable}
            captured={justCaptured} captureSquare={captureSquare} ply={ply} onSquare={click} onIllegalMove={() => playSound?.('illegal')} />
          {player(bottom)}
        </section>
        <aside className="match-panel online-match-panel" aria-label="Online match">
          <h1 className="online-match-title">Online match</h1>
          <div className="match-panel-toolbar" role="group" aria-label="Match controls">
            <button type="button" className="game-button" aria-pressed={!powers} onClick={() => setPowers(false)}>Moves</button>
            <button type="button" className="game-button" aria-pressed={powers} onClick={() => setPowers(true)}>My powers</button>
            <button type="button" className="game-button" aria-pressed={flipped} onClick={() => setFlipped(!flipped)}>Flip board</button>
          </div>
          <div className="match-status" aria-live="polite"><span className={'match-status-dot' + (active && humanTurn ? ' is-ready' : '')} />
            <div><strong>{statusText}</strong>{active && atLive && selected?.power && <p>{selected.visual} moves as {selected.power}</p>}</div>
          </div>
          {session.joinCode && <div className="online-room"><span>Room code</span><strong>{session.joinCode}</strong>
            <button type="button" className="game-button" onClick={() => void onCopy(session.joinCode!)}>Copy</button></div>}
          <div className="match-history-header"><strong>{powers ? 'Your pieces' : 'Move history'}</strong></div>
          {powers ? <ul className="match-powers">{pieces.filter(piece => piece.side === side).map(piece =>
            <li key={piece.id}><ChessPiece type={piece.visual} side={side} /><span>{piece.visual} moves as {piece.power}</span></li>)}</ul>
            : <div className="match-history" ref={historyPanel}>{moves.length
              ? <MatchMoveTable moves={moves} initialPieces={roster} currentPly={ply}
                  firstPly={positionPly(state) - moves.length} onSelect={completeHistory ? setReview : undefined} />
              : <div className="match-empty"><strong>{positionPly(state) ? 'Earlier moves are unavailable' : 'The board is ready'}</strong></div>}</div>}
          {error && !promotionMove && <p className="online-error" role="alert">{error}</p>}
          <footer className="match-panel-footer">
            {!atLive && <button type="button" className="game-button" onClick={() => setReview(null)}>{active ? 'Live' : 'Final position'}</button>}
            {active ? <>
              <div className="match-panel-actions">
                {session.drawOffer === other ? <>
                  <span role="status">Opponent offered a draw</span>
                  <button type="button" className="game-button" disabled={busy} onClick={() => void submit('draw-accept')}>Accept</button>
                  <button type="button" className="game-button" disabled={busy} onClick={() => void submit('draw-decline')}>Decline</button>
                </> : <button type="button" className="game-button" disabled={busy}
                  onClick={() => void submit(session.drawOffer ? 'draw-withdraw' : 'draw-offer')}>
                  {session.drawOffer ? 'Withdraw draw offer' : 'Offer draw'}
                </button>}
              </div>
              <div className="match-panel-actions">
                <button type="button" className="game-button" onClick={onRefresh}>Refresh room</button>
                <button type="button" className="game-button match-forfeit" disabled={busy} onClick={() => setLeaving(true)}>Resign</button>
              </div>
            </> : <button type="button" className="game-button" onClick={onRematch}>Play again</button>}
          </footer>
        </aside>
      </div>
      {active && leaving && <dialog ref={leaveDialog} className="match-result-dialog" aria-labelledby="leave-heading"
        onCancel={event => { event.preventDefault(); setLeaving(false); }}>
        <h2 id="leave-heading">Leave the match?</h2>
        <p>You can return to this seat from the menu. Resigning ends the match and gives your opponent the win.</p>
        {error && <p role="alert">{error}</p>}
        <div className="match-result-actions">
          <button type="button" className="game-button" autoFocus onClick={() => setLeaving(false)}>Keep playing</button>
          <button type="button" className="game-button" onClick={onExit}>Return to menu</button>
          <button type="button" className="game-button match-forfeit" disabled={busy} onClick={() => void submit('resign')}>Confirm resignation</button>
        </div>
      </dialog>}
      {!active && !resultDismissed && <MatchOutcome heading={result} reason={reason ?? 'Match complete'} side={winner ?? side}
        onReview={() => { setResultDismissed(true); if (completeHistory && moves.length) setReview(0); }}
        onPlay={onRematch} onMenu={onExit} />}
      {promotionMove && <div className="promotion-modal match-promotion" role="dialog" aria-modal="true" aria-label="Choose promotion power">
        <div className="promotion-card"><h2>Promote pawn power</h2>
          <div className="match-promotion-choices">
            {promotionPowers.map((power, index) => <button type="button" className="game-button" key={power}
              autoFocus={index === 0} disabled={busy} onClick={() => void submit({ ...promotionMove, promotion: power })}>
              <ChessPiece type={power} side={side} /><span>{power}</span></button>)}
          </div>
          <button type="button" className="game-button" disabled={busy} onClick={() => setPromotionMove(null)}>Cancel</button>
          {error && <p className="online-error" role="alert">{error}</p>}
        </div>
      </div>}
    </main>
  );
}
