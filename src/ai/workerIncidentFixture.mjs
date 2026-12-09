import {readFileSync} from 'node:fs';

export function parseIncidentExport(path) {
  const text=readFileSync(path,'utf8').replaceAll('\r\n','\n');
  const mapping=text.split('## Piece Mapping')[1]?.split('## Move History')[0]??'';
  const history=text.split('## Move History')[1]?.split('## AI Search Telemetry')[0]??'';
  const telemetry=text.split('## AI Search Telemetry')[1]?.split('## AI Move Explanations')[0]??'';
  const powers=Object.fromEntries(Array.from(mapping.matchAll(/^(?:White|Black) \| ([A-H][1-8]) \| \w+ \| (\w+)$/gm),
    ([,square,power])=>[square.toLowerCase(),power.toLowerCase()]));
  const moves=Array.from(history.matchAll(/^\d+ \| (?:White|Black) \| [A-H][1-8] \| ([A-H][1-8]) → ([A-H][1-8])(.*)$/gm),
    ([,from,to,event])=>from.toLowerCase()+to.toLowerCase()+(event.match(/Promotion to (\w+)/)?.[1].toLowerCase()??''));
  const decisions=Array.from(telemetry.matchAll(/^(\d+) \| (ERROR_FALLBACK|WORKER_FALLBACK) \| [^\n]+$/gm),([line,ply,source])=>
    [Number(ply),source,Number(line.split(' | ')[8])]);
  const observer=text.match(/^- AI: (White|Black)$/m)?.[1].toLowerCase();
  if(Object.keys(powers).length!==32||!moves.length||!decisions.length||!observer) throw new Error(`Incomplete incident export ${path}`);
  return {observer,powers,moves,decisions};
}

const paths=process.argv.slice(2);
if(paths.length&&process.argv[1]?.endsWith('workerIncidentFixture.mjs')) {
  console.log(JSON.stringify(paths.map(parseIncidentExport)));
}
