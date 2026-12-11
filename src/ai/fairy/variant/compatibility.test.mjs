// @vitest-environment node
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allLegalMoves, applyMove, createGame, inCheck } from '../../../game/engine';
import { adaptWorld, fromUci, resolvedFen, toUci } from '../position';
const binary = process.env.SCHRODINGER_STOCKFISH;
const openingCount = Number(process.env.SCHRODINGER_OPENINGS ?? 24);
const gameCount = Number(process.env.SCHRODINGER_GAMES ?? 0);
const reportFile = process.env.SCHRODINGER_REPORT;
const deadline = 10_000;
function randomSource(seed) {
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x1_0000_0000;
    };
}
function connect(path) {
    // Fairy-Stockfish.js's CLI is CommonJS, while the app's package scope is ESM.
    const standalone = path.endsWith('.js') ? mkdtempSync(join(tmpdir(), 'schrodinger-uci-')) : undefined;
    if (standalone) {
        copyFileSync(path, join(standalone, 'fairy-schrodinger.js'));
        copyFileSync(path.replace(/\.js$/, '.wasm'), join(standalone, 'fairy-schrodinger.wasm'));
    }
    const child = standalone ? spawn(process.execPath, [join(standalone, 'fairy-schrodinger.js')])
        : path.startsWith('/mnt/') ? spawn('wsl.exe', ['-d', 'Ubuntu', '--', path])
            : spawn(path);
    let pending;
    let failure;
    let rejectPending;
    const output = createInterface({ input: child.stdout });
    output.on('line', line => pending?.(line.trim()));
    const fail = (error) => { failure = error; rejectPending?.(error); };
    child.on('error', fail);
    child.on('exit', code => fail(new Error(`Fairy-Stockfish exited (${code})`)));
    child.stdin.on('error', fail);
    return {
        ask(commands, done) {
            if (pending)
                throw new Error('Overlapping UCI commands');
            return new Promise((resolve, reject) => {
                if (failure) {
                    reject(failure);
                    return;
                }
                const lines = [];
                const cleanup = () => { clearTimeout(timer); pending = rejectPending = undefined; };
                const timer = setTimeout(() => rejectPending?.(new Error(`UCI timed out: ${commands.join(' | ')}`)), deadline);
                rejectPending = error => { cleanup(); reject(error); };
                pending = line => {
                    lines.push(line);
                    if (/CRITICAL ERROR|^Aborted/i.test(line))
                        rejectPending?.(new Error(line));
                    else if (done.test(line)) {
                        cleanup();
                        resolve(lines);
                    }
                };
                child.stdin.write(commands.join('\n') + '\n');
            });
        },
        close() {
            child.stdin.end('quit\n');
            output.close();
            child.kill();
            if (standalone) {
                unlinkSync(join(standalone, 'fairy-schrodinger.js'));
                unlinkSync(join(standalone, 'fairy-schrodinger.wasm'));
                rmdirSync(standalone);
            }
        },
    };
}
function command(state) {
    return `position fen ${resolvedFen(state)}`;
}
function fixture(fen) {
    const [board, turn, castle, ep, halfMove, fullMove, double] = fen.split(' ');
    if (ep !== '-')
        throw new Error('Use a recorded double push for en passant fixtures');
    const powers = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    const mask = BigInt('0x' + double.slice(3));
    const pieces = [];
    board.split('/').forEach((rank, row) => {
        let col = 0;
        for (const char of rank) {
            if (/^[1-8]$/.test(char)) {
                col += Number(char);
                continue;
            }
            const power = powers[char.toLowerCase()];
            const side = char === char.toUpperCase() ? 'white' : 'black';
            const square = { row, col };
            const hasMoved = power === 'pawn' ? !(mask & (1n << BigInt((7 - row) * 8 + col))) : false;
            pieces.push({ id: `${row}:${col}`, side, power, square, initialSquare: square, hasMoved, visual: power });
            col++;
        }
    });
    return { pieces, turn: turn === 'w' ? 'white' : 'black', history: [], status: 'playing',
        halfMoveClock: Number(halfMove), moveNumber: Number(fullMove), castling: {
            white: { kingSide: castle.includes('K'), queenSide: castle.includes('Q') },
            black: { kingSide: castle.includes('k'), queenSide: castle.includes('q') },
        } };
}
const legal = (state) => new Map((state.status === 'playing' ?
    allLegalMoves(state, state.turn) : []).map(move => [toUci(move), move]));
