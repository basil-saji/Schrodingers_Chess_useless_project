import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root=new URL('../../',import.meta.url);
const sourceFiles=['src/game/engine.ts','src/ai/ai.worker.ts','src/ai/buildIdentity.ts','src/ai/beliefMemory.ts','src/ai/jointBelief.ts','src/ai/threatBelief.ts','src/ai/workerProtocol.ts','src/ai/browserWorker.ts'];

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
    sources:sourceFiles.map(path=>fileURLToPath(new URL(path,root)).replaceAll('\\','/')),
  };
}
