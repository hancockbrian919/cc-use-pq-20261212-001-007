import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {desks,units,scenarios,compatibility,demoSignals,suggestions} from '../devices/catalog.js';
import {unitOverview,deviceIndex} from '../devices/inspection.js';
import {bands,classify,compareRuns,observations} from '../trials/analysis.js';
import {heardRanges,interferenceFrom,mergeRanges,nextQuiet,overlaps} from '../devices/quiet.js';
import {experience} from '../desk/service.js';

const north=desks[0];
const south=desks[1];
const wide=desks[2];
const captions=scenarios[0];
const navigation=scenarios[1];
const gestures=scenarios[2];
const iris=units[0];
const drained=units[1];
const sparrow=units[2];
const loop=units[3];
const cobble=units[4];

function fixture(t,path=':memory:') {
  let time=0;
  const model=experience(path,()=>new Date(Date.UTC(2026,11,12,6,0,time++)));
  t.after(()=>model.close());
  return model;
}

function refused(code,fn) {
  assert.throws(fn,error=>{
    assert.equal(error.code,code);
    return true;
  });
}

function operator(model,room) {
  let n=0;
  const run=(kind,fields={})=>model.dispatch(room,kind,room+'-order-'+(++n),
    {revision:model.work(room).revision,...fields});
  return {
    choose:(device,scenario='captions')=>run('choose',{device,scenario}),
    window:(from,through)=>run('window',{from,through}),
    cancel:()=>run('cancel'),
    sign:()=>run('sign'),
  };
}

test('catalog distinguishes physical fit, allowed space, charge, and capability',()=>{
  assert.deepEqual(compatibility(north,iris,captions),{ready:true,reasons:[]});
  assert.deepEqual(compatibility(north,drained,captions).reasons,['电量不足以完成体验']);
  assert.deepEqual(compatibility(north,cobble,captions).reasons,['设备缺少任务能力']);
  assert.deepEqual(compatibility(south,iris,navigation).reasons,['场地不支持']);
  assert.deepEqual(compatibility(wide,sparrow,navigation).reasons,['样机佩戴范围不适配']);
  assert.deepEqual(compatibility(south,loop,gestures),{ready:true,reasons:[]});
  assert.deepEqual(compatibility(north,iris,captions,false).reasons,['样机正在另一体验位使用']);
  assert.deepEqual(compatibility(north,loop,captions).reasons,['设备缺少任务能力']);
  assert.deepEqual(compatibility(wide,drained,captions).reasons,['场地不支持','电量不足以完成体验']);
});

test('station suggestions list reasons and do not hide an occupied unit',()=>{
  const free=suggestions(north,captions,new Set());
  assert.equal(free.length,units.length);
  assert.deepEqual(free.filter(row=>row.ready).map(row=>row.id),['iris-east','sparrow']);
  const occupied=suggestions(north,captions,new Set(['iris-east','cobble']));
  assert.deepEqual(occupied.filter(row=>row.ready).map(row=>row.id),['sparrow']);
  const irisView=occupied.find(row=>row.id==='iris-east');
  assert.equal(irisView.firmware,'2.1');
  assert.equal(irisView.charge,68);
  assert.deepEqual(irisView.reasons,['样机正在另一体验位使用']);
  const cobbleView=occupied.find(row=>row.id==='cobble');
  assert.deepEqual(cobbleView.reasons,['设备缺少任务能力','样机正在另一体验位使用']);
  assert.equal(free.find(row=>row.id==='iris-east').ready,true);
});

test('synthetic clock and identities align signals without erasing device lag',()=>{
  const first=demoSignals(captions,iris);
  const second=demoSignals(captions,sparrow);
  assert.deepEqual(first.map(row=>row.id),second.map(row=>row.id));
  assert.deepEqual(first.map(row=>row.second),[2,5,8,12,17,21]);
  assert.deepEqual(first.map(row=>row.registered),second.map(row=>row.registered));
  for (let i=0;i<first.length;i++) {
    assert.equal(second[i].response-first[i].response,128);
    assert.equal(first[i].quality-second[i].quality,5);
  }
  assert.equal(demoSignals(navigation,iris).at(-1).second,17);
  assert.equal(demoSignals(gestures,loop)[0].response,135);
});

