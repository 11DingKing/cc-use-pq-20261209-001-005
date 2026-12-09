const key='cargo-handoff-draft-v1';

const shiftPattern=/^[a-z][a-z0-9-]{0,47}$/;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;

export function readPending(storage) {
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

export function savePending(storage,draft,pending) {
  try {
    if (draft.lines.length || pending) storage.setItem(key,JSON.stringify({...draft,pending}));
    else storage.removeItem(key);
  } catch {
    // The active workspace remains usable with a blocked storage area.
  }
}

export function localStore() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}
