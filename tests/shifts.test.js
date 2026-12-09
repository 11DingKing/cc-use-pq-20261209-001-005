import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demoNetwork} from '../journey/demo.js';
import {custody} from '../desk/ledger.js';
import {assemble} from '../delivery/build.js';
import {launch} from '../desk/http.js';
import {
  bizDayRange, localCivil, shiftContext,
} from '../journey/clock.js';
import {createCatalog, recordSegment} from '../journey/shifts.js';
import {inspectDraft} from '../journey/handoff.js';
import {initialCargo} from '../journey/handoff.js';
import {readPending,savePending} from '../ui/pending.js';

const spec=demoNetwork();
const cgo=spec.stations.get('cgo');
const lux=spec.stations.get('lux');
const line=(barcode,action='load',reason='')=>({barcode,action,reason});
const draft=(station,at,lines,extra={})=>({station,at,lines,...extra});

async function disk(t) {
  const dir=await mkdtemp(join(tmpdir(),'cargo-shift-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return join(dir,'custody.json');
}
function command(store,requestId,input) {
  const view=store.preview(input);
  assert.equal(view.ready,true,JSON.stringify(view.failures)+JSON.stringify(view.shiftIssue));
  return {requestId,draft:view.draft,proof:view.proof};
}
async function service(t) {
  const directory=await mkdtemp(join(tmpdir(),'cargo-shift-http-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const manifest=await assemble(directory);
  const desk=await launch(directory,{extra:0});
  t.after(()=>desk.close());
  return {desk,manifest,directory};
}
function post(desk,path,payload) {
  return fetch(desk.url+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
}

test('固定偏移换算让同一实际时刻在两站落到不同当地自然日',()=>{
  assert.deepEqual(localCivil(59,cgo.offset),{
    date:'2026-12-09',time:'08:59',minuteOfDay:539,dayIndex:0,text:'2026-12-09 08:59'});
  assert.equal(localCivil(60,cgo.offset).time,'09:00');
  // UTC 业务分钟 960 = 2026-12-09 16:00 UTC：郑州已是次日 00:00，卢森堡仍是当日 17:00。
  assert.equal(localCivil(960,cgo.offset).date,'2026-12-10');
  assert.equal(localCivil(960,cgo.offset).time,'00:00');
  assert.equal(localCivil(960,lux.offset).date,'2026-12-09');
  assert.equal(localCivil(960,lux.offset).time,'17:00');
  // 郑州接收回程货 at=1400（UTC 第1日 23:20）对应郑州当地 12-10 07:20。
  assert.equal(localCivil(1400,cgo.offset).text,'2026-12-10 07:20');
  const day=bizDayRange(cgo,'2026-12-09');
  assert.deepEqual({first:day.first,last:day.last,rawFirst:day.rawFirst,rawLast:day.rawLast,clamped:day.clamped},
    {first:0,last:959,rawFirst:-480,rawLast:959,clamped:true});
  const next=bizDayRange(cgo,'2026-12-10');
  assert.deepEqual({first:next.first,last:next.last,rawFirst:next.rawFirst,rawLast:next.rawLast,clamped:next.clamped},
    {first:960,last:2399,rawFirst:960,rawLast:2399,clamped:false});
  const far=bizDayRange(cgo,'2026-12-17');
  assert.equal(far.clamped,true);
  assert.equal(far.last,10080);
  assert.throws(()=>bizDayRange(cgo,'2026-13-40'),{code:'INPUT'});
});

test('人工班段按半开区间解析，接班整点归新班，跨午夜段连续',()=>{
  const ctxBefore=shiftContext([...spec.shifts.values()],cgo,59,'cgo-night','2026-12-09');
  assert.equal(ctxBefore.issue,null);
  assert.equal(ctxBefore.shift,'cgo-night');
  assert.equal(ctxBefore.nextHandover.at,60);
  assert.equal(ctxBefore.nextHandover.time,'09:00');
  assert.equal(ctxBefore.nextHandover.label,'郑州白班');
  const atBoundary=shiftContext([...spec.shifts.values()],cgo,60,'cgo-day','2026-12-09');
  assert.equal(atBoundary.shift,'cgo-day');
  assert.equal(atBoundary.issue,null);
  const after=shiftContext([...spec.shifts.values()],cgo,61,'cgo-night','2026-12-09');
  assert.equal(after.issue.code,'SHIFT_HANDOVER');
  assert.equal(after.issue.boundary.at,60);
  assert.equal(after.issue.boundary.time,'09:00');
  assert.deepEqual(after.issue.handoff,{station:'cgo',at:61,shift:'cgo-day',bizDate:'2026-12-09'});
  // 跨午夜：at=1400 郑州 07:20 仍在夜班 [0,540)。
  const night=shiftContext([...spec.shifts.values()],cgo,1400,'cgo-night','2026-12-10');
  assert.equal(night.shift,'cgo-night');
  assert.equal(night.issue,null);
  // 业务日期与当地日期不一致同样被拦。
  const wrongDate=shiftContext([...spec.shifts.values()],cgo,60,'cgo-day','2026-12-10');
  assert.equal(wrongDate.issue.code,'SHIFT_DATE');
  assert.equal(wrongDate.issue.handoff.bizDate,'2026-12-09');
});

test('班段目录拒绝重复编号与同站时间重叠，登记支持替换与冲突',()=>{
  assert.equal(spec.shifts.size,9);
  assert.throws(()=>createCatalog(spec.stations,[
    {id:'x',station:'cgo',label:'重叠',start:10,end:20},
    {id:'y',station:'cgo',label:'重叠2',start:15,end:30},
  ]),/重叠/);
  const catalog=new Map(spec.shifts);
  const replaced=recordSegment(catalog,spec.stations,
    {id:'cgo-night',station:'cgo',label:'郑州夜班(重录)',start:0,end:540});
  assert.equal(replaced.label,'郑州夜班(重录)');
  assert.equal(catalog.size,9);
  assert.throws(()=>recordSegment(catalog,spec.stations,
    {id:'extra',station:'cgo',label:'机动',start:10,end:20}),{code:'SHIFT_OVERLAP',status:409});
  // 种子班段已铺满全天，任何新增段都会与既有段重叠。
  assert.throws(()=>recordSegment(catalog,spec.stations,
    {station:'bud',label:'布达佩斯机动',start:1,end:2}),{code:'SHIFT_OVERLAP',status:409});
  // 按原编号重录既有班段不算冲突。
  const replacedAgain=recordSegment(catalog,spec.stations,
    {id:'bud-morning',station:'bud',label:'布达佩斯早班',start:0,end:900});
  assert.equal(replacedAgain.id,'bud-morning');
  assert.equal(catalog.size,9);
});

test('预览校验人工班段归属：临界前原班可核对，临界后旧班稿带交接信息',()=>{
  const rows=initialCargo(spec);
  const before=inspectDraft(spec,rows,draft('cgo',59,[line('C10001','load'),line('C10002','load')],
    {shift:'cgo-night',bizDate:'2026-12-09'}));
  assert.equal(before.ready,true);
  assert.equal(before.attribution.shift,'cgo-night');
  assert.equal(before.shiftIssue,null);
  assert.equal(before.draft.shift,'cgo-night');
  const stale=inspectDraft(spec,rows,draft('cgo',61,[line('C10005','load')],
    {shift:'cgo-night',bizDate:'2026-12-09'}));
  assert.equal(stale.ready,false);
  assert.equal(stale.proof,null);
  assert.equal(stale.shiftIssue.code,'SHIFT_HANDOVER');
  assert.equal(stale.shiftIssue.handoff.shift,'cgo-day');
  assert.deepEqual(stale.failures,[]);
  // 按交接目标改班后即可核对，货件判定仍走航段窗口。
  const transferred=inspectDraft(spec,rows,draft('cgo',61,[line('C10005','load')],
    {shift:'cgo-day',bizDate:'2026-12-09'}));
  assert.equal(transferred.ready,true);
  // 不带班段字段的旧契约草稿仍可预览，归属由服务器按时刻推算。
  const legacy=inspectDraft(spec,rows,draft('cgo',60,[line('C10003','load')]));
  assert.equal(legacy.ready,true);
  assert.equal(legacy.attribution.shift,'cgo-day');
  assert.equal(legacy.attribution.bizDate,'2026-12-09');
});

test('确认后凭证永久保留原班归属，台账可按班段与当地日期找回并随重启重放',async t=>{
  const filename=await disk(t);
  const desk=await custody(spec,{filename});
  const oldGroup=command(desk,'shift-old',draft('cgo',59,[
    line('C10001','load'),line('C10002','load')],{shift:'cgo-night',bizDate:'2026-12-09'}));
  const first=await desk.commit(oldGroup);
  assert.equal(first.number,'handoff-1');
  assert.equal(first.shift,'cgo-night');
  assert.equal(first.shiftLabel,'郑州夜班');
  assert.equal(first.bizDate,'2026-12-09');
  assert.equal(first.localTime,'08:59');
  // 下一班在临界后受理另一票。
  const nextGroup=command(desk,'shift-next',draft('cgo',61,[
    line('C10003','load')],{shift:'cgo-day',bizDate:'2026-12-09'}));
  const second=await desk.commit(nextGroup);
  assert.equal(second.number,'handoff-2');
  assert.equal(second.shift,'cgo-day');
  assert.equal(second.localTime,'09:01');
  // 跨午夜的欧洲→郑州接收保留办理地次日日期。
  const luxLoad=command(desk,'tz-load',draft('lux',700,[line('C10004','load')],
    {shift:'lux-day',bizDate:'2026-12-09'}));
  await desk.commit(luxLoad);
  const cgoRecv=command(desk,'tz-recv',draft('cgo',1400,[line('C10004','receive')],
    {shift:'cgo-night',bizDate:'2026-12-10'}));
  const cross=await desk.commit(cgoRecv);
  assert.equal(cross.number,'handoff-4');
  assert.equal(cross.bizDate,'2026-12-10');
  assert.equal(cross.localTime,'07:20');
  const csv=desk.download(cross.number);
  assert.match(csv,/UTC 实际时刻.*第1日 23:20 UTC/);
  assert.match(csv,/办理地当地日期.*2026-12-10.*07:20/);
  assert.match(csv,/当班班段.*郑州夜班.*cgo-night/);
  // 货件流转轨迹逐笔保留原班归属。
  const trail=desk.cargo('lot-004').trail.map(item=>[item.action,item.shift,item.bizDate,item.localTime]);
  assert.deepEqual(trail,[
    ['load','lux-day','2026-12-09','12:40'],
    ['receive','cgo-night','2026-12-10','07:20'],
  ]);
  // 台账过滤：原班 12-09 只有 handoff-1；郑州夜班在 12-10 的跨午夜凭证另计。
  assert.deepEqual(desk.journal('cgo',20,{shift:'cgo-night',bizDate:'2026-12-09'})
    .map(r=>r.number),['handoff-1']);
  assert.deepEqual(desk.journal('',20,{bizDate:'2026-12-10'}).map(r=>r.number),['handoff-4']);
  assert.deepEqual(desk.journal('lux',20).map(r=>r.number),['handoff-3']);
  const balance=desk.balance({station:'cgo',bizDate:'2026-12-09'});
  assert.equal(balance.receiptCount,2);
  assert.deepEqual(balance.activity.map(r=>r.id),['load']);
  assert.equal(balance.activity[0].tickets,3);
  assert.equal(balance.activity[0].pieces,14); // C10001 4 + C10002 3 + C10003 7
  // 重启重放后原归属与 CSV 完全一致。
  const restored=await custody(spec,{filename});
  assert.equal(restored.receipt('handoff-1').shiftLabel,'郑州夜班');
  assert.equal(restored.receipt('handoff-1').bizDate,'2026-12-09');
  assert.equal(restored.download('handoff-4'),csv);
  assert.deepEqual(restored.journal('cgo',20,{shift:'cgo-day'}).map(r=>r.number),['handoff-2']);
});

test('确认入口对跨班旧稿返回 409 且携带交接目标',async()=>{
  const desk=await custody(spec);
  const stale=draft('cgo',61,[line('C10005','load')],{shift:'cgo-night',bizDate:'2026-12-09'});
  const view=desk.preview(stale);
  assert.equal(view.ready,false);
  await assert.rejects(desk.commit({requestId:'stale-confirm',draft:stale,proof:'0'.repeat(64)}),
    error=>{
      assert.equal(error.code,'DRAFT_CHANGED');
      assert.equal(error.status,409);
      assert.equal(error.detail.shiftIssue.code,'SHIFT_HANDOVER');
      assert.equal(error.detail.shiftIssue.handoff.shift,'cgo-day');
      return true;
    });
  assert.equal(desk.state().revision,0);
});

test('HTTP 暴露班段目录、登记校验、按班段/日期的凭证与台账',async t=>{
  const {desk}=await service(t);
  const options=await (await fetch(desk.url+'/api/options')).json();
  assert.equal(options.shifts.length,9);
  assert.ok(options.shifts.some(s=>s.id==='cgo-day' && s.start===540 && s.end===1080));
  const catalog=await (await fetch(desk.url+'/api/shifts?station=cgo')).json();
  assert.deepEqual(catalog.shifts.map(s=>s.id),
    ['cgo-night','cgo-day','cgo-evening']); // 按当地开始分钟时间序
  const overlap=await post(desk,'/api/shifts',{id:'bad-overlap',station:'cgo',label:'重叠',start:10,end:20});
  assert.equal(overlap.status,409);
  assert.equal((await overlap.json()).code,'SHIFT_OVERLAP');
  const recorded=await post(desk,'/api/shifts',{station:'bud',label:'布达佩斯备用班',start:2,end:3});
  // 与 bud-morning 重叠 → 409；改成空闲缝隙不可能（种子已铺满），故重录一个既有班段。
  assert.equal(recorded.status,409);
  const reRecord=await post(desk,'/api/shifts',
    {id:'lux-day',station:'lux',label:'卢森堡中班(人工调整)',start:660,end:1020});
  assert.equal(reRecord.status,200);
  assert.equal((await reRecord.json()).shift.label,'卢森堡中班(人工调整)');

  const input=draft('cgo',59,[line('C10001','load')],{shift:'cgo-night',bizDate:'2026-12-09'});
  const preview=await (await post(desk,'/api/preview',input)).json();
  const confirmed=await post(desk,'/api/confirm',{requestId:'http-shift',draft:input,proof:preview.proof});
  assert.equal(confirmed.status,201);
  const receipt=await (await fetch(desk.url+'/api/custody/handoff-1')).json();
  assert.equal(receipt.shift,'cgo-night');
  assert.equal(receipt.bizDate,'2026-12-09');
  const filtered=await (await fetch(desk.url+'/api/custody?station=cgo&shift=cgo-night&bizDate=2026-12-09')).json();
  assert.equal(filtered.length,1);
  const byDate=await (await fetch(desk.url+'/api/custody?bizDate=2026-12-09')).json();
  assert.equal(byDate.length,1);
  const balance=await (await fetch(desk.url+'/api/balance?station=cgo&bizDate=2026-12-09')).json();
  assert.equal(balance.receiptCount,1);
  assert.equal(balance.activity[0].pieces,4);
  const csv=await fetch(desk.url+'/api/custody/handoff-1.csv');
  assert.equal(csv.headers.get('content-disposition'),'attachment; filename="handoff-1.csv"');
  const text=await csv.text();
  assert.match(text,/郑州夜班/);
  assert.match(text,/办理地当地日期","2026-12-09","当地时刻","08:59"/);
  assert.match(text,/第1日 00:59 UTC/);
});

test('浏览器暂存保留班段与业务日期，旧形状暂存仍可读取',()=>{
  const saved=new Map();
  const storage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)};
  const draftWithShift={station:'cgo',at:61,lines:[{barcode:'C10003',action:'load',reason:''}],
    shift:'cgo-day',bizDate:'2026-12-09'};
  savePending(storage,draftWithShift,{requestId:'r1',draft:draftWithShift,proof:'a'.repeat(64)});
  const restored=readPending(storage);
  assert.equal(restored.shift,'cgo-day');
  assert.equal(restored.bizDate,'2026-12-09');
  assert.equal(restored.pending.requestId,'r1');
  // 基线测试使用的旧形状（无班段字段）返回完全相同的键集合。
  const oldDraft={station:'cgo',at:75,lines:[{barcode:'C10002',action:'hold',reason:'damage'}]};
  savePending(storage,oldDraft,null);
  assert.deepEqual(readPending(storage),{...oldDraft,pending:null});
  // 非法班段/日期被忽略而非污染恢复。
  savePending(storage,{...draftWithShift,shift:'BAD SHIFT',bizDate:'not-a-date'},null);
  const sanitized=readPending(storage);
  assert.equal(sanitized.shift,undefined);
  assert.equal(sanitized.bizDate,undefined);
});
