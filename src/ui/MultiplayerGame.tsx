import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChessPiece } from './ChessPiece';
import { checkMultiplayerProtocol, createMultiplayerGame, getMatchClient, joinMultiplayerGame, MultiplayerError, mutateMultiplayerGame, syncMultiplayerGame, type MultiplayerSession } from '../multiplayer/api';
import { forgetRoomSeat, listRoomSeats, restoreRoomSeat } from '../multiplayer/seats';
import { createVersionDelivery } from '../multiplayer/versionDelivery';
import type { Move, Power, PublicPiece, Side, Square } from '../game/engine';
import { createRoomSync } from '../multiplayer/roomSync';
import { isRoomId, type RoomAction } from '../multiplayer/protocol';
import { positionPly, reviewPieces } from '../multiplayer/review';
import { traceMatch } from '../multiplayer/trace';
import { MatchBoard, MatchHeader, MatchMoveTable, MatchOutcome, MatchPlayer } from './MatchView';
import { moveCue, type PlayCue } from './gameSound';

const promotionPowers: Power[] = ['queen', 'rook', 'bishop', 'knight'];
const same = (a: Square, b: Square) => a.row === b.row && a.col === b.col;

type Props = {
  roomId?: string;
  initialSession?: MultiplayerSession;
  onExit: () => void;
  onLobby: () => void;
  onOpenRoom: (id: string) => void;
  onEnterRoom: (session: MultiplayerSession) => void;
  playSound?: PlayCue;
  soundControl?: ReactNode;
};
const closingChannels = new Map<string, Promise<unknown>>();