test('class assignment handles inclusive thresholds and prioritizes missed events',()=>{
  const exactly={registered:true,quality:75,response:850};
  assert.equal(classify(exactly,captions),'valid');
  assert.equal(classify({...exactly,quality:74},captions),'quality');
  assert.equal(classify({...exactly,response:851},captions),'late');
  assert.equal(classify({...exactly,registered:false},captions),'missed');
  assert.equal(classify({registered:false,quality:0,response:999},captions),'missed');
  assert.equal(classify({registered:true,quality:0,response:999},captions),'quality');
  assert.equal(classify({registered:true,quality:80,response:621},navigation),'late');
});

test('sample windows are half-open and statistics ignore rejected records',()=>{
  const entire=observations(captions,iris,{from:0,through:24});
  const segment=observations(captions,iris,{from:5,through:17});
  const empty=observations(captions,iris,{from:22,through:24});
  assert.equal(entire.coverage,100);
  assert.equal(entire.successRate,66.7);
  assert.equal(entire.medianLatency,530);
  assert.equal(entire.minQuality,79);
  assert.equal(entire.sufficient,true);
  assert.deepEqual(entire.counts,{valid:4,missed:1,quality:1,late:0,cross:0});
  assert.deepEqual(segment.included.map(row=>row.second),[5,8,12]);
  assert.equal(segment.coverage,50);
  assert.equal(segment.sufficient,false);
  assert.equal(segment.medianLatency,620);
  assert.equal(empty.sufficient,false);
  assert.equal(empty.considered,0);
  assert.equal(empty.successRate,null);
  assert.equal(empty.minQuality,null);
  assert.equal(empty.medianLatency,null);
});

test('timeline bands include quiet intervals with no samples and retain exact boundaries',()=>{
  const result=observations(captions,iris,{from:7,through:22});
  const byTime=bands(captions,result);
  assert.deepEqual(byTime.map(row=>[row.from,row.through]),[[7,8],[8,16],[16,22]]);
  assert.deepEqual(byTime.map(row=>row.considered),[0,2,2]);
  assert.deepEqual(byTime.map(row=>row.valid),[0,2,1]);
  assert.deepEqual(byTime.map(row=>row.medianLatency),[null,620,540]);
  assert.equal(byTime.reduce((total,row)=>total+row.considered,0),result.considered);
  assert.equal(byTime.reduce((total,row)=>total+row.valid,0),result.counts.valid);
});

test('inspection distinguishes physical compatibility from actual room occupancy',()=>{
  const before=unitOverview([]);
  const free=before.find(row=>row.id==='iris-east');
  assert.deepEqual(free.counters,{supported:4,total:6,available:4});
  assert.equal(free.holder,null);
  const after=unitOverview([{id:'north',state:'held',device:'iris-east'}]);
  const borrowed=after.find(row=>row.id==='iris-east');
  assert.deepEqual(borrowed.holder,{id:'north',name:north.title});
  assert.deepEqual(borrowed.counters,{supported:4,total:6,available:2});
  const check=borrowed.stations.find(row=>row.id==='south').checks.find(row=>row.id==='captions');
  assert.equal(check.support,true);
  assert.equal(check.available,false);
  assert.deepEqual(check.reasons,[]);
  assert.deepEqual(deviceIndex(after,'held').map(row=>row.id),['iris-east']);
  assert.equal(deviceIndex(after,'ready').some(row=>row.id==='iris-east'),false);
  assert.equal(deviceIndex(after,'all').some(row=>row.stations),false);
  assert.equal(deviceIndex(after,'invalid'),null);
});

test('workspace summaries avoid evidence payload until requested',t=>{
  const model=fixture(t);
  assert.deepEqual(model.rooms().map(row=>row.state),['idle','idle','idle']);
  assert.equal(model.rooms().some(row=>Object.hasOwn(row,'scenarios')),false);
  assert.equal(model.rooms().some(row=>Object.hasOwn(row,'window')),false);
  const choices=model.work('south').scenarios;
  assert.deepEqual(choices.map(row=>[row.id,row.supported]),
    [['captions',true],['navigation',false],['gestures',true]]);
  assert.equal(model.work('north').window,null);
  assert.deepEqual(model.timeline('north'),[]);
  assert.deepEqual(model.records(),[]);
  assert.equal(model.inventory('all').length,5);
  refused('filter',()=>model.inventory('bad'));
  refused('unit',()=>model.inspect('bad'));
  refused('desk',()=>model.work('bad'));
});

