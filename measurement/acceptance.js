import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {experience} from '../desk/service.js';
import {http} from '../desk/http.js';
import {phases,stability,standard,trace,waterfall} from './trace.js';
import {walk} from './journey.js';
import {markdown} from './report.js';

const manifest=JSON.parse(await readFile('dist/manifest.json','utf8'));
const browser=await chromium.launch({args:['--no-sandbox','--disable-dev-shm-usage']});
const featureStages={
  room:'open',trial:'claim',samples:'sample',quiet:'quiet',archive:'signature',comparison:'comparison',timeline:'timeline', 'unit-index':'inventory','unit-detail':'inspection',
};
const requests={
  '/api/room/north':'open',
  '/api/room/north/devices':'open',
  '/api/room/north/sample':'sample',
  '/api/records':'signature',
  '/api/record/north-5':'signature',
  '/api/compare':'comparison',
  '/api/room/north/timeline':'timeline',
  '/api/units':'inventory',
  '/api/unit/iris-east':'inspection',
  '/api/room/north/quiet':'quiet',
  '/api/room/south/quiet':'quiet',
};

function phasesAreCorrect(variant,rows) {
  assert.deepEqual(rows.filter(row=>row.phase==='entry'&&row.path.startsWith('/api/')).map(row=>row.path),['/api/rooms']);
  for(const [path,phase] of Object.entries(requests)) {
    const first=rows.find(row=>row.path===path);
    assert.equal(first?.phase,phase,path);
    assert.equal(first?.status,200,path);
  }
  if(variant==='split') {
    for(const [feature,phase] of Object.entries(featureStages)) {
      const file=manifest.split.find(item=>item.sources.includes('screen/'+feature+'.js'));
      assert.ok(file?.url.startsWith('chunks/'),feature);
      assert.equal(rows.find(row=>row.path==='/'+file.url)?.phase,phase,feature);
    }
  }
}

// 拆包版从打开安静条件到得出下一时段：额外脚本与数据实传不超过 14,000 字节
function quietBudgetEnforced(rows) {
  const quiet=rows.filter(row=>row.phase==='quiet');
  const chunk=quiet.filter(row=>row.category==='script');
  const endpoints=quiet.filter(row=>row.path.endsWith('/quiet'));
  const wire=chunk.concat(endpoints).reduce((sum,row)=>sum+row.wire,0);
  assert.ok(wire<=14000,'安静条件流程实传 '+wire+' 字节，超出 14,000 上限');
  // 不请求未受影响体验位（宽廊）的任何历史
  assert.equal(rows.filter(row=>row.path.includes('/wide')).length,0);
  // 安静条件只读取相邻工位面板，不触碰流水或档案历史
  assert.equal(quiet.filter(row=>row.path.endsWith('/timeline')||row.path.startsWith('/api/records')).length,0);
  return {wire,script:chunk.reduce((sum,row)=>sum+row.wire,0),
    data:endpoints.reduce((sum,row)=>sum+row.wire,0)};
}

async function visit(variant) {
  let tick=0;
  const model=experience(':memory:',()=>new Date(Date.UTC(2026,11,12,9,0,tick++)));
  const server=http(model,resolve('dist',variant));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:standard.viewport,isMobile:true,hasTouch:true,acceptDownloads:true});
  try {
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const lab=await trace(context,page,origin);
    const result=await walk(page,model,lab,origin);
    phasesAreCorrect(variant,result.requests);
    const quietWire=variant==='split'?quietBudgetEnforced(result.requests):null;
    assert.deepEqual(errors,[]);
    for(const metrics of [result.initial,result.end]) assert.equal(metrics.display.viewport,metrics.display.content);
    const layout=stability(result.end.display.layout);
    assert.ok(layout<=.1,'累积布局偏移 '+layout);
    return {buckets:phases(result.requests),waterfall:waterfall(result.requests),layout,
      initial:result.initial,runtime:result.end.values,outcome:result.result,quietWire};
  } finally {
    await context.close();
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    model.close();
  }
}
try {
  const single=await visit('single');
  const split=await visit('split');
  assert.deepEqual(split.outcome,single.outcome);
  assert.ok(split.buckets.entry.script.wire<single.buckets.entry.script.wire*.7);
  const report={chromium:browser.version(),standard,single,split};
  const folder=resolve(process.env.BENCH_REPORT||'dist/report');
  await mkdir(folder,{recursive:true});
  await writeFile(resolve(folder,'traffic.json'),JSON.stringify(report,null,2)+'\n');
  await writeFile(resolve(folder,'comparison.md'),markdown(report));
  for(const [variant,value] of Object.entries({single,split})) {
    console.log(variant,JSON.stringify({startup:value.buckets.entry,phases:value.buckets,layout:value.layout,
      comparison:value.outcome.comparison.rates,records:value.outcome.records.length,requests:value.waterfall.length}));
  }
  console.log('分阶段流量、真实领用冲突、丢失回执、双记录对照均通过');
} finally {
  await browser.close();
}
