// 固定偏移的办理地民用时刻与人工班段解析。
// 该模块不依赖 Node 内置模块，可同时被服务端与按需加载的浏览器脚本使用。
//
// 业务时刻 at 是从合成运营周期第 1 日 00:00 UTC（锚定 2026-12-09）起算的分钟数；
// 站点 offset 是相对 UTC 的固定分钟偏移（郑州 +480，卢森堡/布达佩斯 +60）。
// 同一实际时刻在不同站点对应不同的当地自然日，这里全部按办理地固定偏移换算。

export const CYCLE_ANCHOR_MS = Date.UTC(2026, 11, 9); // 2026-12-09T00:00:00Z

export function pad2(value) {
  return String(value).padStart(2, '0');
}

export function fmtMinuteOfDay(minute) {
  const normalized = ((minute % 1440) + 1440) % 1440;
  return pad2(Math.floor(normalized / 60)) + ':' + pad2(normalized % 60);
}

// 把业务分钟 + 站点偏移换算成办理地民用日历分量。
export function localCivil(at, offset) {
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

// 业务日期（YYYY-MM-DD）相对周期锚定日的自然日序号。
export function dateDayIndex(bizDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bizDate ?? '');
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(ms)) return null;
  const parsed = new Date(ms);
  if (parsed.getUTCFullYear() !== Number(match[1]) ||
      parsed.getUTCMonth() !== Number(match[2]) - 1 ||
      parsed.getUTCDate() !== Number(match[3])) return null;
  return Math.round((ms - CYCLE_ANCHOR_MS) / 86400000);
}

// 某个业务日期在指定站点对应的 UTC 业务分钟闭开区间 [first, lastInclusive]。
// 演示周期只覆盖 at∈[0,10080]，返回时同时给出原始区间与夹紧结果。
export function bizDayRange(station, bizDate) {
  const dayIndex = dateDayIndex(bizDate);
  if (dayIndex === null) {
    const error = new Error('业务日期格式应为 YYYY-MM-DD');
    error.code = 'INPUT';
    throw error;
  }
  const offset = station.offset;
  const rawFirst = dayIndex * 1440 - offset;
  const rawLast = (dayIndex + 1) * 1440 - offset - 1; // 含端点
  return {
    bizDate,
    first: Math.max(0, rawFirst),
    last: Math.min(10080, rawLast),
    rawFirst, rawLast,
    clamped: rawFirst < 0 || rawLast > 10080,
  };
}

// 班段以当地分钟-of-day 表示；start<end 为同日段，start>end 为跨午夜段，
// 半开区间 [start,end)，接班临界整点归新班（例如 09:00 属于白班）。
export function segmentContains(segment, minuteOfDay) {
  const t = ((minuteOfDay % 1440) + 1440) % 1440;
  if (segment.start < segment.end) return t >= segment.start && t < segment.end;
  if (segment.start > segment.end) return t >= segment.start || t < segment.end;
  return true; // 起止相同视为全天（登记层会拒绝这种配置）
}

export function segmentIntervals(segment) {
  if (segment.start < segment.end) return [[segment.start, segment.end]];
  if (segment.start > segment.end) return [[segment.start, 1440], [0, segment.end]];
  return [[0, 1440]];
}

export function segmentsOverlap(a, b) {
  for (const [aStart, aEnd] of segmentIntervals(a)) {
    for (const [bStart, bEnd] of segmentIntervals(b)) {
      if (aStart < bEnd && bStart < aEnd) return true;
    }
  }
  return false;
}

export function responsibleSegments(shifts, stationId, at, offset) {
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
export function shiftContext(shifts, station, at, declaredShift = null, bizDate = null) {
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
}
