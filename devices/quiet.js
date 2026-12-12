import {deskBy} from './catalog.js';

export function overlaps(left, right) {
  return left.from < right.through && right.from < left.through;
}

export function neighboring(deskId) {
  const desk = deskBy(deskId);
  return desk ? desk.neighbors.map(deskBy) : [];
}

// 相邻体验位当前持有的安静时段
export function neighborQuiet(deskId, groups) {
  return neighboring(deskId).map(desk => {
    const row = groups.find(group => group.id === desk.id);
    return {id: desk.id, title: desk.title, window: row?.quiet ?? null};
  }).filter(row => row.window);
}

function touching(a, b) {
  return a.from <= b.through && b.from <= a.through;
}

export function mergeRanges(ranges) {
  const sorted = ranges.filter(Boolean).map(range => ({...range})).sort((a, b) => a.from - b.from);
  const result = [];
  for (const range of sorted) {
    const last = result[result.length - 1];
    if (last && touching(last, range)) {
      last.from = Math.min(last.from, range.from);
      last.through = Math.max(last.through, range.through);
    } else {
      result.push(range);
    }
  }
  return result;
}

// 把相邻工位安静时段与申请窗口重叠的片段登记为互扰，已独立完成的片段保留
export function interferenceFrom(deskId, request, groups) {
  const hits = neighborQuiet(deskId, groups)
    .filter(row => overlaps(request, row.window))
    .map(row => ({
      from: Math.max(request.from, row.window.from),
      through: Math.min(request.through, row.window.through),
      source: row.id,
      sourceTitle: row.title,
    }));
  return mergeRanges(hits.map(({source, sourceTitle, ...range}) => range));
}

// 找到本任务范围内、时长不短于申请窗口且与相邻工位安静时段错开的最早可用窗口
export function nextQuiet(deskId, request, groups, limit = request.through) {
  const blocked = neighborQuiet(deskId, groups).map(row => row.window).sort((a, b) => a.from - b.from);
  const duration = request.through - request.from;
  let cursor = 0;
  for (const range of blocked) {
    if (range.from - cursor >= duration) break;
    cursor = Math.max(cursor, range.through);
  }
  // 没有足够空档时，贴住任务范围末端保留一个完整窗口
  const from = Math.min(cursor, Math.max(0, limit - duration));
  return {from, through: Math.min(from + duration, limit)};
}

// 从采样窗口中扣除互扰片段，得到实际可听清的连续范围
export function heardRanges(window, interference) {
  const marks = mergeRanges(interference.filter(range => overlaps(window, range)));
  const ranges = [];
  let cursor = window.from;
  for (const mark of marks) {
    const from = Math.max(cursor, window.from);
    const through = Math.min(mark.from, window.through);
    if (from < through) ranges.push({from, through});
    cursor = Math.max(cursor, mark.through);
  }
  if (cursor < window.through) ranges.push({from: Math.max(cursor, window.from), through: window.through});
  return ranges;
}