test('incompatible replacement does not release currently held unit',t=>{
  const model=fixture(t);
  const first=operator(model,'north');
  first.choose('iris-east');
  const original=model.work('north');
  refused('compatibility',()=>first.choose('iris-west'));
  refused('compatibility',()=>first.choose('sparrow','gestures'));
  refused('unit',()=>first.choose('unknown'));
  refused('scenario',()=>first.choose('iris-east','unknown'));
  assert.deepEqual(model.work('north'),original);
  assert.equal(model.timeline('north').length,1);
  assert.equal(model.inspect('iris-east').holder.id,'north');
  assert.equal(model.devices('south','captions').find(row=>row.id==='iris-east').ready,false);
});

test('selection replacement releases old unit and resets range under one revision',t=>{
  const model=fixture(t);
  const first=operator(model,'south');
  first.choose('iris-east');
  first.window(1,19);
  assert.deepEqual(model.work('south').window,{from:1,through:19});
  first.choose('loop','gestures');
  const work=model.work('south');
  assert.equal(work.revision,3);
  assert.equal(work.device,'loop');
  assert.equal(work.scenario,'gestures');
  assert.deepEqual(work.window,{from:0,through:22});
  assert.equal(model.inspect('iris-east').holder,null);
  assert.equal(model.inspect('loop').holder.id,'south');
  assert.equal(model.timeline('south').at(-1).old,'iris-east');
  assert.equal(model.timeline('south').at(-1).device,'loop');
});

test('releasing a unit lets another station reserve it without a fabricated record',t=>{
  const model=fixture(t);
  const first=operator(model,'north');
  const next=operator(model,'south');
  first.choose('iris-east');
  refused('compatibility',()=>next.choose('iris-east'));
  assert.equal(model.work('south').revision,0);
  assert.equal(model.timeline('south').length,0);
  const cancelled=first.cancel();
  assert.equal(cancelled.revision,2);
  assert.equal(cancelled.state,'idle');
  assert.equal(cancelled.record,null);
  assert.equal(model.work('north').device,null);
  assert.equal(model.work('north').window,null);
  next.choose('iris-east');
  assert.equal(model.inspect('iris-east').holder.id,'south');
  assert.equal(model.records().length,0);
  refused('idle',()=>first.cancel());
});

test('preview leaves current evidence unchanged and rejects invalid ranges',t=>{
  const model=fixture(t);
  const op=operator(model,'north');
  refused('idle',()=>model.sample('north',{from:0,through:5}));
  refused('idle',()=>op.window(0,5));
  op.choose('iris-east');
  const before=model.work('north');
  const ranges=[
    {from:-1,through:7},
    {from:4,through:4},
    {from:7,through:4},
    {from:1.1,through:16},
    {from:0,through:25},
    {from:'0',through:24},
    {through:9},
  ];
  for (const input of ranges) {
    refused('window',()=>model.sample('north',input));
    refused('window',()=>op.window(input.from,input.through));
  }
  assert.equal(model.sample('north',{from:0,through:5}).considered,1);
  assert.equal(model.sample('north',{from:0,through:24}).sufficient,true);
  assert.deepEqual(model.work('north'),before);
  assert.equal(model.timeline('north').length,1);
});

test('short sample cannot be signed and does not release unit',t=>{
  const model=fixture(t);
  const op=operator(model,'north');
  op.choose('iris-east');
  op.window(1,5);
  const failed=model.work('north');
  assert.equal(model.sample('north',{from:1,through:5}).sufficient,false);
  refused('insufficient',()=>op.sign());
  assert.deepEqual(model.work('north'),failed);
  assert.equal(model.inspect('iris-east').holder.id,'north');
  assert.deepEqual(model.records(),[]);
  op.window(0,24);
  const signed=op.sign();
  assert.equal(signed.record,'north-4');
  assert.equal(model.inspect('iris-east').holder,null);
  assert.equal(model.work('north').lastCode,signed.record);
  assert.equal(model.timeline('north').length,4);
});