describe.skipIf(!binary)('Fairy-Stockfish C++ variant differential tests', () => {
    let engine;
    beforeAll(async () => {
        engine = connect(binary);
        const identity = await engine.ask(['uci'], /^uciok$/);
        expect(identity.join('\n')).toMatch(/id name Fairy-Stockfish[^\n]*Schrodinger-classical-v1/);
        await engine.ask(['setoption name UCI_Variant value schrodinger', 'setoption name Use NNUE value false',
            'setoption name Hash value 16', 'isready'], /^readyok$/);
    }, 30_000);
    afterAll(() => engine?.close());
    async function perft(position, depth) {
        const lines = await engine.ask([position, `go perft ${depth}`], /^Nodes searched:/);
        return Object.fromEntries(lines.flatMap(line => {
            const move = line.match(/^([a-h][1-8][a-h][1-8][qrbn]?): (\d+)$/);
            return move ? [[move[1], Number(move[2])]] : [];
        }));
    }
    async function stateOf(position) {
        const lines = await engine.ask([position, 'd', 'isready'], /^readyok$/);
        return {
            fen: lines.find(line => line.startsWith('Fen: '))?.slice(5),
            key: lines.find(line => line.startsWith('Key: '))?.slice(5),
            inCheck: !!lines.find(line => /^Checkers: +[a-h][1-8]/.test(line)),
            status: lines.find(line => line.startsWith('Variant status: '))?.slice(16),
        };
    }
    async function parity(state, depth = 1) {
        const list = legal(state);
        function count(position, remaining) {
            if (remaining === 0)
                return 1;
            return [...legal(position).values()].reduce((total, move) => total + count(applyMove(position, move), remaining - 1), 0);
        }
        const expected = Object.fromEntries([...list].map(([uci, move]) => [uci, depth === 1 ? 1 : count(applyMove(state, move), depth - 1)]));
        const actual = await perft(command(state), depth);
        expect(actual, resolvedFen(state)).toEqual(expected);
        return list;
    }
    async function transition(state, uci) {
        const next = applyMove(state, fromUci(uci));
        expect(next, uci).not.toBeNull();
        const actual = await stateOf(`${command(state)} moves ${uci}`);
        expect(actual.fen).toBe(resolvedFen(next));
        expect(actual.inCheck).toBe(inCheck(next, next.turn));
        expect(actual.key).toBe((await stateOf(command(next))).key);
        return next;
    }
    async function search(position, roots, depth = 1) {
        const start = performance.now();
        const lines = await engine.ask([position, `go depth ${depth}`], /^bestmove /);
        const best = lines.at(-1)?.split(' ')[1] ?? '';
        expect(roots, position).toContain(best);
        expect(lines.some(line => /^info depth [1-9]\d* .*\bnodes [1-9]/.test(line)), position).toBe(true);
        return { best, lines, ms: performance.now() - start };
    }
    it('matches moves, state and keys for variant and special moves', async () => {
        const unusual = fixture('1p4k1/3p4/8/8/8/8/4P3/P2K3P w - - 0 1 dp=8000000001000');
        await parity(unusual, 3);
        await transition(unusual, 'a1a2');
        const stranded = fixture('P5k1/8/8/8/8/8/8/3K3p w - - 0 1 dp=0');
        const shifted = fixture('1P4k1/8/8/8/8/8/8/3K3p w - - 0 1 dp=0');
        expect([...(await parity(stranded, 2)).keys()].some(move => move.startsWith('a8'))).toBe(false);
        expect((await stateOf(command(stranded))).key).not.toBe((await stateOf(command(shifted))).key);
        const available = fixture('6k1/8/8/8/8/8/P7/3K4 w - - 0 1 dp=100');
        const spent = fixture('6k1/8/8/8/8/8/P7/3K4 w - - 0 1 dp=0');
        expect((await parity(available)).has('a2a4')).toBe(true);
        expect((await parity(spent)).has('a2a4')).toBe(false);
        expect((await stateOf(command(available))).key).not.toBe((await stateOf(command(spent))).key);
        const captured = fixture('6k1/8/8/8/8/1b6/P7/3K4 b - - 0 1 dp=100');
        await transition(captured, 'b3a2');
        const castling = fixture('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1 dp=0');
        await parity(castling, 2);
        await transition(castling, 'e1c1');
        const ep = fixture('4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1 dp=8000000000000');
        await transition(await transition(ep, 'd7d5'), 'e5d6');
        const promotion = fixture('r3k3/1P6/8/8/8/8/8/4K3 w - - 0 1 dp=0');
        // Depth one includes all four promotion choices, including capture promotions.
        await parity(promotion);
        await transition(promotion, 'b7a8n');
        const royal = fixture('8/6k1/5K2/8/8/8/8/5R2 w - - 0 1 dp=0');
        await parity(royal, 2);
        const ended = await transition(royal, 'f6g7');
        expect(ended.reason).toBe('King captured');
        const win = await search(command(royal), [...legal(royal).keys()], 3);
        expect(win.best).toBe('f6g7');
        expect(win.lines.join('\n')).toMatch(/score mate 1\b/);
    }, 60_000);
    it('distinguishes stalemate, checkmate, insufficient material, fifty moves and threefold', async () => {
        const stale = fixture('k7/8/1QK5/8/8/8/8/8 b - - 0 1 dp=0');
        expect((await stateOf(command(stale))).status).toBe('stalemate');
        const mate = fixture('k7/1Q6/2K5/8/8/8/8/8 b - - 100 1 dp=0');
        expect((await stateOf(command(mate))).status).toBe('checkmate');
        const insufficient = fixture('k7/8/1BK5/8/8/8/8/8 w - - 0 1 dp=0');
        expect((await stateOf(command(insufficient))).status).toBe('draw');
        const clock = fixture('rk6/8/8/8/8/8/8/6KR w - - 99 1 dp=0');
        expect((await transition(clock, 'h1h2')).reason).toMatch(/50|fifty/i);
        const cycle = ['h1h2', 'a8a7', 'h2h1', 'a7a8'];
        let state = { ...clock, halfMoveClock: 0 };
        for (const rounds of [1, 2]) {
            for (const move of cycle)
                state = applyMove(state, fromUci(move));
            const initial = command({ ...clock, halfMoveClock: 0 });
            const position = `${initial} moves ${Array.from({ length: rounds }, () => cycle).flat().join(' ')}`;
            expect((await stateOf(position)).status).toBe(rounds === 1 ? 'playing' : 'draw');
            expect(state.status).toBe(rounds === 1 ? 'playing' : 'over');
            if (rounds === 2) {
                expect(await perft(position, 1)).toEqual({});
                const lines = await engine.ask([position, 'go depth 1'], /^bestmove /);
                expect(lines.at(-1)).toBe('bestmove (none)');
            }
        }
    }, 60_000);
    it('searches seeded randomized openings and agrees on multi-ply continuations', async () => {
        const started = performance.now();
        let searched = 0, valid = 0, terminalAtSetup = 0;
        for (let seed = 1; valid < openingCount; seed++) {
            const random = randomSource(seed);
            let state = createGame(random);
            for (let ply = 0; ply < (seed <= 24 ? 8 : 2) && state.status === 'playing'; ply++) {
                const list = await parity(state, seed <= 12 && ply < 2 ? 2 : 1);
                if (ply === 0 && list.size === 0) {
                    terminalAtSetup++;
                    break;
                }
                if (ply === 0)
                    valid++;
                if (ply < 2) {
                    const root = adaptWorld(state);
                    if ('reason' in root)
                        throw new Error(`Seed ${seed}, ply ${ply}, ${resolvedFen(state)}: ${root.reason}`);
                    await search(root.command, [...list.keys()]);
                    searched++;
                }
                const moves = [...list.keys()];
                const move = moves[Math.floor(random() * moves.length)];
                state = seed <= 24 ? await transition(state, move) : applyMove(state, list.get(move));
            }
        }
        console.info(`Valid openings: ${valid}; terminal at setup: ${terminalAtSetup}; actual searches: ${searched}; elapsed: ${(performance.now() - started).toFixed(0)} ms`);
    }, 900_000);
    it.skipIf(!gameCount)('runs complete seeded games with actual Fairy-Stockfish searches', async () => {
        const results = [];
        for (let seed = 1; seed <= gameCount; seed++) {
            const random = randomSource(10000 + seed);
            let state = createGame(random);
            const moves = [];
            while (state.status === 'playing' && moves.length < 600) {
                const list = await parity(state);
                const engineTurn = seed % 2 === 0 || state.turn === (seed % 4 === 1 ? 'white' : 'black');
                if (engineTurn) {
                    const root = adaptWorld(state);
                    if ('reason' in root)
                        throw new Error(`Seed ${seed}, ply ${moves.length}: ${root.reason}`);
                    const result = await search(root.command, [...list.keys()]);
                    moves.push({ move: result.best, side: state.turn, requested: 'fairy', used: 'fairy',
                        compatibility: 'exact-root-parity', ms: result.ms, worlds: 1 });
                    state = applyMove(state, list.get(result.best));
                }
                else {
                    const options = [...list.keys()];
                    const move = options[Math.floor(random() * options.length)];
                    moves.push({ move, side: state.turn, requested: 'random', used: 'random' });
                    state = applyMove(state, list.get(move));
                }
            }
            results.push({ seed, winner: state.winner, reason: state.reason, status: state.status, moves });
            if (reportFile)
                await writeFile(reportFile, JSON.stringify(results));
        }
        expect(results.filter(game => game.status === 'over')).toHaveLength(gameCount);
    }, 1_800_000);
});
