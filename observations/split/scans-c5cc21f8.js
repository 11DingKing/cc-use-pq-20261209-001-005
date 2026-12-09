import {s as select,n as node,m as minuteText,a as actionLabel,b as button,l as label,f as fill,c as listTable,d as api,p as phaseLabel}from'./overview-9053c62e.js';import {s as shiftContext,f as fmtMinuteOfDay}from'./clock-c09fea79.js';const key='cargo-handoff-draft-v1';

const shiftPattern=/^[a-z][a-z0-9-]{0,47}$/;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;

function readPending(storage) {
  try {
    const raw=JSON.parse(storage.getItem(key));
    if (!raw || !Array.isArray(raw.lines) || raw.lines.length>16) return null;
    const valid=raw.lines.every(line=>/^C\d{5}$/.test(line.barcode) &&
      ['load','receive','hold','release'].includes(line.action) && typeof line.reason==='string');
    if (!valid || !Number.isInteger(raw.at) || raw.at<0 || raw.at>10080) return null;
    const shift=typeof raw.shift==='string' && shiftPattern.test(raw.shift) ? raw.shift : null;
    const bizDate=typeof raw.bizDate==='string' && datePattern.test(raw.bizDate) ? raw.bizDate : null;
    // 旧版暂存没有班段字段时保持原有返回形状，避免历史会话数据被误判。
    return {station:raw.station,at:raw.at,lines:raw.lines,pending:raw.pending ?? null,
      ...(shift ? {shift}: {}),...(bizDate ? {bizDate}: {})};
  } catch {
    return null;
  }
}

function savePending(storage,draft,pending) {
  try {
    if (draft.lines.length || pending) storage.setItem(key,JSON.stringify({...draft,pending}));
    else storage.removeItem(key);
  } catch {
    // The active workspace remains usable with a blocked storage area.
  }
}

function localStore() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}function resultRows(report) {
  const rows=report.events.map(item=>[item.barcode,actionLabel[item.action],
    phaseLabel[item.before.phase]+' → '+phaseLabel[item.after.phase],item.leg]);
  if (report.failures?.length) {
    for (const item of report.failures) rows.push([item.barcode,'待核对',item.message,'—']);
  }
  return listTable(['标签','动作','业务结果','航段'],rows);
}

function attributionLine(view) {
  const wrap=node('p','',{class:'attribution','data-attribution':'shift'});
  const parts=[];
  if (view.shiftLabel) parts.push('当班班段 '+view.shiftLabel);
  if (view.bizDate) parts.push('业务日期 '+view.bizDate);
  if (view.localTime) parts.push('办理地当地 '+view.bizDate+' '+view.localTime);
  parts.push('UTC '+minuteText(view.at));
  wrap.textContent=parts.join(' · ');
  return wrap;
}

function receipt(view) {
  const piece=node('section','',{id:'completed','data-receipt':view.number});
  piece.append(node('h3','交接已保存 · '+view.number),attributionLine(view),resultRows(view),
    node('a','下载凭证',{href:'/api/custody/'+view.number+'.csv',download:'',id:'download'}));
  return piece;
}

function shiftRangeText(segment) {
  return fmtMinuteOfDay(segment.start)+'–'+fmtMinuteOfDay(segment.end)+
    (segment.crossesMidnight ? '（跨午夜）' : '');
}

