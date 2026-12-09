import {code, fields, integer, requireCargo} from './schema.js';
import {segmentsOverlap, shiftContext as resolveContext} from './clock.js';

export {
  CYCLE_ANCHOR_MS, localCivil, fmtMinuteOfDay, bizDayRange, dateDayIndex,
  segmentContains, shiftContext,
} from './clock.js';

// 人工班段：由班组按站点登记的当地当班区间（可跨午夜），与航段有效窗口互不替代——
// 航段窗口仍由 handoff.advance 强制校验，班段只决定动作的责任归属与台账班次。
export function segmentOf(input, stations, {idRequired = true} = {}) {
  fields(input,['id','station','label','start','end'],'班段');
  const station = code(input.station, '站点');
  requireCargo(stations.has(station), 'STATION', '班段所属站点不存在', 404);
  let id = null;
  if (typeof input.id === 'string' && input.id.length > 0) id = code(input.id, '班段编号');
  requireCargo(!idRequired || id, 'SHIFT', '班段编号缺失');
  const label = input.label;
  requireCargo(typeof label === 'string' && label.trim().length > 0 && label.length <= 40,
    'SHIFT', '班段名称无效');
  const start = integer(input.start, 0, 1439, '班段开始当地分钟');
  const end = integer(input.end, 0, 1439, '班段结束当地分钟');
  requireCargo(start !== end, 'SHIFT', '班段起止时间不能相同');
  return {id, station, label: label.trim(), start, end};
}

export function createCatalog(stations, items) {
  requireCargo(Array.isArray(items) && items.length > 0 && items.length <= 200,
    'SHIFT', '班段目录数量无效');
  const catalog = new Map();
  for (const item of items) {
    const segment = segmentOf(item, stations);
    requireCargo(!catalog.has(segment.id), 'SHIFT', '班段编号重复');
    for (const other of catalog.values()) {
      if (other.station === segment.station && segmentsOverlap(other, segment)) {
        throw new Error('班段时间与「' + other.label + '」重叠');
      }
    }
    catalog.set(segment.id, segment);
  }
  return catalog;
}

// 登记（或按原编号重录）一个人工班段；同站其它班段不得与它时间重叠。
export function recordSegment(catalog, stations, input) {
  const segment = segmentOf(input, stations, {idRequired: false});
  if (!segment.id) {
    segment.id = 'shift-' + globalThis.crypto.randomUUID().replaceAll('-', '');
  }
  for (const other of catalog.values()) {
    if (other.id === segment.id) continue;
    if (other.station === segment.station && segmentsOverlap(other, segment)) {
      requireCargo(false, 'SHIFT_OVERLAP',
        '班段时间与「' + other.label + '」重叠，请先调整或替换该班段', 409,
        {conflict: other.id});
    }
  }
  catalog.set(segment.id, segment);
  return segment;
}

export function catalogList(catalog, station = '') {
  const rows = [...catalog.values()].filter(item => !station || item.station === station);
  return rows.sort((a, b) => a.station.localeCompare(b.station) || a.start - b.start ||
    a.id.localeCompare(b.id));
}

export function attributionFor(catalog, stations, draft) {
  const station = stations.get(draft.station);
  return resolveContext(catalog, station, draft.at, draft.shift ?? null, draft.bizDate ?? null);
}
