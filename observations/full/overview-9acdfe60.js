function node(tag,text='',attrs={}) {
  const element=document.createElement(tag);
  element.textContent=text;
  for (const [name,value] of Object.entries(attrs)) element.setAttribute(name,value);
  return element;
}

function button(text,run,attrs={}) {
  const element=node('button',text,{type:'button',...attrs});
  element.addEventListener('click',run);
  return element;
}

function label(title,control) {
  const wrap=node('label',title);
  wrap.append(control);
  return wrap;
}

function select(id,items) {
  const control=node('select','',{id});
  fill(control,items);
  return control;
}

function fill(control,items) {
  const selected=control.value;
  control.replaceChildren(...items.map(({id,label})=>node('option',label,{value:id})));
  if (items.some(option=>option.id===selected)) control.value=selected;
}

function listTable(headers,rows) {
  const table=node('table');
  const titles=node('tr');
  for (const header of headers) titles.append(node('th',header,{scope:'col'}));
  const thead=node('thead');
  thead.append(titles);
  const tbody=node('tbody');
  for (const values of rows) {
    const row=node('tr');
    for (const value of values) row.append(value instanceof HTMLElement ? value : node('td',String(value)));
    tbody.append(row);
  }
  table.append(thead,tbody);
  return table;
}

async function api(path,{signal,data}={}) {
  const answer=await fetch(path,{
    signal,
    ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{}),
  });
  const body=await answer.json();
  if (!answer.ok) throw Object.assign(new Error(body.message),body,{status:answer.status});
  return body;
}function minuteText(value) {
  const day=Math.floor(value/1440)+1;
  const hour=Math.floor((value%1440)/60).toString().padStart(2,'0');
  const minutes=(value%60).toString().padStart(2,'0');
  return '第'+day+'日 '+hour+':'+minutes+' UTC';
}

const phaseLabel=Object.freeze({waiting:'待装机',airborne:'已交运',arrived:'中转已收',
  held:'暂停办理',finished:'到站结清'});
const actionLabel=Object.freeze({load:'装机交运',receive:'到站接收',hold:'转暂停',release:'复核解封'});
const kindLabel=Object.freeze({standard:'普货',cool:'温控',priority:'优先'});const list=document.querySelector('#queue');
const form=document.querySelector('#filters');
const status=document.querySelector('#queue-status');
const sheet=document.querySelector('#side');
const scanOpen=document.querySelector('#scan-open');
const recordsOpen=document.querySelector('#records-open');
let filters;
let inFlight;
let generation=0;
let dispose=()=>{};
let restoreFocus;
let revision=-1;

function installOptions() {
  for (const [name,group,text] of [
    ['station','stations','全部站点'],['phase','phases','全部货态'],['kind','kinds','全部货类'],
  ]) {
    fill(document.getElementById(name),[{id:'',label:text},...filters[group]]);
  }
}

function render(data) {
  const stations=new Map(filters.stations.map(row=>[row.id,row.label]));
  const cards=document.createDocumentFragment();
  for (const row of data.rows) {
    const item=node('article','',{'data-cargo':row.id,'data-phase':row.phase});
    const open=button('查看流转',event=>panel('detail',event.currentTarget,row.id),
      {'data-detail':row.id,'aria-label':'查看流转 '+row.title});
    const meta=node('div','',{class:'cargo-meta'});
    meta.append(node('span',row.barcode),node('span',row.leg));
    const text=node('p',kindLabel[row.kind]+' · '+row.pieces+' 箱 · '+stations.get(row.pending));
    item.append(meta,node('h2',row.title),text,node('p',phaseLabel[row.phase],{class:'phase'}),open);
    cards.append(item);
  }
  if (!data.rows.length) cards.append(node('p','没有匹配货件'));
  list.replaceChildren(cards);
  list.dataset.revision=data.revision;
  status.textContent='共 '+data.rows.length+' 票，待装机 '+data.stats.waiting+' 票，暂停 '+data.stats.held+' 票';
}