test('signing captures unit identity and prior record survives new uses',t=>{
  const model=fixture(t);
  const op=operator(model,'north');
  op.choose('iris-east');
  const signed=op.sign();
  const first=model.signed(signed.record);
  assert.equal(first.code,'north-2');
  assert.equal(first.firmware,'2.1');
  assert.equal(first.serial,'I-201');
  assert.equal(first.at,'2026-12-12T06:00:01.000Z');
  assert.deepEqual(first.window,{from:0,through:24});
  assert.equal(first.summary.included.length,6);
  assert.equal(first.summary.bands.length,3);
  const printed=model.printable(first.code);
  assert.ok(printed.includes('序列号 I-201'));
  assert.ok(printed.includes('采样范围 0 至 24 秒'));
  assert.ok(printed.includes('S4\t12\t720\t81\tvalid'));
  op.choose('sparrow','navigation');
  const later=op.sign();
  assert.equal(later.record,'north-4');
  assert.equal(model.signed(later.record).scenario,'navigation');
  assert.deepEqual(model.signed(first.code),first);
  assert.equal(model.printable(first.code),printed);
  assert.equal(model.records()[0].code,first.code);
  assert.equal(Object.hasOwn(model.records()[0],'summary'),false);
  refused('record',()=>model.signed('north-1'));
});

test('same task and window supports sample-by-sample comparison in either direction',t=>{
  const model=fixture(t);
  const left=operator(model,'north');
  const right=operator(model,'south');
  left.choose('iris-east');
  right.choose('sparrow');
  const a=left.sign().record;
  const b=right.sign().record;
  const result=model.comparison(a,b);
  assert.equal(result.comparable,true);
  assert.equal(result.outcome,'left');
  assert.equal(result.common,6);
  assert.equal(result.numberOfSharedSuccesses,3);
  assert.deepEqual(result.rates,{left:66.7,right:50});
  assert.deepEqual(result.latency,{left:530,right:648});
  assert.equal(result.rows[0].lagDifference,128);
  assert.equal(result.rows[1].lagDifference,null);
  assert.equal(result.rows[5].right,'quality');
  const reverse=model.comparison(b,a);
  assert.equal(reverse.outcome,'right');
  assert.equal(reverse.rows[0].lagDifference,-128);
});

test('comparison requires identical windows and task; separate equivalent runs can tie',t=>{
  const model=fixture(t);
  const north=operator(model,'north');
  const south=operator(model,'south');
  north.choose('iris-east');
  const original=north.sign().record;
  south.choose('iris-east');
  south.window(1,24);
  const altered=south.sign().record;
  north.choose('iris-east','navigation');
  const other=north.sign().record;
  north.choose('iris-east');
  const repeated=north.sign().record;
  assert.equal(model.comparison(original,altered).comparable,false);
  assert.equal(model.comparison(original,other).comparable,false);
  assert.equal(model.comparison(original,repeated).outcome,'tie');
  refused('same_record',()=>model.comparison(original,original));
  refused('record',()=>model.comparison(original,'south-1'));
});

test('insufficient evidence never receives a winner in lower-level diagnostic comparison',()=>{
  const window={from:0,through:9};
  const sample=device=>({scenario:'captions',window,summary:observations(captions,device,window)});
  const result=compareRuns(sample(iris),sample(sparrow));
  assert.equal(result.comparable,true);
  assert.equal(result.common,3);
  assert.equal(result.outcome,'insufficient');
  assert.equal(result.numberOfSharedSuccesses,2);
});

test('old receipts replay after a newer operation but different signatures fail',t=>{
  const model=fixture(t);
  const original={device:'iris-east',scenario:'captions',revision:0};
  const begin=model.dispatch('north','choose','same-order',original);
  const stop=model.dispatch('north','cancel','other-order',{revision:1});
  const repeated=model.dispatch('north','choose','same-order',{revision:0,scenario:'captions',device:'iris-east'});
  assert.deepEqual(repeated,{...begin,reused:true});
  assert.equal(stop.revision,2);
  assert.equal(model.work('north').state,'idle');
  assert.equal(model.timeline('north').length,2);
  refused('different_order',()=>model.dispatch('north','choose','same-order',{...original,device:'sparrow'}));
  refused('different_order',()=>model.dispatch('south','choose','same-order',original));
  refused('stale',()=>model.dispatch('north','choose','fresh-order',original));
  assert.equal(model.work('north').revision,2);
  assert.equal(model.inspect('iris-east').holder,null);
});

