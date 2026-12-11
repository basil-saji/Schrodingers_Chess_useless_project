import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root=new URL('../../',import.meta.url);
const sourceFiles=['src/game/engine.ts','src/ai/ai.worker.ts','src/ai/buildIdentity.ts','src/ai/beliefMemory.ts','src/ai/jointBelief.ts','src/ai/threatBelief.ts','src/ai/workerProtocol.ts','src/ai/browserWorker.ts'];
const fairyRoot='src/ai/fairy/';
sourceFiles.push(...['position.ts','search.ts','uci.ts','vendor/fairy-schrodinger.js','vendor/fairy-schrodinger.wasm']
  .map(path=>fairyRoot+path));
const correspondingSource=['vendor/Copying.txt','vendor/SOURCE.md','vendor/fairy-stockfish-wasm-source.tar.gz',
  'variant/build.sh','variant/schrodinger.patch','variant/schrodinger.ini','variant/preamble.js','variant/worker-post.js'];

export function buildProvenance() {
  const read=path=>readFileSync(new URL(path,root));
  const hash=(...parts)=>{
    const digest=createHash('sha256');
    for(const part of parts) digest.update(part);
    return digest.digest('hex').slice(0,16);
  };
  let commit='unknown',workingTree='unknown';
  try {
    const run=args=>execFileSync('git',args,{cwd:fileURLToPath(root),encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    commit=run(['rev-parse','HEAD']);
    workingTree=run(['status','--porcelain'])?'dirty':'clean';
  } catch {
    // Source fingerprints remain available when building without a Git checkout.
  }
  const [engine,worker,identity,...inference]=sourceFiles.map(read);
  return {
    identity:{
      version:String(JSON.parse(read('package.json').toString()).version),
      commit,workingTree,engine:hash(engine,...inference),worker:hash(worker,identity,engine,...inference),
    },
    branch:process.env.VERCEL_GIT_COMMIT_REF??null,
    fairySource:correspondingSource.map(path=>({name:path.split('/').at(-1),bytes:read(fairyRoot+path)})),
    sources:sourceFiles.map(path=>fileURLToPath(new URL(path,root)).replaceAll('\\','/')),
  };
}
