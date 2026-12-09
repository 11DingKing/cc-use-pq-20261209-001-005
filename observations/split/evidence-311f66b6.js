import {n as node,d as api,s as select,b as button,l as label,p as phaseLabel,c as listTable,m as minuteText,a as actionLabel,k as kindLabel,f as fill}from'./overview-8d2906ae.js';import {f as fmtMinuteOfDay,l as localCivil}from'./clock-c09fea79.js';function stationName(stations,id) {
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
}export{openDetail,openRecords};