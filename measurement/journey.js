import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function walk(page, model, lab, origin) {
  const find=selector=>page.locator(selector);
  const wait=selector=>find(selector).waitFor({state:'visible'});
  const click=selector=>find(selector).click();
  const phase=(name)=>lab.boundary(name);
  const desk=id=>click('[data-open="'+id+'"]');
  async function revision(id,current) {
    await wait('[data-room="'+id+'"][data-revision="'+current+'"]');
    assert.equal(model.work(id).revision,current);
  }
  async function preview(ok) {
    await click('[data-sample]');
    await wait('[data-evidence="'+ok+'"]');
  }
  async function requestQuiet(from,through) {
    await find('[name="quiet-from"]').fill(String(from));
    await find('[name="quiet-through"]').fill(String(through));
    await click('[data-quiet-apply]');
  }

  await page.goto(origin);
  await wait('[data-open="north"]');
  await page.waitForLoadState('networkidle');
  const initial=await lab.metrics();
  phase('open');
  await desk('north');
  await wait('[data-fit="iris-east"]');
  assert.equal(await find('[data-device="iris-west"]').isDisabled(),true);
  assert.equal(await find('[data-device="cobble"]').isDisabled(),true);

  phase('claim');
  const endpoint=origin+'/api/room/north/choose';
  let calls=0;
  await page.route(endpoint,async route=>{
    if(calls++) return route.continue();
    const original=await route.fetch();
    assert.equal(original.status(),201);
    await route.abort('failed');
  });
  await click('[data-device="iris-east"]');
  await page.getByText('办理回执暂未收到。').waitFor();
  assert.equal(model.work('north').revision,1);
  await page.getByRole('button',{name:'重新确认'}).click();
  await wait('[data-trial]');
  await page.getByText('已取回原回执。').waitFor();
  await page.unroute(endpoint);
  assert.equal(model.timeline('north').length,1);

  phase('contention');
  await desk('south');
  await wait('[data-fit="iris-east"]');
  assert.ok((await find('[data-fit="iris-east"]').textContent()).includes('另一体验位'));
  assert.equal(await find('[data-device="iris-east"]').isDisabled(),true);

  phase('quiet');
  // 先给两个体验位各一台合适样机
  await click('[data-device="sparrow"]');
  await revision('south',1);
  // 北窗按时开始，申请前半段安静时段
  await desk('north');
  await wait('[data-trial]');
  await click('[data-quiet-open]');
  await wait('[data-quiet]');
  await requestQuiet(0,12);
  await wait('[data-quiet-grant]');
  assert.deepEqual(model.work('north').quiet,{from:0,through:12});
  // 南桌按时开始，申请相反时段，两场并行互不干扰
  await desk('south');
  await wait('[data-trial]');
  await click('[data-quiet-open]');
  await wait('[data-quiet]');
  await requestQuiet(12,24);
  await wait('[data-quiet-grant]');
  assert.deepEqual(model.work('south').quiet,{from:12,through:24});
  // 一方延后后撞上另一方：南桌改申请 6–18，与北窗 0–12 重叠
  await requestQuiet(6,18);
  await wait('[data-quiet-conflict]');
  assert.deepEqual(model.work('south').interference,[{from:6,through:12}]);
  await wait('[data-quiet-cross]');
  // 同一安静时段没有被承诺给两场，系统给出可继续的下一时段
  assert.deepEqual(model.work('north').quiet,{from:0,through:12});
  await wait('[data-quiet-next]');
  await click('[data-quiet-next]');
  await wait('[data-quiet-grant]');
  assert.deepEqual(model.work('south').quiet,{from:12,through:24});
  // 互扰片段已登记：样机自身漏报与环境串音在模型层面分别归类
  const southPreview=model.sample('south',{from:0,through:24});
  assert.equal(southPreview.counts.cross,1);
  assert.equal(southPreview.counts.missed,1);
  await desk('north');
  await wait('[data-trial]');

  phase('sample');
  // 界面上互扰样本明确标为环境互扰，不与样机无响应混在一起
  await desk('south');
  await wait('[data-trial]');
  await click('[data-sample]');
  await wait('[data-result="cross"]');
  await desk('north');
  await wait('[data-trial]');
  await find('[name="through"]').fill('5');
  await preview(false);
  assert.equal(await find('[data-sign]').isDisabled(),true);
  assert.equal(model.work('north').revision,2);
  await click('[data-window]');
  await revision('north',3);
  await preview(false);
  await find('[name="through"]').fill('24');
  await click('[data-window]');
  await revision('north',4);
  await preview(true);
  assert.equal(await find('[data-sign]').isEnabled(),true);
  phase('signature');
  await click('[data-sign]');
  await wait('[data-record="north-5"]');
  assert.equal(model.work('north').state,'idle');
  const northRecord=model.signed('north-5');
  assert.equal(northRecord.summary.counts.valid,4);
  assert.deepEqual(northRecord.heard,[{from:0,through:24}]);
  assert.deepEqual(northRecord.interference,[]);
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('下载体验记录').click()]);
  const slip=await readFile(await download.path(),'utf8');
  assert.ok(slip.includes('序列号 I-201'));
  assert.ok(slip.includes('实际听清范围 0–24 秒'));

  phase('repeat');
  await desk('south');
  await wait('[data-trial]');
  // 归还后重新领用样机，互扰下场仍可有效办理，独立完成的片段保留
  await click('[data-cancel]');
  await revision('south',5);
  await click('[data-device="sparrow"]');
  await revision('south',6);
  await preview(true);
  await click('[data-sign]');
  await wait('[data-record="south-7"]');
  phase('comparison');
  await click('[data-compare]');
  await wait('[data-outcome="left"]');
  const comparison=model.comparison('north-5','south-7');
  assert.equal(comparison.common,6);
  assert.equal(comparison.numberOfSharedSuccesses,3);
  assert.deepEqual(comparison.rates,{left:66.7,right:50});
  await wait('[data-heard]');

  phase('timeline');
  await desk('north');
  await page.getByRole('button',{name:'办理流水'}).click();
  await wait('[data-timeline="north"]');
  assert.deepEqual(model.timeline('north').map(row=>row.kind),
    ['choose','quiet','window','window','sign']);

  phase('inventory');
  await click('#inventory');
  await wait('[data-unit-detail="iris-east"]');
  await click('[data-filter="held"]');
  await page.getByText('这个状态没有样机。').waitFor();
  await click('[data-filter="ready"]');
  await wait('[data-unit-detail="iris-east"]');
  phase('inspection');
  await click('[data-unit-detail="iris-east"]');
  await wait('[data-unit="iris-east"]');
  assert.deepEqual(model.inspect('iris-east').counters,{supported:4,total:6,available:4});
  await page.waitForLoadState('networkidle');
  const end=await lab.metrics();
  return {
    initial,end,requests:lab.rows(),result:{
      records:model.records().map(row=>model.signed(row.code)),
      timeline:model.timeline('north'),rooms:model.rooms(),comparison,slip,
    },
  };
}
