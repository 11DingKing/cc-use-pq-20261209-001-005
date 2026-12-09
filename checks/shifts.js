import {strict as assert} from 'node:assert';
import {mkdir,readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {launch} from '../desk/http.js';
import {browser,openPage} from './workload.js';
import {collectTrace} from './resources.js';

const CHROMIUM_DEFAULT='/ms-playwright/chromium-1194/chrome-linux/chrome';

async function addLine(page,row) {
  await page.locator('#work-action').selectOption(row.action ?? 'load');
  if (row.reason) await page.locator('#work-reason').selectOption(row.reason);
  await page.locator('#barcode').fill(row.barcode);
  await page.locator('#scan-add').click();
}

async function preview(page,{ready}={}) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/preview'));
  await page.locator('#preview').click();
  const response=await answer;
  assert.equal(response.status(),200);
  const data=await response.json();
  if (ready!==undefined) await page.locator('#scan-preview[data-ready="'+(ready?'true':'false')+'"]').waitFor();
  return {data,response};
}

async function confirm(page,expectedStatus=201) {
  const answer=page.waitForResponse(response=>response.url().endsWith('/api/confirm'));
  await page.locator('#confirm').click();
  const response=await answer;
  assert.equal(response.status(),expectedStatus);
  const data=await response.json();
  if (response.ok()) await page.locator('#completed[data-receipt="'+data.number+'"]').waitFor();
  return {data,response};
}

async function download(locatorPromise,clickLocator) {
  const event=locatorPromise;
  await clickLocator.click();
  const file=await event;
  const path=await file.path();
  const text=await readFile(path,'utf8');
  return {filename:file.suggestedFilename(),bytes:Buffer.byteLength(text,'utf8'),text};
}

function apiFetch(service,path,options) {
  return fetch(service.url+path,options).then(async response=>({status:response.status,
    data:await response.json().catch(()=>null),headers:response.headers}));
}

function apiPost(service,path,payload) {
  return apiFetch(service,path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload)});
}

function marksDelta(page,start,name) {
  return page.evaluate(([a,b])=>{
    const x=performance.getEntriesByName(a).at(-1);
    const y=performance.getEntriesByName(b).at(-1);
    return x&&y?Number((y.startTime-x.startTime).toFixed(2)):null;
  },[start,name]);
}

function apiResources(trace) {
  return trace.resources.filter(item=>item.path.startsWith('/api/')).map(item=>({
    path:item.path, at:Number(item.at.toFixed(1)), durationMs:Number((item.end-item.at).toFixed(1)),
    transferBytes:item.bytes, encodedBytes:item.encoded, decodedBytes:item.decoded,
  }));
}

