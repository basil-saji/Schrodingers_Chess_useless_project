import type {BeliefInspection, BeliefMemory} from '../ai/beliefMemory';
import type {Move, Square} from '../game/engine';

export function BeliefInspector({snapshot, history, evidence}: {
  snapshot: BeliefInspection; history: readonly Move[]; evidence: BeliefMemory['evidence'];
}) {
  const distribution = (values: readonly number[]) => snapshot.powers
    .map((power, index) => `${power} ${(values[index] * 100).toFixed(2)}%`).join(', ');
  const name = ({row,col}:Square) => `${'abcdefgh'[col]}${8-row}`;
  const observed = (ply:number) => {
    const move=history[ply-1];
    return move ? `${ply}. ${move.isCastling ? (move.to.col===6 ? 'O-O' : 'O-O-O')
      : `${name(move.from)}${move.capturedPieceId ? '×' : '–'}${name(move.to)}`}` : String(ply);
  };
  return (
    <details className="match-history">
      <summary>AI belief inspector</summary>
      <p>Before ply {snapshot.ply + 1} · {snapshot.method}</p>
      {snapshot.recovery && <p>{snapshot.recovery}</p>}
      <ul className="match-powers">
        {Object.entries(snapshot.pieces).map(([id, piece]) => (
          <li key={id} style={{display:'block'}}>
            <strong>{name(piece.start)} {piece.visual} · {piece.capturedAt === undefined
              ? piece.square ? name(piece.square) : 'Off board' : `Captured on ply ${piece.capturedAt}`}</strong>
            <div>{distribution(piece.current)}</div>
            {piece.promotion && <div>Original powers · {distribution(piece.original)}</div>}
            <div>{piece.possible.length === 1 ? 'Confirmed' : 'Possible'} · {piece.possible.join(', ') || 'Unresolved'}</div>
            <div>Eliminated · {snapshot.powers.filter(power => !piece.possible.includes(power)).join(', ') || 'None'}</div>
            {piece.moves.length > 0 && <div>Observed moves · {piece.moves.map(observed).join(', ')}</div>}
            {evidence.filter(event=>event.ply<=snapshot.ply&&id in event.pieces)
              .map((event,index)=><div key={index}>Ply {event.ply} · {event.reason}</div>)}
          </li>
        ))}
      </ul>
    </details>
  );
}
