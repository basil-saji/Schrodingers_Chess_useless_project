import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root=new URL('../../',import.meta.url);
const sourceFiles=['src/game/engine.ts','src/ai/ai.worker.ts','src/ai/buildIdentity.ts','src/ai/beliefMemory.ts','src/ai/jointBelief.ts','src/ai/threatBelief.ts','src/ai/workerProtocol.ts','src/ai/browserWorker.ts',
  'src/ai/stockfish/position.ts','src/ai/stockfish/search.ts','src/ai/stockfish/uci.ts',
  'src/ai/stockfish/vendor/stockfish-19-schrodinger.js','src/ai/stockfish/vendor/stockfish-19-schrodinger.wasm'];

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
    stockfishLicense:read('src/ai/stockfish/vendor/Copying.txt').toString('utf8'),
    stockfishSource:read('src/ai/stockfish/vendor/SOURCE.md').toString('utf8'),
    stockfishArchive:read('src/ai/stockfish/vendor/stockfish-js-19.0.1-source.tar.gz'),
    stockfishPatch:read('src/ai/stockfish/variant/sf19-schrodinger.patch'),
    stockfishBuild:read('src/ai/stockfish/variant/build.sh'),
    stockfishBuildLock:read('src/ai/stockfish/variant/stockfish-js.package-lock.json'),
    stockfishNetwork:read('src/ai/stockfish/vendor/nn-61e7af4bb97d.nnue'),
    sources:sourceFiles.map(path=>fileURLToPath(new URL(path,root)).replaceAll('\\','/')),
  };
}
