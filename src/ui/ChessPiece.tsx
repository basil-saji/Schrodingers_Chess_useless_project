import type { Power, Side } from '../game/engine';

const files = import.meta.glob<string>('./chesscom/??.png', { eager: true, query: '?inline', import: 'default' });
const suffix: Record<Power, string> = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

export function ChessPiece({ type, side }: { type: Power; side: Side }) {
  return <img className="piece-art" src={files[`./chesscom/${side[0]}${suffix[type]}.png`]} alt="" data-piece={type} draggable={false} />;
}