async function refresh() {
  inFlight?.abort();
  const controller=inFlight=new AbortController();
  const params=new URLSearchParams(['station','kind','phase','term'].map(key=>[key,document.getElementById(key).value]));
  try {
    const data=await api('/api/queue?'+params,{signal:controller.signal});
    if (inFlight!==controller || data.revision<revision) return;
    revision=data.revision;
    render(data);
    if (document.body.dataset.ready!=='true') {
      document.body.dataset.ready='true';
      performance.mark('queue-ready');
    }
  } catch (error) {
    if (error.name!=='AbortError' && inFlight===controller) status.textContent=error.message;
  }
}

function hide() {
  generation++;
  dispose();
  dispose=()=>{};
  if (sheet.open) sheet.close();
  sheet.replaceChildren();
  delete sheet.dataset.mode;
  if (restoreFocus?.isConnected) restoreFocus.focus();
  else if (restoreFocus) scanOpen.focus();
}

async function panel(kind,trigger,id) {
  hide();
  restoreFocus=trigger;
  const turn=generation;
  const heading=node('h2',kind==='work'?'办理交接':kind==='detail'?'货件流转':'交接凭证',{id:'panel-title'});
  const anchor=node('div','',{class:'panel-bar'});
  anchor.append(heading,button('关闭',hide,{id:'dismiss'}));
  const body=node('div');
  body.append(node('p','正在打开',{role:'status'}));
  sheet.replaceChildren(anchor,body);
  sheet.showModal();
  sheet.dataset.mode='loading';
  performance.mark(kind+'-request');
  try {
    const feature=kind==='work' ? await Promise.resolve().then(function(){return scans}) : await Promise.resolve().then(function(){return evidence});
    if (turn!==generation) return;
    const context={filters,id,refresh,station:document.querySelector('#station').value};
    dispose=kind==='work' ? feature.openScans(body,context) :
      kind==='detail' ? feature.openDetail(body,context) : feature.openRecords(body,context);
    sheet.dataset.mode=kind;
    performance.mark(kind+'-ready');
  } catch (error) {
    if (turn===generation) body.replaceChildren(node('p',error.message,{role:'alert'}));
  }
}

async function start() {
  try {
    filters=await api('/api/options');
    installOptions();
    await refresh();
    scanOpen.disabled=false;
    recordsOpen.disabled=false;
  } catch (error) {
    status.textContent=error.message;
  }
}

scanOpen.disabled=recordsOpen.disabled=true;
scanOpen.addEventListener('click',event=>panel('work',event.currentTarget));
recordsOpen.addEventListener('click',event=>panel('records',event.currentTarget));
sheet.addEventListener('cancel',event=>{event.preventDefault();hide();});
form.addEventListener('submit',event=>{event.preventDefault();void refresh();});
void start();// 固定偏移的办理地民用时刻与人工班段解析。
// 该模块不依赖 Node 内置模块，可同时被服务端与按需加载的浏览器脚本使用。
//
// 业务时刻 at 是从合成运营周期第 1 日 00:00 UTC（锚定 2026-12-09）起算的分钟数；
// 站点 offset 是相对 UTC 的固定分钟偏移（郑州 +480，卢森堡/布达佩斯 +60）。
// 同一实际时刻在不同站点对应不同的当地自然日，这里全部按办理地固定偏移换算。

const CYCLE_ANCHOR_MS = Date.UTC(2026, 11, 9); // 2026-12-09T00:00:00Z

function pad2(value) {
  return String(value).padStart(2, '0');
}

function fmtMinuteOfDay(minute) {
  const normalized = ((minute % 1440) + 1440) % 1440;
  return pad2(Math.floor(normalized / 60)) + ':' + pad2(normalized % 60);
}

// 把业务分钟 + 站点偏移换算成办理地民用日历分量。
function localCivil(at, offset) {
  const shiftedMinutes = at + offset;
  const date = new Date(CYCLE_ANCHOR_MS + shiftedMinutes * 60000);
  const year = date.getUTCFullYear();
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  const minuteOfDay = hour * 60 + minute;
  const dayIndex = Math.floor(shiftedMinutes / 1440);
  const dateText = year + '-' + month + '-' + day;
  const time = pad2(hour) + ':' + pad2(minute);
  return {
    date: dateText, time, minuteOfDay, dayIndex,
    text: dateText + ' ' + time,
  };
}