function openScans(host,context) {
  const storage=localStore();
  const saved=readPending(storage);
  const stations=context.filters?.stations ?? [];
  const allShifts=context.filters?.shifts ?? [];
  const station=select('work-station',stations);
  if ([...station.options].some(item=>item.value===(saved?.station ?? context.station))) {
    station.value=saved?.station ?? context.station;
  }
  const clock=node('input','',{id:'work-minute',type:'number',min:0,max:10080,
    value:saved?.at ?? 60,inputmode:'numeric'});
  const stamp=node('span',minuteText(Number(clock.value)),{id:'work-time'});
  const shift=select('work-shift',[]);
  const bizDate=node('input','',{id:'work-bizdate',type:'date',value:saved?.bizDate ?? ''});
  const hint=node('p','',{id:'shift-hint',class:'shift-hint',role:'note'});
  const barcode=node('input','',{id:'barcode',maxlength:24,autocomplete:'off',placeholder:'例如 C10001'});
  const action=select('work-action',Object.entries(actionLabel).map(([id,label])=>({id,label})));
  const reason=select('work-reason',[{id:'damage',label:'包装破损'},{id:'document',label:'单据待查'}]);
  const add=button('加入草稿',addItem,{id:'scan-add'});
  const preview=button('核对交接',review,{id:'preview',class:'primary'});
  const confirm=button('确认整组交接',submit,{id:'confirm',class:'primary'});
  const feedback=node('p','请扫描货件并核对',{id:'scan-status',role:'status'});
  const selection=node('div','',{id:'scanned'});
  const panel=node('div');
  const handoverBox=node('div','',{id:'shift-handover'});
  const holder=node('div','',{class:'fields shift-fields'});
  const controller=new AbortController();
  let lines=saved?.lines ?? [];
  let ready=saved?.pending ?? null;
  let busy=false;
  let ended=false;
  let invalid=false;

  function stationRow() {
    return stations.find(item=>item.id===station.value) ?? stations[0] ?? {id:station.value,offset:0,label:station.value};
  }

  function shiftItems(stationId) {
    return allShifts.filter(item=>item.station===stationId)
      .map(item=>({id:item.id,label:item.label+' '+shiftRangeText(item)}));
  }

  function currentContext() {
    const at=clock.valueAsNumber;
    if (!Number.isInteger(at) || at<0 || at>10080) return null;
    return shiftContext(allShifts,stationRow(),at,shift.value || null,bizDate.value || null);
  }

  function renderHint(ctx) {
    hint.classList.remove('is-warn');
    if (!ctx) {
      hint.textContent='请输入有效的 UTC 业务分钟以确定办理地日期与当班班段';
      return;
    }
    const bits=['办理地 '+ctx.local.text+'（'+ctx.local.date+'）',
      '负责班段 '+(ctx.shiftLabel ?? '未登记')];
    if (ctx.nextHandover) {
      bits.push('将于 '+ctx.nextHandover.time+' 交接给「'+(ctx.nextHandover.label ?? '新班')+
        '」（业务分钟 '+ctx.nextHandover.at+'）');
    }
    if (ctx.issue) {
      hint.classList.add('is-warn');
      hint.textContent=ctx.issue.message;
    } else {
      hint.textContent=bits.join(' · ');
    }
  }

  function syncShift({adopt}={adopt:true}) {
    fill(shift,shiftItems(station.value));
    if (saved?.shift && !shift.dataset.restored) {
      if ([...shift.options].some(item=>item.value===saved.shift)) shift.value=saved.shift;
      shift.dataset.restored='1';
    }
    const ctx=currentContext();
    if (adopt && ctx?.responsible) {
      if (shift.value!==ctx.shift) shift.value=ctx.shift;
      if (!bizDate.value || bizDate.value!==ctx.bizDate) bizDate.value=ctx.bizDate;
    }
    renderHint(currentContext());
    return currentContext();
  }

  function showShiftIssue(issue) {
    handoverBox.replaceChildren();
    if (!issue) return;
    const card=node('section','',{class:'handover-card',id:'shift-handover-card','data-code':issue.code});
    card.append(node('h3','跨班核对：需要交给当前负责班段'));
    card.append(node('p',issue.message));
    if (issue.handoff) {
      const target=allShifts.find(item=>item.id===issue.handoff.shift);
      const go=button('交给「'+(target?.label ?? issue.handoff.shift)+'」并重新核对',
        ()=>applyHandoff(issue.handoff),{id:'shift-transfer',class:'primary'});
      card.append(go);
      card.append(node('p','草稿中的货件与动作保持不变，仅切换班段与业务日期。',{class:'handover-note'}));
    } else {
      card.append(node('p','请在上方选择当前负责的班段和明确业务日期后重新核对。',{class:'handover-note'}));
    }
    handoverBox.append(card);
  }

  function clearShiftIssue() {
    handoverBox.replaceChildren();
  }

  function applyHandoff(handoff) {
    station.value=handoff.station;
    fill(shift,shiftItems(handoff.station));
    shift.value=handoff.shift;
    bizDate.value=handoff.bizDate;
    clock.value=String(handoff.at);
    const at=clock.valueAsNumber;
    invalid=!Number.isInteger(at) || at<0 || at>10080;
    stamp.textContent=invalid?'请输入有效的分钟数':minuteText(at);
    renderHint(currentContext());
    edit({keepIssue:true});
    void review();
  }

  function snapshot() {
    return {station:station.value,at:clock.valueAsNumber,lines:structuredClone(lines),
      shift:shift.value || null,bizDate:bizDate.value || null};
  }

  function buttons() {
    if (ended) return;
    for (const input of [station,clock,barcode,action,shift,bizDate,add,...selection.querySelectorAll('button')]) {
      input.disabled=busy;
    }
    reason.disabled=busy || action.value!=='hold';
    preview.disabled=busy || !lines.length || invalid;
    confirm.disabled=busy || !ready || invalid;
  }

  function edit(options={}) {
    ready=null;
    const at=clock.valueAsNumber;
    invalid=!Number.isInteger(at) || at<0 || at>10080;
    stamp.textContent=invalid?'请输入有效的分钟数':minuteText(at);
    panel.replaceChildren();
    if (!options.keepIssue) clearShiftIssue();
    feedback.textContent='草稿已变动，请重新核对';
    savePending(storage,snapshot(),ready);
    renderHint(currentContext());
    render();
  }

  function render() {
    selection.replaceChildren();
    if (lines.length) {
      selection.append(listTable(['标签','动作','操作'],lines.map((item,index)=>{
        const cell=node('td');
        cell.append(button('移除',()=>{lines.splice(index,1);edit();},{'aria-label':'移除 '+item.barcode}));
        return [item.barcode,actionLabel[item.action],cell];
      })));
    }
    buttons();
  }

  function addItem() {
    const normalized=barcode.value.normalize('NFKC').trim().toUpperCase();
    if (!/^C\d{5}$/.test(normalized)) {
      feedback.textContent='请扫描形如 C10001 的标签';
      return;
    }
    if (lines.length>=16 || lines.some(row=>row.barcode===normalized)) {
      feedback.textContent=lines.length>=16?'同组最多十六票':'该标签已在草稿中';
      return;
    }
    const value=action.value==='hold' ? reason.value : action.value==='release' ? 'cleared' : '';
    lines.push({barcode:normalized,action:action.value,reason:value});
    barcode.value='';
    edit();
    barcode.focus();
  }

  function explain(view) {
    const result=node('section','',{id:'scan-preview','data-ready':view.ready});
    result.append(resultRows(view));
    panel.replaceChildren(result);
  }

  async function review() {
    if (busy || ended) return;
    busy=true;
    ready=null;
    buttons();
    feedback.textContent='正在核对';
    performance.mark('preview-request');
    try {
      const view=await api('/api/preview',{data:snapshot(),signal:controller.signal});
      if (ended) return;
      explain(view);
      if (view.shiftIssue) showShiftIssue(view.shiftIssue); else clearShiftIssue();
      if (view.ready) ready={requestId:'op-'+crypto.randomUUID(),draft:view.draft,proof:view.proof};
      feedback.textContent=view.ready?'已核对，可确认':(view.shiftIssue?'班段需要交接，请按提示转交':'有货件暂不能交接');
      savePending(storage,snapshot(),ready);
      performance.mark('preview-ready');
    } catch (error) {
      if (!ended) feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  async function submit() {
    if (!ready || busy) return;
    busy=true;
    buttons();
    feedback.textContent='正在保存整组';
    performance.mark('confirm-request');
    try {
      const view=await api('/api/confirm',{data:ready,signal:controller.signal});
      if (ended) return;
      clearShiftIssue();
      panel.replaceChildren(receipt(view));
      ready=null;
      lines=[];
      savePending(storage,snapshot(),ready);
      feedback.textContent=view.repeated?'已找回此前保存的凭证':'本组交接已确认';
      render();
      await context.refresh();
      performance.mark('confirm-ready');
    } catch (error) {
      if (ended) return;
      if (error.code==='DRAFT_CHANGED') {
        ready=null;
        explain(error.detail);
        if (error.detail?.shiftIssue) showShiftIssue(error.detail.shiftIssue);
        feedback.textContent=error.detail?.shiftIssue ?
          '旧草稿已超出负责班段，请交给新班继续' : '货态已有变化，请核对后重新确认';
        savePending(storage,snapshot(),null);
      } else feedback.textContent=error.message;
    } finally {
      busy=false;
      buttons();
    }
  }

  holder.append(label('负责站点',station),label('UTC 业务分钟',clock),stamp,
    label('当班班段（人工登记）',shift),label('明确业务日期',bizDate),hint);
  host.replaceChildren(holder,label('货件扫码',barcode),label('动作',action),label('暂停原因',reason),add,
    selection,preview,confirm,feedback,panel,handoverBox);
  station.addEventListener('change',()=>{
    fill(shift,shiftItems(station.value));
    syncShift({adopt:true});
    edit();
  });
  clock.addEventListener('input',()=>{
    syncShift({adopt:true});
    edit();
  });
  shift.addEventListener('change',()=>{
    renderHint(currentContext());
    edit();
  });
  bizDate.addEventListener('change',()=>{
    renderHint(currentContext());
    edit();
  });
  action.addEventListener('change',buttons);
  barcode.addEventListener('keydown',event=>{if (event.key==='Enter') addItem();});
  syncShift({adopt:!saved});
  if (ready) feedback.textContent='已恢复核对请求，可按原编号确认或找回结果';
  render();
  return ()=>{ended=true;controller.abort();};
}export{openScans};