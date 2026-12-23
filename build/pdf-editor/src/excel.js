// קריאת טבלת ישן/חדש מ-Excel, והתאמת צורת הכתיבה (פסיקים, תאריכים) למה שמופיע במסמך.
import * as XLSX from 'xlsx';

const OLD_RE = /ישן|קיים|נוכחי|\bold\b|before|current/i;
const NEW_RE = /חדש|מעודכן|\bnew\b|after|updated/i;

export function readWorkbook(bytes, name = '') {
  if (!/\.csv$/i.test(name)) return XLSX.read(bytes, { type: 'array', cellNF: true });
  // CSV נקרא כטקסט גולמי: אחרת 05/03/2026 היה מתפרש כתאריך אמריקאי.
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('windows-1255').decode(bytes); }
  return XLSX.read(text.replace(/^\ufeff/, ''), { type: 'string', raw: true });
}

export function sampleWorkbook() {
  const ws = XLSX.utils.aoa_to_sheet([['ערך ישן', 'ערך חדש'], ['ישראל ישראלי', 'דנה לוי'], ['1,000', '2,500']]);
  ws['!cols'] = [{ wch: 28 }, { wch: 28 }];
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  XLSX.utils.book_append_sheet(wb, ws, 'החלפות');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

const clean = s => String(s ?? '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

function toCell(c, date1904) {
  if (!c || c.v == null || c.t === 'e' || c.t === 'z') return { kind: 'empty', text: '' };
  if (c.t === 'n') {
    if (c.z && XLSX.SSF.is_date(c.z)) {
      const d = XLSX.SSF.parse_date_code(c.v, { date1904 });
      if (d && d.y && c.v >= 1) return { kind: 'date', y: d.y, m: d.m, d: d.d, text: fmtDate(d, DATE_STYLES[0]) };
    }
    return { kind: 'number', v: c.v, w: clean(c.w ?? c.v), text: clean(c.w ?? c.v) };
  }
  return { kind: 'text', text: clean(c.w ?? c.v) };
}

export function readSheet(wb, sheetName) {
  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) return { columns: [], grid: [], firstRow: 0, oldCol: -1, newCol: -1 };
  const r = XLSX.utils.decode_range(ws['!ref']), d1904 = !!wb.Workbook?.WBProps?.date1904;
  const grid = [];
  for (let R = r.s.r; R <= r.e.r; R++) {
    const row = [];
    for (let C = r.s.c; C <= r.e.c; C++) row.push(toCell(ws[XLSX.utils.encode_cell({ r: R, c: C })], d1904));
    if (row.some(c => c.kind !== 'empty')) grid.push({ n: R + 1, cells: row });
  }
  let header = -1, oldCol = -1, newCol = -1;
  for (let i = 0; i < Math.min(15, grid.length); i++) {
    const t = grid[i].cells.map(c => (c.kind === 'text' ? c.text : ''));
    const o = t.findIndex(x => OLD_RE.test(x)), n = t.findIndex((x, k) => k !== o && NEW_RE.test(x));
    if (o >= 0 && n >= 0) { header = i; oldCol = o; newCol = n; break; }
  }
  const width = r.e.c - r.s.c + 1;
  const used = [...Array(width).keys()].filter(c => grid.some(g => g.cells[c].kind !== 'empty'));
  const columns = used.map(c => ({
    index: c,
    label: `${XLSX.utils.encode_col(r.s.c + c)}${header >= 0 && grid[header].cells[c].text ? ' · ' + grid[header].cells[c].text : ''}`,
  }));
  return { columns, grid, firstRow: header + 1, oldCol, newCol };
}

// ---- צורות כתיבה
const DATE_STYLES = [];
for (const sep of ['/', '.', '-']) for (const pad of [true, false]) for (const yy of [4, 2]) DATE_STYLES.push({ sep, pad, yy });
DATE_STYLES.push({ iso: true });
const p2 = n => String(n).padStart(2, '0');
function fmtDate({ y, m, d }, s) {
  if (s.iso) return `${y}-${p2(m)}-${p2(d)}`;
  return [s.pad ? p2(d) : d, s.pad ? p2(m) : m, s.yy === 4 ? y : p2(y % 100)].join(s.sep);
}
const natural = v => { const s = String(parseFloat(v.toFixed(8))); return s.includes('.') ? s.split('.')[1].length : 0; };
const wDecimals = w => (w.match(/\.(\d+)/)?.[1].length ?? 0);
function fmtNumber(v, dec, commas) {
  let [i, f] = Math.abs(v).toFixed(dec).split('.');
  if (commas) i = i.replace(/\B(?=(\d{3})+$)/g, ',');
  return (v < 0 ? '-' : '') + i + (f ? '.' + f : '');
}

// מחזיר את כל הצורות שבהן הערך הישן עשוי להופיע, ולכל צורה את הערך החדש באותה כתיבה.
export function variants(o, n) {
  const out = [], add = (text, neu) => { if (text && !out.some(x => x.text === text)) out.push({ text, neu }); };
  if (o.kind === 'date') {
    for (const s of DATE_STYLES) add(fmtDate(o, s), n.kind === 'date' ? fmtDate(n, s) : n.text);
    return out;
  }
  let v = null;
  const pct = o.kind === 'number' && o.w.includes('%');
  if (o.kind === 'number') v = pct ? o.v * 100 : o.v;
  else if (/^-?(\d{1,3}(,\d{3})+|[1-9]\d*|0)(\.\d+)?$/.test(o.text)) v = parseFloat(o.text.replace(/,/g, ''));
  if (v == null) { add(o.text, n.text); return out; }

  add(o.text, null);
  const nat = natural(v), decs = [...new Set([o.kind === 'number' ? wDecimals(o.w) : nat, nat, 2])].filter(d => d >= nat || (o.kind === 'number' && d === wDecimals(o.w)));
  for (const d of decs) for (const c of [true, false]) add(fmtNumber(v, d, c) + (pct ? '%' : ''), null);
  for (const x of out) {
    const nPct = n.kind === 'number' && n.w.includes('%');
    const bare = x.text.replace(/%$/, '');
    if (n.kind !== 'number' || nPct !== pct || !/^-?[\d,]+(\.\d+)?$/.test(bare) || /^-?0\d/.test(bare)) { x.neu = n.text; continue; }
    const nv = nPct ? n.v * 100 : n.v, nn = natural(nv), wd = wDecimals(n.w);
    const need = wd && nn > wd ? wd : nn;
    const commas = bare.includes(',') || (Math.abs(v) < 1000 && n.w.includes(','));
    x.neu = fmtNumber(nv, Math.max(wDecimals(bare), need), commas) + (pct ? '%' : '');
  }
  return out;
}

export function buildRules(sheet, oldCol, newCol) {
  const rules = [], seen = new Map();
  for (const g of sheet.grid.slice(sheet.firstRow)) {
    const o = g.cells[oldCol], n = g.cells[newCol];
    if (o.kind === 'empty' || !o.text) continue;
    const rule = { row: g.n, old: o.text, neu: n.text, variants: [], problem: '', hits: [] };
    if (!n.text) rule.problem = 'אין ערך חדש בשורה הזו';
    else if (o.text === n.text) rule.problem = 'הערך החדש זהה לישן';
    else rule.variants = variants(o, n);
    const prev = seen.get(o.text);
    if (prev && !rule.problem) {
      if (prev.neu === n.text) continue;
      rule.problem = `אותו ערך ישן מופיע גם בשורה ${prev.row} עם ערך חדש אחר`;
      rule.variants = []; prev.problem = `אותו ערך ישן מופיע גם בשורה ${rule.row} עם ערך חדש אחר`; prev.variants = [];
    } else if (!rule.problem) seen.set(o.text, rule);
    rules.push(rule);
  }
  return rules;
}