test('revision checks and receipt survive a reopen on the native SQLite database',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'bench-reopen-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,'bench.sqlite');
  const first=experience(path);
  const input={device:'iris-east',scenario:'captions',revision:0};
  const begin=first.dispatch('north','choose','persist-choose',input);
  const original=first.work('north');
  first.close();

  const second=experience(path);
  try {
    assert.deepEqual(second.work('north'),original);
    assert.deepEqual(second.dispatch('north','choose','persist-choose',input),{...begin,reused:true});
    refused('stale',()=>second.dispatch('north','sign','persist-sign',{revision:0}));
    assert.equal(second.records().length,0);
    const signed=second.dispatch('north','sign','persist-sign',{revision:1});
    assert.equal(signed.record,'north-2');
    assert.equal(second.timeline('north').length,2);
  } finally {second.close();}

  const last=fixture(t,path);
  assert.equal(last.work('north').state,'idle');
  assert.equal(last.signed('north-2').summary.counts.valid,4);
  assert.equal(last.inspect('iris-east').holder,null);
  assert.equal(last.dispatch('north','sign','persist-sign',{revision:1}).record,'north-2');
  assert.equal(last.records().length,1);
});

test('quiet windows stay disjoint: parallel grants and conflict arbitration',t=>{
  const model=fixture(t);
  const north=operator(model,'north');
  const south=operator(model,'south');
  north.choose('iris-east');
  south.choose('sparrow');
  // 两段互不重叠的安静时段可并行签发
  const first=model.dispatch('north','quiet','north-quiet-1',{revision:1,from:0,through:12});
  assert.equal(first.quiet.granted,true);
  assert.deepEqual(first.quiet.window,{from:0,through:12});
  assert.equal(model.work('north').quiet.from,0);
  const second=model.dispatch('south','quiet','south-quiet-1',{revision:1,from:12,through:24});
  assert.equal(second.quiet.granted,true);
  // 同一安静时段不能同时承诺给互相干扰的两场
  const clash=model.dispatch('south','quiet','south-quiet-2',{revision:2,from:6,through:18});
  assert.equal(clash.quiet.granted,false);
  assert.deepEqual(clash.quiet.holders.map(row=>row.id),['north']);
  assert.deepEqual(clash.quiet.interference,[{from:6,through:12}]);
  assert.deepEqual(clash.quiet.heard,[{from:12,through:18}]);
  assert.deepEqual(clash.quiet.window,{from:12,through:24});
  // 被拒后南桌自身安静时段未被改写，版次仍推进且互扰已登记
  assert.deepEqual(model.work('south').quiet,{from:12,through:24});
  assert.deepEqual(model.work('south').interference,[{from:6,through:12}]);
  // 回执可凭原操作号重取且不会重复登记互扰
  const replay=model.dispatch('south','quiet','south-quiet-2',{revision:2,from:6,through:18});
  assert.equal(replay.reused,true);
  assert.deepEqual(model.work('south').interference,[{from:6,through:12}]);
});

test('next available slot skips neighbor reservations and never reads unaffected stations',()=>{
  const groups=[
    {id:'north',quiet:{from:2,through:8}},
    {id:'south',quiet:{from:10,through:16}},
    {id:'wide',quiet:{from:3,through:20}},
  ];
  // 南桌只与北窗相邻：宽廊的预约对它不可见，也不参与推荐计算
  assert.deepEqual(nextQuiet('south',{from:0,through:4},groups,24),{from:8,through:12});
  assert.deepEqual(nextQuiet('south',{from:0,through:2},groups,24),{from:0,through:2});
  assert.deepEqual(interferenceFrom('south',{from:4,through:14},groups),[{from:4,through:8}]);
  // 宽廊没有相邻工位：任何安静时段都可立即开始，且不读取别的体验位历史
  assert.deepEqual(nextQuiet('wide',{from:0,through:4},groups,24),{from:0,through:4});
  assert.deepEqual(interferenceFrom('wide',{from:4,through:14},groups),[]);
  assert.deepEqual(mergeRanges([{from:1,through:4},{from:4,through:9},{from:12,through:13}]),
    [{from:1,through:9},{from:12,through:13}]);
  assert.equal(overlaps({from:0,through:5},{from:5,through:9}),false);
  assert.equal(overlaps({from:0,through:6},{from:5,through:9}),true);
});