// 班段以当地分钟-of-day 表示；start<end 为同日段，start>end 为跨午夜段，
// 半开区间 [start,end)，接班临界整点归新班（例如 09:00 属于白班）。
function segmentContains(segment, minuteOfDay) {
  const t = ((minuteOfDay % 1440) + 1440) % 1440;
  if (segment.start < segment.end) return t >= segment.start && t < segment.end;
  if (segment.start > segment.end) return t >= segment.start || t < segment.end;
  return true; // 起止相同视为全天（登记层会拒绝这种配置）
}

function responsibleSegments(shifts, stationId, at, offset) {
  const minuteOfDay = localCivil(at, offset).minuteOfDay;
  return shifts.filter(segment => segment.station === stationId &&
    segmentContains(segment, minuteOfDay));
}

function shiftedBoundaryAt(at, offset, boundaryMinute, mode) {
  const shifted = at + offset;
  const dayBase = Math.floor(shifted / 1440) * 1440;
  let candidate = dayBase + boundaryMinute;
  if (mode === 'start') {
    // 最近一个已经发生（含当前整点）的班段开始时刻。
    if (candidate > shifted) candidate -= 1440;
  } else {
    // 最近一个严格晚于当前时刻的班段结束（接班）时刻。
    if (candidate <= shifted) candidate += 1440;
  }
  return candidate - offset; // 换回 UTC 业务分钟
}

function summary(segment) {
  if (!segment) return null;
  return {id: segment.id, station: segment.station, label: segment.label,
    start: segment.start, end: segment.end,
    startText: fmtMinuteOfDay(segment.start), endText: fmtMinuteOfDay(segment.end),
    crossesMidnight: segment.start > segment.end};
}

function boundaryInfo(at, offset, boundaryAt) {
  const local = localCivil(boundaryAt, offset);
  return {at: boundaryAt, date: local.date, time: local.time, text: local.text};
}

// 综合解析一张草稿应归属的班段与业务日期，并给出跨班交接信息。
// declaredShift / bizDate 为班组在草稿中人工登记的内容；缺省表示沿用推算归属。
function shiftContext(shifts, station, at, declaredShift = null, bizDate = null) {
  const list = [...shifts.values()];
  const local = localCivil(at, station.offset);
  const hits = responsibleSegments(list, station.id, at, station.offset);
  const overlap = hits.length > 1;
  const responsible = overlap ? null : (hits[0] ?? null);
  const declared = declaredShift ? (list.find(item => item.id === declaredShift) ?? null) : null;

  const context = {
    station: station.id, at, local,
    shift: responsible?.id ?? null,
    shiftLabel: responsible?.label ?? null,
    bizDate: local.date,
    responsible: summary(responsible),
    declared: summary(declared),
    issue: null,
    handoff: responsible ? {station: station.id, at, shift: responsible.id, bizDate: local.date} : null,
    crossedBoundary: null,
    nextHandover: null,
  };

  if (overlap) {
    context.issue = {
      code: 'SHIFT_OVERLAP',
      message: '该时刻有多个已登记班段同时负责，请先整理班段时间',
      declared: context.declared, responsible: context.responsible, local,
      boundary: null, handoff: null,
    };
    return context;
  }

  if (declaredShift && !declared) {
    context.issue = {
      code: 'SHIFT_UNKNOWN',
      message: '登记的班段不存在或不属于该站点，请选择当前负责班段',
      declared: {id: declaredShift}, responsible: context.responsible, local,
      boundary: null, handoff: context.handoff,
    };
    return context;
  }

  if (declared && responsible && declared.id !== responsible.id) {
    const boundaryAt = shiftedBoundaryAt(at, station.offset, responsible.start, 'start');
    const boundary = boundaryInfo(at, station.offset, boundaryAt);
    context.crossedBoundary = boundary;
    context.issue = {
      code: 'SHIFT_HANDOVER',
      message: '草稿登记的「' + declared.label + '」已超出负责时间；' + local.text +
        ' 起由「' + responsible.label + '」负责（接班临界 ' + boundary.time +
        ' 当地 / 业务分钟 ' + boundary.at + '）。请把本组货件交给「' + responsible.label +
        '」按业务日期 ' + local.date + ' 继续核对。',
      reason: 'declared-shift',
      declared: context.declared, responsible: context.responsible, local,
      boundary, handoff: context.handoff,
    };
    return context;
  }

  if (!responsible) {
    context.issue = {
      code: 'SHIFT_UNASSIGNED',
      message: local.text + ' 没有登记中的负责班段，请先按站点记录人工班段',
      declared: context.declared, responsible: null, local,
      boundary: null, handoff: null,
    };
    return context;
  }

  if (bizDate && bizDate !== local.date) {
    context.issue = {
      code: 'SHIFT_DATE',
      message: '登记业务日期 ' + bizDate + ' 与办理地当地日期 ' + local.date +
        ' 不一致；同一实际时刻在办理地应为 ' + local.date,
      reason: 'biz-date',
      declared: context.declared, responsible: context.responsible, local,
      boundary: null, handoff: context.handoff,
    };
    return context;
  }

  // 正常归属：给出下一次接班临界，便于班组在临界前完成核对。
  const nextAt = shiftedBoundaryAt(at, station.offset, responsible.end, 'end');
  const nextLocal = localCivil(nextAt, station.offset);
  const nextOwner = responsibleSegments(list, station.id, nextAt, station.offset)[0] ?? null;
  context.nextHandover = {
    at: nextAt, date: nextLocal.date, time: nextLocal.time, text: nextLocal.text,
    label: nextOwner?.label ?? null, id: nextOwner?.id ?? null,
  };
  return context;
}const key='cargo-handoff-draft-v1';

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
}var scans=/*#__PURE__*/Object.freeze({__proto__:null,openScans:openScans});function stationName(stations,id) {
  return stations.find(item=>item.id===id)?.label ?? id;
}

