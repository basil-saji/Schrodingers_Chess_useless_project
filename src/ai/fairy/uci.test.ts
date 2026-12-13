import {expect,it} from 'vitest';
import {createUciEngine} from './uci';
import type {ResolvedPosition} from './position';

class Transport extends EventTarget {
  commands:string[]=[];
  terminated=false;
  stall=false;
  identity='Fairy-Stockfish Schrodinger-classical-v1';
  postMessage(command:string) {
    this.commands.push(command);
    if(command==='uci') this.reply(`id name ${this.identity}\nuciok`);
    if(command==='setoption name UCI_Variant value schrodinger') this.reply('info string variant schrodinger files 8 ranks 8');
    if(command==='isready') this.reply('readyok');
    if(command==='go perft 1') this.reply('e2e4: 1\nNodes searched: 1');
    if(command.startsWith('go movetime')&&!this.stall) {
      this.reply('info depth 4 multipv 1 score cp 30 nodes 48 pv e2e4\nbestmove e2e4');
    }
  }
  reply(data:string) {queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data})));}
  terminate() {this.terminated=true;}
}

const position:ResolvedPosition={fen:'',command:'position startpos',legal:new Map()};

it('drains sequential UCI searches on one engine after verification and perft',async()=>{
  const transport=new Transport();
  let starts=0;
  const engine=createUciEngine(()=>{starts++;return transport as unknown as Worker;});
  await engine.ready(performance.now()+500);
  await engine.newGame(performance.now()+500);
  expect(transport.commands.slice(-2)).toEqual(['ucinewgame','isready']);
  expect(await engine.legalMoves(position,performance.now()+500)).toEqual(new Set(['e2e4']));
  expect((await engine.analyze(position,performance.now()+500)).lines[0].score).toEqual({kind:'cp',value:30});
  expect((await engine.analyze(position,performance.now()+500,['e2e4'],1)).best).toBe('e2e4');
  expect(transport.commands.at(-1)).toMatch(/searchmoves e2e4$/);
  expect(starts).toBe(1);
  engine.retire();
});

it('rejects an ordinary Fairy-Stockfish asset before it can receive a variant position',async()=>{
  const transport=new Transport();
  transport.identity='Fairy-Stockfish upstream';
  const engine=createUciEngine(()=>transport as unknown as Worker);
  await expect(engine.ready(performance.now()+500)).rejects.toThrow('Schrodinger-classical-v1 identity not observed');
  expect(transport.terminated).toBe(true);
  expect(transport.commands).toEqual(['uci']);
});

it('waits for bestmove before allowing a rematch reset',async()=>{
  const transport=new Transport();
  const engine=createUciEngine(()=>transport as unknown as Worker);
  await engine.ready(performance.now()+500);
  transport.stall=true;
  const pending=engine.analyze(position,performance.now()+500);
  await expect(engine.newGame(performance.now()+500)).rejects.toThrow('not idle');
  expect(transport.commands).not.toContain('ucinewgame');
  transport.reply('bestmove e2e4');
  await expect(pending).resolves.toMatchObject({best:'e2e4'});
  await engine.newGame(performance.now()+500);
  expect(transport.commands.slice(-2)).toEqual(['ucinewgame','isready']);
  engine.retire();
});

it('drains bestmove after the work allocation without giving the engine extra compute',async()=>{
  const transport=new Transport();
  const engine=createUciEngine(()=>transport as unknown as Worker);
  await engine.ready(performance.now()+500);
  transport.stall=true;
  const start=performance.now();
  const pending=engine.analyze(position,start+10,[],2,start+500);
  await new Promise(resolve=>setTimeout(resolve,25));
  expect(transport.commands.at(-1)).toBe('go movetime 1');
  transport.reply('bestmove e2e4');
  const result=await pending;
  expect(result.best).toBe('e2e4');
  expect(result.drainMs).toBeGreaterThan(0);
  engine.retire();
});

it('retires a stalled engine without queueing stop, then ignores its reply during recovery',async()=>{
  const transports:Transport[]=[];
  const engine=createUciEngine(()=>{
    const transport=new Transport();
    transports.push(transport);
    return transport as unknown as Worker;
  });
  await engine.ready(performance.now()+500);
  transports[0].stall=true;
  await expect(engine.analyze(position,performance.now()+55)).rejects.toThrow('UCI deadline');
  expect(transports[0].commands).not.toContain('stop');
  expect(transports[0].terminated).toBe(true);
  await engine.ready(performance.now()+500);
  transports[0].reply('bestmove e2e3');
  expect((await engine.analyze(position,performance.now()+500)).best).toBe('e2e4');
  expect(transports).toHaveLength(2);
  engine.retire();
});