// 一个构建产物（full 或 split）上的完整接班临界对照演练。
export async function exerciseShifts(engine,directory,mode) {
  const work=await mkdtemp(join(tmpdir(),'cargo-shift-browser-'));
  const filename=join(work,'shifts-custody.json');
  const service=await launch(directory,{filename,extra:0});
  const contexts=[];
  const checks=[];
  const record=(name,ok,detail)=>checks.push({name,ok:!!ok,detail:detail??null});
  let pageO,pageN,traceO,traceN;
  const downloads=[];
  try {
    const errorsO=[];
    const O=await openPage(engine,service.url,'desktop',errorsO);
    contexts.push(O.context); pageO=O.page;
    assert.equal(O.release,service.manifest.id);

    // ── 原班：临界前（UTC 59 = 郑州当地 08:59，郑州夜班 00:00–09:00）核对并确认一组 ──
    await pageO.locator('#scan-open').click();
    await pageO.locator('#side[data-mode="work"]').waitFor();
    await pageO.locator('#work-station').selectOption('cgo');
    await pageO.locator('#work-minute').fill('59');
    await pageO.waitForFunction(()=>document.querySelector('#work-shift')?.value==='cgo-night');
    const hintBefore=await pageO.locator('#shift-hint').textContent();
    record('原班临界前提示当地时刻与交接',
      /2026-12-09 08:59/.test(hintBefore)&&/郑州夜班/.test(hintBefore)&&
      /09:00/.test(hintBefore)&&/郑州白班/.test(hintBefore)&&/业务分钟 60/.test(hintBefore),
      hintBefore.trim());
    await addLine(pageO,{barcode:'C10001',action:'load'});
    await addLine(pageO,{barcode:'C10002',action:'load'});
    const pvOld=await preview(pageO,{ready:true});
    record('原班预览归属郑州夜班/业务日期',
      pvOld.data.attribution.shift==='cgo-night'&&pvOld.data.draft.shift==='cgo-night'&&
      pvOld.data.draft.bizDate==='2026-12-09'&&pvOld.data.attribution.nextHandover.at===60,
      {shift:pvOld.data.attribution.shift,local:pvOld.data.attribution.local.text,
        next:pvOld.data.attribution.nextHandover});
    const cfOld=await confirm(pageO,201);
    assert.equal(cfOld.data.number,'handoff-1');
    await pageO.locator('#queue[data-revision="1"]').waitFor();
    const receiptTextO=await pageO.locator('#completed').textContent();
    record('原班凭证显示原班归属',
      /handoff-1/.test(receiptTextO)&&/郑州夜班/.test(receiptTextO)&&
      /2026-12-09 08:59/.test(receiptTextO),receiptTextO.replaceAll('\n',' ').slice(0,220));
    const dlOld=await download(pageO.waitForEvent('download'),pageO.locator('#download'));
    downloads.push({who:'original-shift',...dlOld});
    record('原班下载 handoff-1 CSV 含双重时刻与班段',
      dlOld.filename==='handoff-1.csv'&&/C10001/.test(dlOld.text)&&/C10002/.test(dlOld.text)&&
      /郑州夜班/.test(dlOld.text)&&/"2026-12-09","当地时刻","08:59"/.test(dlOld.text)&&
      /第1日 00:59 UTC/.test(dlOld.text),{filename:dlOld.filename,bytes:dlOld.bytes});
    await pageO.locator('#dismiss').click();
    await pageO.waitForFunction(()=>!document.querySelector('#side').open);

    // 原班再核对一组但不确认（已核对的待办草稿，随会话暂存）。
    await pageO.locator('#scan-open').click();
    await pageO.locator('#side[data-mode="work"]').waitFor();
    await pageO.locator('#work-minute').fill('59');
    await pageO.waitForFunction(()=>document.querySelector('#work-shift')?.value==='cgo-night');
    await addLine(pageO,{barcode:'C10003',action:'load'});
    const pvPending=await preview(pageO,{ready:true});
    assert.equal(pvPending.data.attribution.shift,'cgo-night');
    await pageO.locator('#dismiss').click();
    await pageO.waitForFunction(()=>!document.querySelector('#side').open);

    // ── 下一班：新终端打开，按 cgo 待办队列验收接班后仍可见的行，并计量可见时间/传输 ──
    const errorsN=[];
    const N=await openPage(engine,service.url,'desktop',errorsN);
    contexts.push(N.context); pageN=N.page;
    await pageN.locator('#station').selectOption('cgo');
    const handoverResponse=pageN.waitForResponse(response=>
      response.url().includes('/api/queue')&&response.url().includes('station=cgo'));
    await pageN.evaluate(()=>performance.mark('shift-handover-query'));
    const handoverStarted=Date.now();
    await pageN.locator('#filters button[type="submit"]').click();
    const handoverQueue=await handoverResponse;
    assert.equal(handoverQueue.status(),200);
    const handoverQueueJson=await handoverQueue.json();
    // 等到筛选结果真正渲染：行数与响应一致，且已转出的 lot-001/002 不再属于 cgo。
    await pageN.waitForFunction(count=>{
      const cards=document.querySelectorAll('#queue [data-cargo]');
      return cards.length===count &&
        !document.querySelector('#queue [data-cargo="lot-001"]') &&
        !document.querySelector('#queue [data-cargo="lot-002"]');
    },handoverQueueJson.rows.length);
    const nodeHandoverMs=Date.now()-handoverStarted;
    await pageN.evaluate(()=>performance.mark('shift-handover-visible'));
    const markHandoverMs=await marksDelta(pageN,'shift-handover-query','shift-handover-visible');
    const queueTiming=await pageN.evaluate(()=>{
      const entries=performance.getEntriesByType('resource')
        .filter(entry=>entry.name.includes('/api/queue')&&entry.name.includes('station=cgo'));
      const entry=entries.at(-1);
      return entry?{durationMs:Number(entry.duration.toFixed(1)),transferBytes:entry.transferSize,
        encodedBytes:entry.encodedBodySize,decodedBytes:entry.decodedBodySize}:null;
    });
    const cgoRows=await pageN.evaluate(()=>[...document.querySelectorAll('#queue [data-cargo]')]
      .map(card=>({id:card.dataset.cargo,phase:card.dataset.phase,
        barcode:card.querySelector('.cargo-meta span')?.textContent})));
    record('下一班 cgo 队列看到原班核对过但未受理的 C10003，且已受理票已转出',
      handoverQueueJson.rows.some(row=>row.id==='lot-003')&&
      handoverQueueJson.rows.some(row=>row.id==='lot-006')&&
      !handoverQueueJson.rows.some(row=>['lot-001','lot-002'].includes(row.id))&&
      cgoRows.length===handoverQueueJson.rows.length,cgoRows);

    // 下一班打开历史凭证，看到原班 handoff-1 的原归属并从自己的终端下载。
    await pageN.locator('#records-open').click();
    await pageN.locator('#side[data-mode="records"]').waitFor();
    await pageN.locator('[data-evidence="handoff-1"]').waitFor();
    const historyButton=await pageN.locator('[data-evidence="handoff-1"]').textContent();
    record('下一班历史列表显示原班归属',
      /handoff-1/.test(historyButton)&&/郑州夜班/.test(historyButton)&&
      /2026-12-09/.test(historyButton)&&/08:59/.test(historyButton),historyButton.trim());
    await pageN.locator('[data-evidence="handoff-1"]').click();
    await pageN.locator('#evidence-result[data-receipt="handoff-1"]').waitFor();
    const detailText=await pageN.locator('#evidence-result').textContent();
    record('下一班凭证明细可对到同一时刻并保留当地日期',
      /郑州夜班/.test(detailText)&&/2026-12-09/.test(detailText)&&/08:59/.test(detailText)&&
      /第1日 00:59 UTC/.test(detailText),detailText.replaceAll('\n',' ').slice(0,260));
    const dlNext=await download(pageN.waitForEvent('download'),
      pageN.locator('#evidence-result a[download]'));
    downloads.push({who:'next-shift',...dlNext});
    record('下一班下载的历史 CSV 与原班内容一致（原归属可找回）',
      dlNext.filename==='handoff-1.csv'&&dlNext.text===dlOld.text&&
      /郑州夜班/.test(dlNext.text),{filename:dlNext.filename,bytes:dlNext.bytes,identical:dlNext.text===dlOld.text});

    // 下一班在台账面板按站点人工登记（重录 cgo-day，时间不变），验证登记入口与目录刷新。
    await pageN.locator('#shift-editor').scrollIntoViewIfNeeded();
    await pageN.locator('#shift-edit-station').selectOption('cgo');
    await pageN.locator('#shift-edit-id').fill('cgo-day');
    await pageN.locator('#shift-edit-label').fill('郑州白班（人工复核）');
    await pageN.locator('#shift-edit-start').fill('09:00');
    await pageN.locator('#shift-edit-end').fill('18:00');
    const shiftSaveResponse=pageN.waitForResponse(response=>response.url().endsWith('/api/shifts')&&response.request().method()==='POST');
    await pageN.locator('#shift-edit-save').click();
    const shiftSave=await shiftSaveResponse;
    assert.equal(shiftSave.status(),200);
    const shiftSaveJson=await shiftSave.json();
    await pageN.waitForFunction(()=>/已登记/.test(document.querySelector('#shift-edit-status')?.textContent??''));
    const logShiftOption=await pageN.locator('#log-shift option[value="cgo-day"]').textContent();
    record('Chromium 内按站点登记人工班段并刷新筛选目录',
      shiftSaveJson.recorded==='cgo-day'&&shiftSaveJson.shifts.length===9&&
      /人工复核/.test(await pageN.locator('#shift-edit-status').textContent())&&/人工复核/.test(logShiftOption),
      {recorded:shiftSaveJson.recorded,count:shiftSaveJson.shifts.length,option:logShiftOption.trim()});

    await pageN.locator('#dismiss').click();
    await pageN.waitForFunction(()=>!document.querySelector('#side').open);

    // ── 下一班在临界后窗口内正常办理自己的一组（UTC 61 = 当地 09:01 郑州白班）──
    await pageN.locator('#scan-open').click();
    await pageN.locator('#side[data-mode="work"]').waitFor();
    await pageN.locator('#work-station').selectOption('cgo');
    await pageN.locator('#work-minute').fill('61');
    await pageN.waitForFunction(()=>document.querySelector('#work-shift')?.value==='cgo-day');
    const hintNext=await pageN.locator('#shift-hint').textContent();
    record('下一班工作台自动定位郑州白班 09:01',
      /2026-12-09 09:01/.test(hintNext)&&/郑州白班/.test(hintNext),hintNext.trim());
    await addLine(pageN,{barcode:'C10006',action:'load'});
    const pvNext=await preview(pageN,{ready:true});
    record('下一班预览归属 cgo-day',
      pvNext.data.attribution.shift==='cgo-day'&&pvNext.data.draft.bizDate==='2026-12-09',
      {shift:pvNext.data.attribution.shift,local:pvNext.data.attribution.local.text});
    const cfNext=await confirm(pageN,201);
    assert.equal(cfNext.data.number,'handoff-2');
    const receiptNext=await pageN.locator('#completed').textContent();
    record('下一班确认凭证归属郑州白班',
      /郑州白班/.test(receiptNext)&&/09:01/.test(receiptNext)&&/C10006/.test(receiptNext),
      receiptNext.replaceAll('\n',' ').slice(0,200));
    await pageN.locator('#dismiss').click();
    await pageN.waitForFunction(()=>!document.querySelector('#side').open);

    // ── 回到原班终端：恢复的旧草稿时刻已越过接班临界，手工仍挂旧班段 → 交接提示 → 一键转交 ──
    await pageO.locator('#scan-open').click();
    await pageO.locator('#side[data-mode="work"]').waitFor();
    await pageO.waitForFunction(()=>document.querySelector('#work-minute')?.value==='59');
    const restoredScanned=await pageO.locator('#scanned').textContent();
    record('原班终端恢复已核对旧草稿（C10003）',/C10003/.test(restoredScanned),restoredScanned.replaceAll('\n',' '));
    await pageO.locator('#work-minute').fill('61');
    await pageO.waitForFunction(()=>document.querySelector('#work-shift')?.value==='cgo-day');
    await pageO.locator('#work-shift').selectOption('cgo-night'); // 旧班段仍被人工登记
    const pvStale=await preview(pageO,{ready:false});
    await pageO.locator('#shift-handover-card').waitFor();
    const cardText=await pageO.locator('#shift-handover-card').textContent();
    record('临界后旧草稿得到 SHIFT_HANDOVER 指引',
      pvStale.data.shiftIssue?.code==='SHIFT_HANDOVER'&&
      pvStale.data.shiftIssue.boundary.at===60&&
      pvStale.data.shiftIssue.handoff.shift==='cgo-day'&&
      /郑州夜班/.test(cardText)&&/郑州白班/.test(cardText)&&/09:00/.test(cardText),
      {code:pvStale.data.shiftIssue?.code,message:pvStale.data.shiftIssue?.message,card:cardText.trim()});
    const transferAnswer=pageO.waitForResponse(response=>response.url().endsWith('/api/preview'));
    await pageO.locator('#shift-transfer').click();
    const transferResponse=await transferAnswer;
    assert.equal(transferResponse.status(),200);
    const transferData=await transferResponse.json();
    assert.equal(transferData.ready,true);
    await pageO.locator('#scan-preview[data-ready="true"]').waitFor();
    const shiftAfterTransfer=await pageO.locator('#work-shift').inputValue();
    record('一键转交后草稿切换到新班并重新核对通过',shiftAfterTransfer==='cgo-day',
      {shift:shiftAfterTransfer,ready:transferData.ready});
    const cfTransfer=await confirm(pageO,201);
    assert.equal(cfTransfer.data.number,'handoff-3');
    const receiptTransfer=await pageO.locator('#completed').textContent();
    record('转交后整组由新班受理并保留原货件行',
      /handoff-3/.test(receiptTransfer)&&/郑州白班/.test(receiptTransfer)&&
      /09:01/.test(receiptTransfer)&&/C10003/.test(receiptTransfer),
      receiptTransfer.replaceAll('\n',' ').slice(0,220));
    await pageO.locator('#dismiss').click();
    await pageO.waitForFunction(()=>!document.querySelector('#side').open);

    // ── 同一实际时刻跨时区/跨午夜：郑州已是下一自然日，卢森堡仍是前一自然日 ──
    await pageO.locator('#scan-open').click();
    await pageO.locator('#side[data-mode="work"]').waitFor();
    await pageO.locator('#work-station').selectOption('cgo');
    await pageO.locator('#work-minute').fill('960');
    await pageO.waitForFunction(()=>document.querySelector('#work-shift')?.value==='cgo-night');
    const tzCgo=await pageO.locator('#shift-hint').textContent();
    const dateCgo=await pageO.locator('#work-bizdate').inputValue();
    await pageO.locator('#work-station').selectOption('lux');
    await pageO.waitForFunction(()=>document.querySelector('#work-shift')?.value==='lux-evening');
    const tzLux=await pageO.locator('#shift-hint').textContent();
    const dateLux=await pageO.locator('#work-bizdate').inputValue();
    record('同一业务分钟 960 的两地当地日期对账',
      /2026-12-10 00:00/.test(tzCgo)&&dateCgo==='2026-12-10'&&
      /2026-12-09 17:00/.test(tzLux)&&dateLux==='2026-12-09',
      {cgo:{hint:tzCgo.trim(),date:dateCgo},lux:{hint:tzLux.trim(),date:dateLux}});
    await pageO.locator('#dismiss').click();
    await pageO.waitForFunction(()=>!document.querySelector('#side').open);

    // ── 服务端业务链：欧洲装机 → 跨午夜郑州接收，凭证/台账对到同一时刻 ──
    const luxLoad={station:'lux',at:700,shift:'lux-day',bizDate:'2026-12-09',
      lines:[{barcode:'C10004',action:'load',reason:''}]};
    const pl=await apiPost(service,'/api/preview',luxLoad);
    assert.equal(pl.data.ready,true,JSON.stringify(pl.data.shiftIssue));
    const cl=await apiPost(service,'/api/confirm',{requestId:'shift-accept-lux-load',draft:luxLoad,proof:pl.data.proof});
    assert.equal(cl.status,201);
    record('欧洲站中班装机归属 handoff-4',
      cl.data.number==='handoff-4'&&cl.data.shift==='lux-day'&&cl.data.bizDate==='2026-12-09'&&
      cl.data.localTime==='12:40',{number:cl.data.number,shift:cl.data.shift,local:cl.data.localTime});
    const cgoReceive={station:'cgo',at:1400,shift:'cgo-night',bizDate:'2026-12-10',
      lines:[{barcode:'C10004',action:'receive',reason:''}]};
    const pr=await apiPost(service,'/api/preview',cgoReceive);
    assert.equal(pr.data.ready,true,JSON.stringify(pr.data.failures)+JSON.stringify(pr.data.shiftIssue));
    const cr=await apiPost(service,'/api/confirm',{requestId:'shift-accept-cgo-recv',draft:cgoReceive,proof:pr.data.proof});
    assert.equal(cr.status,201);
    record('跨午夜郑州接收归属次日夜班 handoff-5',
      cr.data.number==='handoff-5'&&cr.data.shift==='cgo-night'&&cr.data.bizDate==='2026-12-10'&&
      cr.data.localTime==='07:20'&&cr.data.at===1400,
      {number:cr.data.number,shift:cr.data.shift,bizDate:cr.data.bizDate,localTime:cr.data.localTime});
    const crossCsvResponse=await fetch(service.url+'/api/custody/handoff-5.csv');
    const crossCsv=await crossCsvResponse.text();
    record('跨时区 CSV 同时保留 UTC 实际时刻与郑州当地日期',
      /第1日 23:20 UTC/.test(crossCsv)&&/"2026-12-10","当地时刻","07:20"/.test(crossCsv)&&
      /郑州夜班/.test(crossCsv)&&/C10004/.test(crossCsv),{bytes:Buffer.byteLength(crossCsv)});

    // 确认入口的跨班旧稿 409 也必须带交接目标（用尚未办理的 C10005）。
    const staleConfirmDraft={station:'cgo',at:61,shift:'cgo-night',bizDate:'2026-12-09',
      lines:[{barcode:'C10005',action:'load',reason:''}]};
    const stalePreview=await apiPost(service,'/api/preview',staleConfirmDraft);
    assert.equal(stalePreview.data.ready,false);
    const staleConfirm=await apiPost(service,'/api/confirm',
      {requestId:'shift-stale-confirm',draft:staleConfirmDraft,proof:'0'.repeat(64)});
    record('确认接口对跨班旧稿返回 409 DRAFT_CHANGED+SHIFT_HANDOVER',
      staleConfirm.status===409&&staleConfirm.data.code==='DRAFT_CHANGED'&&
      staleConfirm.data.detail?.shiftIssue?.code==='SHIFT_HANDOVER'&&
      staleConfirm.data.detail.shiftIssue.handoff.shift==='cgo-day',
      {status:staleConfirm.status,code:staleConfirm.data.code,
        issue:staleConfirm.data.detail?.shiftIssue?.code});

    const byOld=await apiFetch(service,'/api/custody?station=cgo&shift=cgo-night&bizDate=2026-12-09');
    const byNextDay=await apiFetch(service,'/api/custody?bizDate=2026-12-10');
    const luxHistory=await apiFetch(service,'/api/custody?station=lux');
    const balanceDay=await apiFetch(service,'/api/balance?station=cgo&bizDate=2026-12-09');
    const shiftsCatalog=await apiFetch(service,'/api/shifts');
    record('历史与台账按班段/当地日期可找回原归属',
      JSON.stringify(byOld.data.map(r=>r.number))===JSON.stringify(['handoff-1'])&&
      JSON.stringify(byNextDay.data.map(r=>r.number))===JSON.stringify(['handoff-5'])&&
      JSON.stringify(luxHistory.data.map(r=>r.number))===JSON.stringify(['handoff-4'])&&
      balanceDay.data.receiptCount===3&&
      balanceDay.data.activity.some(row=>row.id==='load'&&row.tickets===4&&row.pieces===19)&&
      shiftsCatalog.data.shifts.length===9,
      {oldDay:byOld.data.map(r=>r.number),nextDay:byNextDay.data.map(r=>r.number),
        lux:luxHistory.data.map(r=>r.number),balanceReceipts:balanceDay.data.receiptCount,
        activity:balanceDay.data.activity,shiftCount:shiftsCatalog.data.shifts.length});

    traceO=await pageO.evaluate(collectTrace);
    traceN=await pageN.evaluate(collectTrace);
    assert.deepEqual(errorsO,[],'原班页面出现未捕获异常');
    assert.deepEqual(errorsN,[],'下一班页面出现未捕获异常');
    const failed=checks.filter(item=>!item.ok);
    assert.equal(failed.length,0,'班次验收项未通过：'+JSON.stringify(failed,null,1));

    return {
      mode, browser:engine.version(), chromium:process.env.CARGO_CHROMIUM ?? CHROMIUM_DEFAULT,
      release:O.release,
      boundary:{station:'cgo',at:60,utc:'第1日 01:00 UTC',local:{date:'2026-12-09',time:'09:00'},
        from:'cgo-night 郑州夜班',to:'cgo-day 郑州白班'},
      handoverVisibility:{markDeltaMs:markHandoverMs,nodeClickToVisibleMs:nodeHandoverMs,
        queueResource:queueTiming,rows:cgoRows},
      checks,
      downloads:downloads.map(({who,filename,bytes})=>({who,filename,bytes})),
      transfers:{
        originalPageApi:apiResources(traceO),
        nextPageApi:apiResources(traceN),
        serverTraffic:service.traffic.filter(row=>row.path.startsWith('/api/')),
      },
      marks:{
        original:Object.fromEntries(['work-request','work-ready','preview-request','preview-ready',
          'confirm-request','confirm-ready','records-request','log-data-ready']
          .map(name=>[name,traceO.marks[name]??null])),
        next:Object.fromEntries(['work-request','work-ready','preview-request','preview-ready',
          'confirm-request','confirm-ready','records-request','log-data-ready']
          .map(name=>[name,traceN.marks[name]??null])),
      },
      pageErrors:{original:errorsO,next:errorsN},
      result:{receipts:['handoff-1','handoff-2','handoff-3','handoff-4','handoff-5'],
        staleConfirmRejected:staleConfirm.data.code,crossTimezone:true},
    };
  } finally {
    for (const context of contexts) await context.close().catch(()=>{});
    await service.close().catch(()=>{});
    await rm(work,{recursive:true,force:true});
  }
}