function stationOffset(stations,id) {
  return stations.find(item=>item.id===id)?.offset ?? 0;
}

function localAt(stations,record) {
  if (record.bizDate && record.localTime) return record.bizDate+' '+record.localTime;
  return localCivil(record.at,stationOffset(stations,record.station)).text;
}

function showCargo(host,record,stations) {
  const {shipment,position,trail,legs}=record;
  const status=node('p',phaseLabel[position.phase]+' · '+stationName(stations,position.custodian),
    {id:'detail-current','data-phase':position.phase});
  const path=listTable(['航段','发到站','接收窗口'],legs.map(leg=>[
    leg.id,stationName(stations,leg.from)+' → '+stationName(stations,leg.to),
    minuteText(leg.arrival)+' 至 '+minuteText(leg.lastReceive),
  ]));
  const rows=trail.map(item=>[item.number,actionLabel[item.action],
    phaseLabel[item.now],minuteText(item.at)+'｜'+(item.bizDate?item.bizDate+' '+item.localTime:'当地时刻待补'),
    item.shiftLabel ?? '—',item.reason || '—']);
  host.replaceChildren(node('h3',shipment.title),
    node('p',shipment.barcode+' · '+kindLabel[shipment.kind]+' · '+shipment.pieces+' 箱 · '+shipment.ref),
    status,path,node('h3','已确认流转'),rows.length ?
      listTable(['凭证','动作','阶段','UTC 时刻 / 办理地当地','当班班段','原因'],rows) :
      node('p','暂无已确认交接'));
}

function openDetail(host,{id,filters}) {
  const controller=new AbortController();
  host.replaceChildren(node('p','正在查询货件',{role:'status'}));
  api('/api/cargo/'+encodeURIComponent(id),{signal:controller.signal}).then(view=>{
    if (controller.signal.aborted) return;
    showCargo(host,view,filters.stations);
    performance.mark('cargo-data-ready');
  }).catch(error=>{
    if (!controller.signal.aborted) host.replaceChildren(node('p',error.message,{role:'alert'}));
  });
  return ()=>controller.abort();
}

