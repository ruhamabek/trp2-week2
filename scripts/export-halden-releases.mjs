import fs from 'node:fs';
import path from 'node:path';
const root=process.env.SIMHOURS_WORKDIR || '.workdir';
const run='01a28029-0f79-715a-9c8f-85d1fb6fc346';
const records=fs.readFileSync(path.join(root,'traces',run+'.jsonl'),'utf8')
  .trim().split('\n').map(line=>JSON.parse(line))
  .filter(r=>r.run===run && r.event==='release' && r.tool==='live' && r.args.mode==='halden')
  .map(({at,run,event,tool,kind,order_id,args})=>({at,run,event,tool,kind,order_id,version:args.version}));
if(records.length!==2) throw Error('Review release trace before replacing the extract');
fs.writeFileSync('verification/halden/live/releases.jsonl',records.map(r=>JSON.stringify(r)).join('\n')+'\n');