export async function runShiftChecks(engine,root) {
  const reports=[];
  for (const mode of ['split','full']) {
    const directory=join(root,mode);
    reports.push(await exerciseShifts(engine,directory,mode));
  }
  const report={generatedAt:new Date().toISOString(),
    requirement:'郑州/欧洲站点当地班段与业务日期 · 固定 Chromium 接班临界前后对照',
    chromium:process.env.CARGO_CHROMIUM ?? CHROMIUM_DEFAULT,
    reports};
  await mkdir(root,{recursive:true});
  await writeFile(join(root,'shifts.json'),JSON.stringify(report,null,2)+'\n');
  for (const run of reports) {
    const h=run.handoverVisibility;
    console.log('班次对照 '+run.mode+' · 验收项 '+run.checks.length+' 全过 · 接班可见 '+
      h.markDeltaMs+' ms（标记）/ '+h.nodeClickToVisibleMs+' ms（点击到行）· 队列实际传输 '+
      h.queueResource?.transferBytes+' B · 下载 '+run.downloads.length+' 份');
  }
  return report;
}

export async function runStandalone(buildDirectory,reportFile=join('observations','shifts.json')) {
  const engine=await browser();
  try {
    const run=await exerciseShifts(engine,buildDirectory,'standalone');
    const report={generatedAt:new Date().toISOString(),
      requirement:'本地班段与业务日期接班临界对照（单构建）',
      chromium:process.env.CARGO_CHROMIUM ?? CHROMIUM_DEFAULT,reports:[run]};
    await mkdir(dirname(reportFile),{recursive:true});
    await writeFile(reportFile,JSON.stringify(report,null,2)+'\n');
    const h=run.handoverVisibility;
    console.log('班次对照 '+run.mode+' · 验收项 '+run.checks.length+' 全过 · 接班可见 '+
      h.markDeltaMs+' ms · 队列传输 '+h.queueResource?.transferBytes+' B · 证据 '+reportFile);
    return report;
  } finally {
    await engine.close();
  }
}
