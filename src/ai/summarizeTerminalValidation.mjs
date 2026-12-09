import { readFileSync } from 'node:fs';

const files=process.argv.slice(2);
const load=(file)=>JSON.parse(readFileSync(file,'utf8'));
for(const [index,input] of (files.length?files.map(load):['development','holdout'].map(group=>
  load(new URL(`./investigation-data/terminal-validation-${group}.json`,import.meta.url)))).entries()) {
  const positions=input.fixtures.flatMap(fixture=>fixture.cases.map(row=>({...row,id:`${fixture.id}:${row.ply}`})))
    .concat(input.heldOut.filter(row=>row.runs).map(row=>({...row,id:`${row.seed}:${row.plies}`})));
  const rows=positions.flatMap(({id,refereeContext,mateAvailable,runs})=>runs.map(run=>({
    ...run,id,mateAvailable:mateAvailable??refereeContext.mateAvailable,
  })));
  const mean=values=>values.reduce((sum,value)=>sum+value,0)/values.length;
  const round=value=>Number(value.toFixed(2));
  const percentile=(values,share)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*share)-1];
  const summarize=(runs)=>{
    const wall=runs.map(row=>row.wall);
    const validation=runs.filter(row=>row.validation?.status==='complete');
    const mates=runs.filter(row=>row.mateAvailable);
    return {n:runs.length,mates:`${mates.filter(row=>row.referee?.win).length}/${mates.length}`,
      falseImmediate:runs.filter(row=>row.sampledImmediateClaim&&row.referee&&!row.referee.win).length,
      lossCp:round(mean(runs.map(row=>row.referee?.loss??0))),
      loss500:runs.filter(row=>row.referee?.loss>=500).length,
      opponentMate:runs.filter(row=>row.referee?.mateExposure).length,
      depth:round(mean(runs.map(row=>row.depth))),fallback:runs.filter(row=>row.fallback).length,
      cpu:round(mean(runs.map(row=>row.cpu))),heapKiB:round(mean(runs.map(row=>row.heapDelta/1024))),
      p50:round(percentile(wall,0.5)),p95:round(percentile(wall,0.95)),p99:round(percentile(wall,0.99)),
      max:round(Math.max(...wall)),overTarget:runs.filter(row=>row.wall>row.budget).length,
      valid:validation.length,changed:validation.filter(row=>row.validation.incumbent!==row.validation.selected).length,
      interrupted:runs.filter(row=>row.validation?.status==='interrupted').length};
  };
  console.log(files[index]??input.mode, 'skipped', input.heldOut.filter(row=>row.skipped).length);
  console.table(input.budgets.flatMap(budget=>[...new Set(rows.map(row=>row.variant))].map(policy=>({budget,policy,
    ...summarize(rows.filter(row=>row.budget===budget&&row.variant===policy))}))));
  if(input.fixtures.length) console.table(positions.flatMap(({id,runs})=>[...new Set(runs.map(run=>run.variant))].map(policy=>({id,policy,
    ...Object.fromEntries(input.budgets.map(budget=>[budget,runs.filter(row=>row.variant===policy&&row.budget===budget)
      .map(row=>`${row.selected}/${row.referee?.win?'mate':row.referee?.loss}`).join(', ')])),
  }))));
}