test('cross interference marks samples but is never counted as a device miss',t=>{
  const model=fixture(t);
  const north=operator(model,'north');
  const south=operator(model,'south');
  north.choose('iris-east');
  south.choose('sparrow');
  model.dispatch('north','quiet','north-block-order',{revision:1,from:0,through:14});
  // 南桌先按时开始在不互扰的时段，独立完成的片段保留
  model.dispatch('south','quiet','south-clear-order',{revision:1,from:14,through:24});
  // 再申请一段与北窗重叠的时段：冲突被拒，但互扰片段被登记
  const clash=model.dispatch('south','quiet','south-late-order',{revision:2,from:8,through:20});
  assert.equal(clash.quiet.granted,false);
  assert.equal(model.work('south').revision,3);
  const southWork=model.work('south');
  assert.deepEqual(southWork.interference,[{from:8,through:14}]);
  const preview=model.sample('south',{from:0,through:24});
  assert.deepEqual(preview.included.filter(row=>row.result==='cross').map(row=>row.id),['S3','S4']);
  assert.equal(preview.counts.cross,2);
  assert.equal(preview.counts.missed,1);
  // 互扰样本既不算有效也不算漏报；样机本身只产生 1 个有效响应，门槛不被串音凑够
  assert.equal(preview.sufficient,false);
  refused('insufficient',()=>south.sign());
  // 北窗样机在同一时段的无响应仍如实记为漏报，不被互扰掩盖
  const northPreview=model.sample('north',{from:0,through:24});
  assert.equal(northPreview.counts.cross,0);
  assert.equal(northPreview.counts.missed,1);
  assert.equal(northPreview.sufficient,true);
  const record=model.signed(north.sign().record);
  assert.deepEqual(record.heard,[{from:0,through:24}]);
  assert.deepEqual(record.interference,[]);
  const text=model.printable(record.code);
  assert.ok(text.includes('互扰片段 无'));
  assert.ok(text.includes('实际听清范围 0–24 秒'));
});

test('quiet action refuses non-quiet tasks and idle desks, and only exposes neighbors',t=>{
  const model=fixture(t);
  const south=operator(model,'south');
  refused('idle',()=>model.dispatch('south','quiet','early-quiet-order',{revision:0,from:0,through:10}));
  south.choose('loop','gestures');
  refused('quiet_task',()=>model.dispatch('south','quiet','gesture-quiet-order',{revision:1,from:0,through:10}));
  const board=model.quietBoard('south');
  assert.deepEqual(board.neighbors,[]);
  assert.equal(board.quiet,null);
  // 宽廊没有相邻工位，安静面板不返回未受影响工位的任何数据
  assert.deepEqual(model.quietBoard('wide'),{quiet:null,interference:[],neighbors:[]});
});

