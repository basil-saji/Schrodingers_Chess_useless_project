import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {posix} from 'node:path';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const entry = 'src/game/engine.ts';
const read = (path, ref) => ref === 'working' ? readFileSync(new URL(path, root), 'utf8')
  : execFileSync('git', ['show', `${ref}:${path}`], {cwd: root, encoding: 'utf8'});

/** Loads the exact source revision, including its local inference modules. */
export function loadEngineSource(source, ref = 'working') {
  const urls = new Map();
  const compile = (path, text) => {
    const javascript = ts.transpileModule(text, {compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    }}).outputText.replace(/\bfrom (['"])(\.\.?\/[^'"]+)\1/g, (_, quote, relative) => {
      const dependency = posix.join(posix.dirname(path), relative) + '.ts';
      if (!urls.has(dependency)) urls.set(dependency, compile(dependency, read(dependency, ref)));
      return `from ${quote}${urls.get(dependency)}${quote}`;
    });
    return 'data:text/javascript;base64,' + Buffer.from(javascript).toString('base64');
  };
  return import(compile(entry, source));
}