export function MultiplayerGame({ roomId, initialSession, onExit, onLobby, onOpenRoom, onEnterRoom, playSound, soundControl }: Props) {
  const [session, setSession] = useState<MultiplayerSession | null>(initialSession ?? null);
  const [saved, setSaved] = useState(listRoomSeats);
  const [joining, setJoining] = useState(false);
  const [recovery, setRecovery] = useState('');
  const [attempt, retryRestore] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [deliveryGrace, setDeliveryGrace] = useState(false);
  const graceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const manualRefresh = useRef(false);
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
  const previousSession = useRef<MultiplayerSession | null>(initialSession ?? null);

  const updateSession = (next: MultiplayerSession, restoring = false) => {
    if (leaving.current || next.gameId !== roomId) return;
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
    if (next.status !== 'waiting' && next.status !== 'active') forgetRoomSeat(next);
    if (!previous || moved || next.status !== 'active') {
      setSelected(null);
      setPromotionMove(null);
    }
  };
  useLayoutEffect(() => {
    if (!session) return;
    traceMatch('render', { version: session.stateVersion, ply: positionPly(session.state) });
  }, [session]);
  useEffect(() => {
    leaving.current = false;
    return () => {
      leaving.current = true;
      clearTimeout(graceTimer.current);
    };
  }, []);

  useEffect(() => {
    if (roomId === undefined || initialSession) return;
    if (!isRoomId(roomId)) { setRecovery('This room link is invalid.'); return; }
    const seat = restoreRoomSeat(roomId);
    if (!seat) { setRecovery('No saved seat for this room on this browser.'); return; }
    let cancelled = false;
    setRecovery('');
    setError('');
    void (async () => {
      try {
        await checkMultiplayerProtocol();
        if (cancelled) return;
        const next = await syncMultiplayerGame(seat);
        if (cancelled || !next) return;
        if (next.status !== 'waiting' && next.status !== 'active') {
          forgetRoomSeat(seat);
          setRecovery(next.reason ?? 'This room has ended.');
          return;
        }
        updateSession(next, true);
      } catch (cause) {
        if (cancelled) return;
        if (cause instanceof MultiplayerError && cause.status === 401) {
          forgetRoomSeat(seat);
          setRecovery('This seat is no longer valid.');
        } else {
          setError(cause instanceof Error ? cause.message : 'Could not restore the room.');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [roomId, initialSession, attempt]);

  const running = session?.status === 'waiting' || session?.status === 'active';
  const subscribedRoom = running || deliveryGrace;
  const gameId = session?.gameId;
  const topic = session?.topic;
  const side = session?.side;
  useEffect(() => {
    const client = getMatchClient();
    if (!subscribedRoom || !gameId || !topic || !side || !client) return;
    let disposed = false;
    let joined = false;
    let channel: ReturnType<typeof client.channel> | undefined;
    let peerWasPresent = false;
    let peerTimer: ReturnType<typeof setTimeout> | undefined;
    const send = (event: 'version' | 'seen', version: number) => {
      if (joined && channel) void channel.send({ type: 'broadcast', event, payload: { version, side } }).catch(() => {});
    };
    const delivery = createVersionDelivery(version => send('version', version));
    const sync = createRoomSync({
      version: () => previousSession.current?.stateVersion ?? -1,
      refresh: async () => {
        const current = previousSession.current;
        if (current?.gameId !== gameId || leaving.current || disposed) return true;
        if (current.status !== 'waiting' && current.status !== 'active') return true;
        const manual = manualRefresh.current;
        manualRefresh.current = false;
        try {
          traceMatch('fetch-start', { version: current.stateVersion });
          const next = await syncMultiplayerGame(current, current.stateVersion);
          traceMatch('fetch-response', { version: next?.stateVersion ?? current.stateVersion, ...next?.timing });
          if (disposed) return true;
          const changed = next && next.stateVersion > current.stateVersion;
          if (next) updateSession(next);
          if (changed) send('seen', next.stateVersion);
          if (joined) setConnection('Live');
          if (manual) setFeedback(changed ? 'Room updated.' : 'Room is already up to date.');
          return true;
        } catch (cause) {
          if (!disposed && !leaving.current) {
            if (cause instanceof MultiplayerError && [401, 426].includes(cause.status)) {
              sync.stop();
              if (cause.status === 401) {
                forgetRoomSeat(current);
                previousSession.current = null;
                setSession(null);
                setRecovery('This seat is no longer valid.');
              } else setError(cause.message);
              if (manual) setFeedback('Refresh failed.');
              return true;
            }
            if (manual) setFeedback('Refresh failed. Reconnecting when possible.');
            else setConnection('Reconnecting');
          }
          return false;
        }
      },
    });

    refreshRoom.current = sync.recover;
    const topicName = 'fair:' + topic;
    void (async () => {
      await closingChannels.get(topicName);
      if (disposed) return;
      channel = client.channel(topicName, { config: { private: false } });
      const room = channel;
      room.on('broadcast', { event: 'version' }, ({ payload }) => {
        const version = payload?.version;
        const current = previousSession.current?.stateVersion;
        if (disposed || !Number.isSafeInteger(version) || current === undefined) return;
        traceMatch('notice', { version });
        if (version <= current && payload.side && payload.side !== side) send('seen', current);
        if (version !== submittedVersion.current) sync.notify(version);
      }).on('broadcast', { event: 'seen' }, ({ payload }) => {
        if (!disposed && payload?.side === (side === 'white' ? 'black' : 'white') && Number.isSafeInteger(payload?.version)) {
          delivery.seen(payload.version);
        }
      }).on('presence', { event: 'sync' }, () => {
        if (disposed) return;
        const seats = Object.values(room.presenceState<{ side?: Side }>()).flat();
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
      }).subscribe(status => {
        if (disposed) return;
        joined = status === 'SUBSCRIBED';
        if (joined) {
          setConnection('Live');
          announce.current = delivery.publish;
          const version = previousSession.current?.stateVersion;
          if (version !== undefined && version > 0) delivery.publish(version);
          sync.connected();
          void room.track({ side }).catch(() => {});
        } else {
          announce.current = () => {};
          delivery.stop();
          setConnection('Reconnecting');
          peerWasPresent = false;
          clearTimeout(peerTimer);
          setOpponent('Disconnected');
          sync.disconnected();
        }
      });
    })().catch(() => {
      if (!disposed) { setConnection('Reconnecting'); sync.disconnected(); }
    });

    sync.disconnected();
    const visibility = () => {
      if (document.visibilityState === 'hidden') sync.pause();
      else sync.resume();
    };
    const offline = () => { setConnection('Offline'); sync.pause(); };
    window.addEventListener('online', visibility);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visibility);
    if (document.visibilityState === 'hidden') sync.pause();
    return () => {
      disposed = true;
      refreshRoom.current = () => {};
      announce.current = () => {};
      sync.stop();
      delivery.stop();
      clearTimeout(peerTimer);
      window.removeEventListener('online', visibility);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibility);
      if (channel) {
        // The SDK returns an existing channel for the same topic until removal finishes.
        const removing = client.removeChannel(channel).catch(() => {});
        closingChannels.set(topicName, removing);
        void removing.then(() => { if (closingChannels.get(topicName) === removing) closingChannels.delete(topicName); });
      }
    };
  }, [subscribedRoom, gameId, topic, side]);

  useEffect(() => {
    if (!running || !session?.deadline) return;
    const delay = Math.max(0, Date.parse(session.deadline) - Date.now() + 1000);
    if (!Number.isFinite(delay) || delay > 2147483647) return;
    const timer = setTimeout(() => refreshRoom.current(), delay);
    return () => clearTimeout(timer);
  }, [running, session?.deadline]);

  const refresh = () => {
    manualRefresh.current = true;
    setFeedback('Reconnecting to the room…');
    refreshRoom.current();
  };

  const open = async (join: boolean) => {
    if (submitting.current) return;
    const startingPath = window.location.pathname;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await (join ? joinMultiplayerGame(joinCode) : createMultiplayerGame());
      if (!leaving.current && window.location.pathname === startingPath) {
        playSound?.(next.status === 'waiting' ? 'notify' : 'start');
        onEnterRoom(next);
      }
    } catch (cause) {
      if (!leaving.current && window.location.pathname === startingPath) setError(cause instanceof Error ? cause.message : 'Could not open the room.');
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
        if (next.status !== 'active' && next.status !== 'waiting') {
          setDeliveryGrace(true);
          clearTimeout(graceTimer.current);
          graceTimer.current = setTimeout(() => setDeliveryGrace(false), 2400);
        }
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
  const returnToMenu = () => {
    leaving.current = true;
    onExit();
  };
  const copyCode = async (code: string) => {
    try { await navigator.clipboard.writeText(code); }
    catch { setError('Could not copy the room code. Select it to copy manually.'); }
  };
  if (!session && roomId !== undefined) return (
    <main className="online-shell"><section className="online-card">
      <h1>{recovery || error ? 'Room unavailable' : 'Restoring room'}</h1>
      {recovery && <p>{recovery}</p>}
      {error && <p className="online-error" role="alert">{error}</p>}
      {!error && !recovery && <p role="status">Checking your saved seat…</p>}
      {error && <button type="button" className="game-button" onClick={() => retryRestore(value => value + 1)}>Retry connection</button>}
      <button type="button" className="game-button" onClick={onLobby}>Back to multiplayer lobby</button>
    </section></main>
  );
  if (!session || session.status === 'waiting') {
    const waiting = session?.status === 'waiting' ? session : null;
    return (
      <main className="online-shell">
        <section className="online-card">
          <div className="online-room-controls"><button type="button" className="online-back game-button"
            onClick={waiting ? returnToMenu : joining ? () => { setJoining(false); setError(''); } : onExit}>Back</button>
            {soundControl}</div>
          <div className="online-emblem"><ChessPiece type={joining ? 'knight' : 'rook'} side="white" /></div>
          <h1>{waiting ? 'Waiting for opponent' : joining ? 'Join a game' : 'Play a friend'}</h1>
          {waiting ? (
            <>
              <p>Share this room code with your opponent.</p>
              <output className="room-code" aria-label="Room code">{waiting.joinCode}</output>
              <button type="button" className="game-button" onClick={() => waiting.joinCode && void copyCode(waiting.joinCode)}>Copy code</button>
              <div className="online-wait" role="status"><span className="live-dot" /> {connection}</div>
              <button type="button" className="game-button" onClick={refresh}>Refresh room</button>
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

              <div className="online-choices">
                <button type="button" className="game-button game-button-primary" onClick={() => void open(false)} disabled={busy}>{busy ? 'Creating…' : 'Create room'}</button>
                <button type="button" className="game-button" onClick={() => { setJoining(true); setError(''); }}>Enter room code</button>
              </div>
              {saved.map((seat, index) => <div className="online-room" key={seat.gameId}>
                <button type="button" className="game-button" onClick={() => onOpenRoom(seat.gameId)}>
                  {index === 0 ? 'Resume match' : 'Resume match ' + (index + 1)}
                </button>
                {saved.length > 1 && <small aria-label="Room identifier">{seat.gameId.slice(0, 8)}</small>}
                <button type="button" className="game-button" onClick={() => {
                  forgetRoomSeat(seat);
                  setSaved(listRoomSeats());
                }}>Forget room</button>
              </div>)}
            </>
          )}
          {waiting && feedback && <p role="status">{feedback}</p>}
          {error && <p className="online-error" role="alert">{error}</p>}
        </section>
      </main>
    );
  }
  return <MultiplayerBoard key={session.gameId} session={session} selected={selected} setSelected={setSelected}
    promotionMove={promotionMove} setPromotionMove={setPromotionMove} submit={submit} busy={busy} error={error}
    onExit={returnToMenu} onRematch={() => void open(false)} onRefresh={refresh} onCopy={copyCode} feedback={feedback}
    presence={connection === 'Live' ? opponent : connection}
    soundControl={soundControl} playSound={playSound} />;
}

function MultiplayerBoard({ session, selected, setSelected, promotionMove, setPromotionMove, submit, busy, error,
  onExit, onRematch, onRefresh, onCopy, feedback, presence, soundControl, playSound }: {
  session: MultiplayerSession; selected: PublicPiece | null; setSelected: (piece: PublicPiece | null) => void;
  promotionMove: Move | null; setPromotionMove: (move: Move | null) => void;
  submit: (intent: Move | RoomAction) => Promise<void>; busy: boolean; error: string;
  onExit: () => void; onRematch: () => void; onRefresh: () => void; onCopy: (code: string) => Promise<void>;
  feedback: string; presence: string; soundControl?: ReactNode; playSound?: PlayCue;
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
  const player = (color: Side) => <MatchPlayer side={color} human={color === side}
    label={color === side ? 'You · ' + color : 'Opponent · ' + color}
    connection={active && color !== side ? presence : undefined}
    active={atLive && active && state.turn === color} captured={captured.filter(piece => piece.side !== color)} />;

  return (
    <main className="match-screen">
      <MatchHeader onExit={onExit} soundControl={soundControl} />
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
          {feedback && <p role="status">{feedback}</p>}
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
            </> : resultDismissed && <button type="button" className="game-button" disabled={busy} onClick={onRematch}>Play again</button>}
          </footer>
        </aside>
      </div>
      {active && leaving && <dialog ref={leaveDialog} className="match-result-dialog" aria-labelledby="leave-heading"
        onCancel={event => { event.preventDefault(); setLeaving(false); }}>
        <h2 id="leave-heading">Resign this match?</h2>
        <p>Your opponent will win. This ends the match immediately.</p>
        {error && <p role="alert">{error}</p>}
        <div className="match-result-actions">
          <button type="button" className="game-button" autoFocus onClick={() => setLeaving(false)}>Cancel</button>
          <button type="button" className="game-button match-forfeit" disabled={busy} onClick={() => void submit('resign')}>Confirm resignation</button>
        </div>
      </dialog>}
      {!active && !resultDismissed && <MatchOutcome heading={result} reason={reason ?? 'Match complete'} side={winner ?? side}
        onReview={() => { setResultDismissed(true); if (completeHistory && moves.length) setReview(0); }}
        onPlay={() => { setResultDismissed(true); onRematch(); }} onMenu={onExit} />}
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