function openRecords(host,{station,filters}) {
  let listController=new AbortController();
  const first=node('p','正在读取凭证',{role:'status'});
  const recent=node('div');
  const panel=node('section','',{id:'evidence-result'});
  const balances=node('section','',{id:'station-balance'});
  const choice=select('balance-station',filters.stations);
  if (station) choice.value=station;
  const start=node('input','',{id:'balance-first',type:'number',min:0,max:10080,value:0});
  const end=node('input','',{id:'balance-last',type:'number',min:0,max:10080,value:1440});
  const bizDate=node('input','',{id:'balance-bizdate',type:'date'});
  const run=button('核对站点台账',balance,{id:'balance'});
  const field=node('div','',{class:'fields'});
  field.append(label('站点',choice),label('起始分钟(UTC)',start),label('截止分钟(UTC)',end),
    label('业务日期(按当地日)',bizDate),run);

  const logShift=select('log-shift',[{id:'',label:'全部班段'},
    ...(filters.shifts ?? []).map(item=>({id:item.id,label:stationName(filters.stations,item.station)+' · '+item.label}))]);
  const logDate=node('input','',{id:'log-bizdate',type:'date'});
  const logField=node('div','',{class:'fields log-filters'});
  logField.append(label('凭证班段',logShift),label('凭证业务日期',logDate),
    node('p','按办理地当地日期与负责班段筛选历史凭证',{class:'filter-hint'}));

  // 人工班段登记：按站点记录当地当班区间，跨午夜段把结束时间记为 00:00。
  const editStation=select('shift-edit-station',filters.stations);
  const editId=node('input','',{id:'shift-edit-id',type:'text',maxlength:48,
    placeholder:'编号（留空自动生成；填既有编号可重录）',autocomplete:'off'});
  const editLabel=node('input','',{id:'shift-edit-label',type:'text',maxlength:40,
    placeholder:'例如 郑州机动班',autocomplete:'off'});
  const editStart=node('input','',{id:'shift-edit-start',type:'time',value:'09:00'});
  const editEnd=node('input','',{id:'shift-edit-end',type:'time',value:'18:00'});
  const editSave=button('登记班段',saveShift,{id:'shift-edit-save',class:'primary'});
  const editStatus=node('p','班段为站点人工排班；与同站其它班段时间重叠时会被拒绝。',
    {id:'shift-edit-status',role:'status',class:'filter-hint'});
  const editorField=node('div','',{class:'fields'});
  editorField.append(label('站点',editStation),label('班段编号',editId),label('班段名称',editLabel),
    label('开始(当地)',editStart),label('结束(当地)',editEnd),editSave);
  const shiftEditor=node('section','',{id:'shift-editor'});
  shiftEditor.append(node('h3','人工班段登记（按站点）'),editorField,editStatus);

  function minuteOfTime(value) {
    const match=/^(\d{2}):(\d{2})$/.exec(value ?? '');
    return match ? Number(match[1])*60+Number(match[2]) : null;
  }
  function refreshLogShiftOptions() {
    fill(logShift,[{id:'',label:'全部班段'},
      ...(filters.shifts ?? []).map(item=>({id:item.id,
        label:stationName(filters.stations,item.station)+' · '+item.label+' '+
          fmtMinuteOfDay(item.start)+'–'+fmtMinuteOfDay(item.end)}))]);
  }
  async function saveShift() {
    const start=minuteOfTime(editStart.value);
    const end=minuteOfTime(editEnd.value);
    if (!editLabel.value.trim() || start===null || end===null) {
      editStatus.textContent='请填写班段名称和有效的当地起止时间';
      return;
    }
    if (start===end) { editStatus.textContent='班段起止时间不能相同（跨午夜请把结束记为 00:00）'; return; }
    editSave.disabled=true;
    editStatus.textContent='正在登记班段';
    try {
      const payload={station:editStation.value,label:editLabel.value.trim(),start,end};
      if (editId.value.trim()) payload.id=editId.value.trim();
      const view=await api('/api/shifts',{data:payload});
      filters.shifts=view.shifts;
      refreshLogShiftOptions();
      editLabel.value='';
      editId.value='';
      editStatus.textContent='已登记「'+view.shift.label+'」（编号 '+view.recorded+'），当前目录共 '+
        view.shifts.length+' 段；办理交接时会按该班段核对责任归属。';
    } catch (error) {
      editStatus.textContent='登记失败：'+error.message;
    } finally {
      editSave.disabled=false;
    }
  }

  async function balance() {
    balanceRequest?.abort();
    const controller=balanceRequest=new AbortController();
    const args=new URLSearchParams({station:choice.value,first:start.value,last:end.value});
    if (bizDate.value) args.set('bizDate',bizDate.value);
    balances.replaceChildren(node('p','正在核对台账'));
    try {
      const view=await api('/api/balance?'+args,{signal:controller.signal});
      if (controller.signal.aborted) return;
      const shifts=view.activity.map(row=>[actionLabel[row.id],row.tickets,row.pieces]);
      const unclosed=view.overdue.map(row=>[phaseLabel[row.id],row.tickets,row.pieces]);
      const exceptions=view.held.map(row=>[row.barcode,row.reason,minuteText(row.since),row.leg]);
      const range=view.dayRange ?
        '业务日期 '+view.bizDate+' 对应 UTC 分钟 '+view.first+'–'+view.last+
          (view.dayRange.clamped?'（已按演示周期夹紧）':'') :
        'UTC 分钟 '+view.first+'–'+view.last;
      balances.replaceChildren(node('p','台账版本 '+view.revision+' · '+range+' · 本区间正式凭证 '+view.receiptCount+' 份'),
        listTable(['班次动作','票次','箱次'],shifts),
        listTable(['当前逾期货态','票数','箱数'],unclosed),
        listTable(['暂停标签','原因','暂停开始','航段'],exceptions));
      balances.dataset.revision=view.revision;
    } catch (error) {
      if (!controller.signal.aborted) balances.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }
  let balanceRequest;
  async function open(number) {
    request?.abort();
    const controller=request=new AbortController();
    panel.replaceChildren(node('p','正在读取明细'));
    try {
      const selected=await api('/api/custody/'+number,{signal:controller.signal});
      if (controller.signal.aborted) return;
      const attribution=node('p','',{id:'evidence-attribution'});
      attribution.textContent='负责班段 '+(selected.shiftLabel ?? '—')+' · 业务日期 '+(selected.bizDate ?? '—')+
        ' · 办理地当地 '+(selected.bizDate?selected.bizDate+' '+(selected.localTime ?? ''):localAt(filters.stations,selected))+
        ' · UTC '+minuteText(selected.at);
      panel.replaceChildren(node('h3',selected.number),attribution,
        listTable(['标签','动作','结束阶段','责任方'],
          selected.events.map(row=>[row.barcode,actionLabel[row.action],phaseLabel[row.after.phase],
            stationName(filters.stations,row.after.custodian)])),
        node('a','下载凭证 CSV',{href:'/api/custody/'+number+'.csv',download:''}));
      panel.dataset.receipt=number;
    } catch (error) {
      if (!controller.signal.aborted) panel.replaceChildren(node('p',error.message,{role:'alert'}));
    }
  }
  let request;

  async function loadJournal() {
    listController.abort();
    listController=new AbortController();
    const controller=listController;
    first.textContent='正在读取凭证';
    const args=new URLSearchParams({station,limit:'50'});
    if (logShift.value) args.set('shift',logShift.value);
    if (logDate.value) args.set('bizDate',logDate.value);
    try {
      const items=await api('/api/custody?'+args,{signal:controller.signal});
      if (controller.signal.aborted) return;
      first.textContent=items.length?'近 '+items.length+' 份凭证（按当地日期与班段归属）':'该条件下暂无凭证';
      recent.replaceChildren(...items.map(item=>button(
        item.number+' · '+item.count+' 票'+(item.shiftLabel?' · '+item.shiftLabel+' '+item.bizDate+' '+item.localTime:''),
        ()=>open(item.number),{'data-evidence':item.number,'data-shift':item.shift ?? '',
          'data-bizdate':item.bizDate ?? ''})));
      performance.mark('log-data-ready');
    } catch (error) {
      if (!controller.signal.aborted) first.textContent=error.message;
    }
  }

  host.replaceChildren(first,recent,panel,node('h3','历史凭证（按当地班次）'),logField,
    node('h3','站点班次台账'),field,balances,shiftEditor);
  logShift.addEventListener('change',loadJournal);
  logDate.addEventListener('change',loadJournal);
  void loadJournal();
  return ()=>{listController.abort();request?.abort();balanceRequest?.abort();};
}var evidence=/*#__PURE__*/Object.freeze({__proto__:null,openDetail:openDetail,openRecords:openRecords});