test('two stations start on time with disjoint slots, then a delayed start collides',t=>{
  const model=fixture(t);
  const north=operator(model,'north');
  const south=operator(model,'south');
  north.choose('iris-east');
  south.choose('sparrow');
  // 各给一台合适样机，同时开始、错峰并行
  model.dispatch('north','quiet','on-time-north-order',{revision:1,from:0,through:12});
  model.dispatch('south','quiet','on-time-south-order',{revision:1,from:12,through:24});
  const board=model.quietBoard('south');
  assert.deepEqual(board.neighbors,[{id:'north',title:desks[0].title,window:{from:0,through:12}}]);
  // 南桌延后重新安排，撞上北窗时段
  const delayed=model.dispatch('south','quiet','delayed-south-order',{revision:2,from:6,through:18});
  assert.equal(delayed.quiet.granted,false);
  assert.equal(delayed.revision,3);
  assert.deepEqual(delayed.quiet.interference,[{from:6,through:12}]);
  assert.deepEqual(delayed.quiet.heard,[{from:12,through:18}]);
  // 推荐下一时段，确认后两场继续错峰
  const follow=model.dispatch('south','quiet','follow-south-order',
    {revision:3,from:delayed.quiet.window.from,through:delayed.quiet.window.through});
  assert.equal(follow.quiet.granted,true);
  assert.equal(follow.revision,4);
  assert.deepEqual(follow.quiet.window,{from:12,through:24});
  // 已登记的互扰片段保留，实际听清范围按采样窗口扣除串音
  assert.deepEqual(model.work('south').interference,[{from:6,through:12}]);
  // 北窗记录不含串音，按实际听清范围完整签发
  const northRecord=model.signed(north.sign().record);
  assert.deepEqual(northRecord.interference,[]);
  assert.deepEqual(northRecord.heard,[{from:0,through:24}]);
  // 南桌互扰片段 6–12 内的样本记为 cross（半开区间不含第 12 秒），样机自身的漏报 S5 仍保留为 missed
  const southView=model.sample('south',{from:0,through:24});
  assert.deepEqual(southView.included.filter(row=>row.result==='cross').map(row=>row.id),['S3']);
  assert.equal(southView.counts.cross,1);
  assert.equal(southView.counts.missed,1);
});

test('signed record keeps heard ranges and interference notes through comparison',t=>{
  const model=fixture(t);
  const north=operator(model,'north');
  const south=operator(model,'south');
  north.choose('iris-east');
  south.choose('sparrow');
  // 按时开始的两段互不重叠
  model.dispatch('north','quiet','cmp-north-order',{revision:1,from:0,through:12});
  model.dispatch('south','quiet','cmp-south-order',{revision:1,from:20,through:24});
  // 南桌一次延后申请只与北窗短暂重叠，仅 S3 落入互扰片段，仍满足签发门槛
  const clash=model.dispatch('south','quiet','cmp-clash-order',{revision:2,from:6,through:10});
  assert.equal(clash.quiet.granted,false);
  assert.deepEqual(model.work('south').interference,[{from:6,through:10}]);
  assert.equal(model.sample('south',{from:0,through:24}).sufficient,true);
  const southRecord=model.signed(south.sign().record);
  assert.equal(southRecord.summary.counts.cross,1);
  assert.equal(southRecord.summary.counts.missed,1);
  assert.deepEqual(southRecord.heard,[{from:0,through:6},{from:10,through:24}]);
  const northRecord=model.signed(north.sign().record);
  const comparison=model.comparison(northRecord.code,southRecord.code);
  assert.equal(comparison.comparable,true);
  assert.deepEqual(comparison.left.heard,[{from:0,through:24}]);
  assert.deepEqual(comparison.right.heard,[{from:0,through:6},{from:10,through:24}]);
  assert.deepEqual(comparison.right.interference,[{from:6,through:10}]);
  assert.equal(comparison.rows.find(row=>row.id==='S3').right,'cross');
});

test('heard ranges subtract interference and keep window without interference intact',()=>{
  assert.deepEqual(heardRanges({from:0,through:24},[{from:8,through:14}]),
    [{from:0,through:8},{from:14,through:24}]);
  assert.deepEqual(heardRanges({from:0,through:24},[]),[{from:0,through:24}]);
  assert.deepEqual(heardRanges({from:2,through:10},[{from:0,through:4}]),[{from:4,through:10}]);
  assert.deepEqual(heardRanges({from:0,through:6},[{from:0,through:6}]),[]);
});

test('classify prioritizes cross interference over device-level misses',()=>{
  const missed={registered:false,quality:40,response:999,second:5};
  assert.equal(classify(missed,captions,[{from:4,through:6}]),'cross');
  assert.equal(classify({...missed,second:7},captions,[{from:4,through:6}]),'missed');
  const valid={registered:true,quality:90,response:300,second:5};
  assert.equal(classify(valid,captions,[{from:4,through:6}]),'cross');
  assert.equal(classify(valid,captions,[]),'valid');
});
