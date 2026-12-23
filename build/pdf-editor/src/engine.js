// מנוע ה-PDF: PDFium מוחק את הטקסט הישן ומרנדר, pdf-lib כותב את החדש עם גופן מוטמע.
import { init } from '@embedpdf/pdfium';
import { PDFDocument, PDFName, PDFRef, PDFDict, PDFArray, PDFStream, PDFTextField, rgb, degrees } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { buildLines, visualRuns, drawDir } from './match.js';

export class UserError extends Error {}
let P, M;
export async function start(wasmBinary) {
  if (P) return;
  P = await init({ wasmBinary });
  P.PDFiumExt_Init();
  M = P.pdfium;
}

function alloc(n, fn) { const p = M._malloc(n); try { return fn(p); } finally { M._free(p); } }

function open(bytes) {
  const ptr = M._malloc(bytes.length);
  M.HEAPU8.set(bytes, ptr);
  const doc = P.FPDF_LoadMemDocument(ptr, bytes.length, '');
  if (!doc) {
    const e = P.FPDF_GetLastError(); M._free(ptr);
    throw new UserError(e === 4 ? 'המסמך מוגן בסיסמה. יש להסיר את ההגנה ולנסות שוב.' : 'לא ניתן לפתוח את קובץ ה-PDF. ייתכן שהוא פגום.');
  }
  return { doc, close() { P.FPDF_CloseDocument(doc); M._free(ptr); } };
}
function withPage(doc, i, fn) {
  const pg = P.FPDF_LoadPage(doc, i);
  if (!pg) throw new UserError(`לא ניתן לקרוא את עמוד ${i + 1}.`);
  try { return fn(pg); } finally { P.FPDF_ClosePage(pg); }
}

const rot = (x, y, a) => (a === 0 ? [x, y] : a === 90 ? [y, -x] : a === 180 ? [-x, -y] : [-y, x]);
const unrot = (u, v, a) => (a === 0 ? [u, v] : a === 90 ? [-v, u] : a === 180 ? [-u, -v] : [v, -u]);

function readChars(pg) {
  const t = P.FPDFText_LoadPage(pg);
  try {
    return alloc(320, r => {
      const out = [], n = P.FPDFText_CountChars(t);
      for (let i = 0; i < n; i++) {
        const code = P.FPDFText_GetUnicode(t, i);
        if (!code || P.FPDFText_IsGenerated(t, i) === 1) continue;
        P.FPDFText_GetMatrix(t, i, r);
        const m = [...M.HEAPF32.subarray(r / 4, r / 4 + 6)];
        P.FPDFText_GetLooseCharBox(t, i, r);
        const [l, top, rt, b] = M.HEAPF32.subarray(r / 4, r / 4 + 4);
        P.FPDFText_GetCharBox(t, i, r, r + 8, r + 16, r + 24);
        const [tl, tr, tb, tt] = M.HEAPF64.subarray(r / 8, r / 8 + 4); // גבולות הדיו של התו
        const deg = Math.atan2(m[1], m[0]) * 180 / Math.PI, near = Math.round(deg / 90) * 90;
        const angle = Math.abs(deg - near) < 1.5 ? (near + 360) % 360 : null;
        const a = angle ?? 0, p = rot(l, b, a), q = rot(rt, top, a);
        out.push({
          i, c: String.fromCodePoint(code), angle, l, b, rt, top, ink: [tl, tb, tr, tt],
          u0: Math.min(p[0], q[0]), u1: Math.max(p[0], q[0]), v: rot(m[4], m[5], a)[1],
          size: P.FPDFText_GetFontSize(t, i) * Math.hypot(m[2], m[3]) || 1,
        });
      }
      return out;
    });
  } finally { P.FPDFText_ClosePage(t); }
}

function charStyle(pg, i) {
  const t = P.FPDFText_LoadPage(pg);
  try {
    return alloc(320, r => {
      P.FPDFText_GetFontInfo(t, i, r + 16, 256, r);
      const flags = M.HEAP32[r / 4];
      let name = ''; for (let k = r + 16; M.HEAPU8[k] && k < r + 272; k++) name += String.fromCharCode(M.HEAPU8[k]);
      const ok = P.FPDFText_GetFillColor(t, i, r, r + 4, r + 8, r + 12);
      const [R, G, B] = ok ? M.HEAPU32.subarray(r / 4, r / 4 + 3) : [0, 0, 0];
      return {
        bold: /bold|black|heavy|semibold|demi/i.test(name) || !!(flags & 0x40000),
        serif: /times|david|frank|serif|narkis|roman|georgia|cambria|garamond/i.test(name.replace(/sans-?serif/i, '')) || (!!(flags & 2) && !/arial|sans|calibri|helvet/i.test(name)),
        color: [R / 255, G / 255, B / 255],
      };
    });
  } finally { P.FPDFText_ClosePage(t); }
}

export async function analyze(bytes) {
  const h = open(bytes);
  try {
    if (P.FPDF_GetSecurityHandlerRevision(h.doc) !== -1) throw new UserError('המסמך מוגן מפני עריכה. יש להסיר את ההגנה בתוכנה שבה נוצר ולנסות שוב.');
    const pages = [], n = P.FPDF_GetPageCount(h.doc);
    let skipped = 0;
    for (let i = 0; i < n; i++) {
      const chars = withPage(h.doc, i, readChars);
      skipped += chars.filter(c => c.angle == null && c.c.trim()).length;
      pages.push({ index: i, lines: buildLines(chars), empty: !chars.some(c => c.c.trim()) });
    }
    return { pages, skipped, signed: P.FPDF_GetSignatureCount(h.doc) > 0 };
  } finally { h.close(); }
}

// ערכים שיושבים מחוץ לטקסט הדף ולכן הכלי לא משנה אותם
export async function outsideText(bytes, values) {
  const found = [];
  try {
    const d = await PDFDocument.load(bytes, { updateMetadata: false });
    const has = s => s && values.some(v => s.includes(v));
    if ([d.getTitle(), d.getAuthor(), d.getSubject(), d.getKeywords()].some(has)) found.push('מאפייני הקובץ (כותרת או מחבר)');
    if (d.catalog.has(PDFName.of('AcroForm')) && d.getForm().getFields().some(f => f instanceof PDFTextField && has(f.getText()))) found.push('שדות טופס למילוי');
  } catch { /* בדיקה משלימה בלבד */ }
  return found;
}

const nonSpace = cs => cs.filter(c => c.c.trim());
// PDFium מחזיר סוגריים הפוכים לפי ההקשר בשורה, ולכן הם נחשבים כאן לאותו תו
const same = c => c.replace(/[()[\]{}<>]/, '(');
const key = c => `${same(c.c)}|${Math.round(c.l)}|${Math.round(c.b)}`;
function near(index, c) {
  for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) if (index.has(`${same(c.c)}|${Math.round(c.l) + dx}|${Math.round(c.b) + dy}`)) return true;
  return false;
}

// קווים אנכיים (גבולות תאים בטבלה). הטקסט לא נדחף מעבר להם.
function verticalEdges(pg, angle) {
  const edges = [];
  alloc(24, r => {
    for (let k = P.FPDFPage_CountObjects(pg) - 1; k >= 0; k--) {
      const o = P.FPDFPage_GetObject(pg, k);
      if (P.FPDFPageObj_GetType(o) !== 2) continue;
      P.FPDFPageObj_GetMatrix(o, r);
      const m = [...M.HEAPF32.subarray(r / 4, r / 4 + 6)], n = P.FPDFPath_CountSegments(o);
      if (n > 5000) continue;
      let prev = null, first = null;
      const line = (a, b) => { if (a && b && Math.abs(a[0] - b[0]) < 0.5 && Math.abs(a[1] - b[1]) > 4) edges.push({ u: a[0], v0: Math.min(a[1], b[1]), v1: Math.max(a[1], b[1]) }); };
      for (let i = 0; i < n; i++) {
        const seg = P.FPDFPath_GetPathSegment(o, i);
        P.FPDFPathSegment_GetPoint(seg, r, r + 4);
        const [x, y] = M.HEAPF32.subarray(r / 4, r / 4 + 2), p = rot(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5], angle);
        const type = P.FPDFPathSegment_GetType(seg);
        if (type === 2) first = p; else if (type === 0) line(prev, p);
        if (P.FPDFPathSegment_GetClose(seg)) line(p, first);
        prev = p;
      }
    }
  });
  return edges;
}

// אזורי המחיקה של תווים רצופים: רצועה דקה מעל קו הבסיס, ועוד נקודה לכל תו שיושב מחוץ לה (גרשיים, מקפים)
function bands(line, chars) {
  const u0 = Math.min(...chars.map(c => c.u0)), u1 = Math.max(...chars.map(c => c.u1)), f = chars[0], z = chars.at(-1);
  const inset = c => Math.min(0.3, (c.u1 - c.u0) * 0.2);
  const [x1, y1] = unrot(u0 + inset(f), f.v + f.size * 0.1, line.angle), [x2, y2] = unrot(u1 - inset(z), f.v + f.size * 0.35, line.angle);
  const main = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  const apart = chars.filter(({ ink: k }) => k[2] <= main[0] || k[0] >= main[2] || k[3] <= main[1] || k[1] >= main[3]);
  return [main, ...apart.map(spot)];
}
const spot = c => { const [l, b, rt, top] = c.ink, x = (l + rt) / 2, y = (b + top) / 2, w = (rt - l) / 5, t = (top - b) / 5; return [x - w, y - t, x + w, y + t]; };
const charsOf = (line, i, j) => line.items.slice(i, j).flatMap(x => x.chars);

function erase(pg, rects) {
  if (!rects.length) return;
  alloc(32 * rects.length, r => {
    rects.forEach(([l, b, rt, t], k) => M.HEAPF32.set([l, t, rt, t, l, b, rt, b], r / 4 + k * 8));
    P.EPDFText_RedactInQuads(pg, r, rects.length, true, false);
  });
}
function saveDoc(doc) {
  const w = P.PDFiumExt_OpenFileWriter();
  try {
    P.PDFiumExt_SaveAsCopy(doc, w);
    const size = P.PDFiumExt_GetFileWriterSize(w);
    return alloc(size, p => { P.PDFiumExt_GetFileWriterData(w, p, size); return M.HEAPU8.slice(p, p + size); });
  } finally { P.PDFiumExt_CloseFileWriter(w); }
}

const SPACE = 0.14, CELL_GAP = 0.75;

// מחלק את השורה לגושי טקסט רציפים שמתחילים בהחלפה. בכל גוש: החלפות וקטעים שנשארים.
function makeBlocks(line, hits, edges) {
  const rtl = line.hebrew, n = line.items.length, at = k => line.items[rtl ? n - 1 - k : k];
  const start = it => (rtl ? -it.u1 : it.u0), end = it => (rtl ? -it.u0 : it.u1), idx = k => (rtl ? n - 1 - k : k);
  const own = new Map(); for (const h of hits) for (let k = h.i; k < h.j; k++) own.set(k, h);
  const walls = edges.filter(e => e.v0 < line.v + line.size * 0.3 && e.v1 > line.v + line.size * 0.3).map(e => (rtl ? -e.u : e.u));
  const blocks = []; let cur = null, prevEnd = -Infinity;
  for (let k = 0; k < n; k++) {
    const it = at(k), p = k ? at(k - 1) : null, h = own.get(idx(k)) ?? null;
    if (cur && ((start(it) - end(p)) / it.size >= CELL_GAP || walls.some(w => w > end(p) - 1 && w < start(it) + 1))) { cur.next = start(it) - 0.3 * it.size; cur = null; }
    if (p && ((start(it) - end(p)) / it.size >= CELL_GAP)) prevEnd = end(p) + 0.3 * it.size;
    const wall = walls.filter(w => w < start(it) + 1).reduce((a, w) => Math.max(a, w + 2), -Infinity);
    const fresh = !p || (start(it) - end(p)) / it.size >= CELL_GAP || wall > end(p);
    if (!cur && h) blocks.push(cur = { line, rtl, pieces: [], next: Infinity, back: fresh ? Math.max(0, start(it) - Math.max(prevEnd, wall)) : 0 });
    if (!cur) continue;
    let q = cur.pieces.at(-1);
    if (!q || q.hit !== h) cur.pieces.push(q = { hit: h, i: idx(k), j: idx(k) + 1, s0: start(it), s1: end(it) });
    q.i = Math.min(q.i, idx(k)); q.j = Math.max(q.j, idx(k) + 1); q.s0 = Math.min(q.s0, start(it)); q.s1 = Math.max(q.s1, end(it));
  }
  for (const b of blocks) {
    const last = b.pieces.at(-1).s1;
    for (const w of walls) if (w > last - 1) b.next = Math.min(b.next, w - 2);
  }
  return blocks;
}

// קובע מיקום וגודל. כשהגוש מסומן fixed רק ההחלפות משתנות, והשאר נשאר במקומו.
function place(b, widthOf, soft, hard) {
  const hs = b.pieces.filter(p => p.hit);
  const fit = (parts, limits) => {
    const total = parts.reduce((t, p) => t + widthOf(p.hit), 0), old = parts.reduce((t, p) => t + p.s1 - p.s0, 0);
    const lastS = parts.end;
    const k = lim => Math.min(1, Math.max(total - Math.max(0, lastS + total - old - Math.max(lim, lastS)), 0.01) / total);
    let z = k(limits[0]); if (z < 0.85) z = Math.min(1, Math.max(z, k(limits[1])));
    return z;
  };
  if (b.fixed) {
    b.pieces.forEach((p, x) => {
      if (!p.hit) return;
      const nx = b.pieces[x + 1], lim = nx ? nx.s0 - (line0(b, p, nx) >= SPACE ? 0.2 * p.hit.size : 0) : null;
      const one = [p]; one.end = p.s1;
      p.scale = fit(one, nx ? [lim, lim] : [Math.min(b.next, soft), Math.min(b.next, hard)]); p.d = 0;
    });
    return;
  }
  hs.end = b.pieces.at(-1).s1;
  // בתחילת תא אפשר לגלוש גם לצד השני, עד גבול התא
  const over = hs.reduce((t, p) => t + widthOf(p.hit) - (p.s1 - p.s0), 0) - Math.max(0, Math.min(b.next, soft) - hs.end);
  const back = Number.isFinite(b.back) ? Math.min(b.back, Math.max(0, over)) : 0;
  const z = fit(hs, [Math.min(b.next, soft) + back, Math.min(b.next, hard) + back]);
  let d = -back;
  for (const p of b.pieces) { p.d = d; if (p.hit) { p.scale = z; d += widthOf(p.hit) * z - (p.s1 - p.s0); } }
}
const line0 = (b, p, q) => (q.s0 - p.s1) / p.hit.size;

export async function build(bytes, hits, fontBytes) {
  const warnings = [], byPage = new Map();
  for (const h of hits) { if (!byPage.has(h.page)) byPage.set(h.page, []); byPage.get(h.page).push(h); }

  // 1. סגנון המקור, קווי טבלה ומדידת הערכים החדשים
  let h = open(bytes);
  const before = [], edges = new Map();
  let redacted, moves = [], moved = null;
  try {
    const n = P.FPDF_GetPageCount(h.doc);
    for (let i = 0; i < n; i++) withPage(h.doc, i, pg => {
      before.push(readChars(pg));
      for (const hit of byPage.get(i) ?? []) {
        const its = hit.line.items.slice(hit.i, hit.j), k = `${i}|${hit.line.angle}`;
        hit.style = charStyle(pg, its[0].chars[0].i);
        hit.u0 = Math.min(...its.map(x => x.u0)); hit.u1 = Math.max(...its.map(x => x.u1));
        hit.v = its[0].chars[0].v; hit.size = its[0].size;
        if (!edges.has(k)) edges.set(k, verticalEdges(pg, hit.line.angle));
      }
    });
    const ruler = await PDFDocument.create(); ruler.registerFontkit(fontkit);
    const rf = {}, fontId = hit => (hit.style.serif ? 'serif' : 'sans') + (hit.style.bold ? 'Bold' : '');
    for (const hit of hits) {
      const id = hit.font = fontId(hit);
      rf[id] ??= await ruler.embedFont(await fontBytes(id));
      const set = rf[id].known ??= new Set(rf[id].getCharacterSet());
      const missing = [...hit.neu].filter(c => !set.has(c.codePointAt(0)));
      if (missing.length) throw new UserError(`בערך "${hit.neu}" יש תווים שהגופן לא תומך בהם: ${[...new Set(missing)].join(' ')}`);
      hit.runs = visualRuns(hit.neu, drawDir(hit));
      hit.w = hit.runs.reduce((t, r) => t + rf[id].widthOfTextAtSize(r.t, hit.size), 0);
    }

    const src = await PDFDocument.load(bytes, { updateMetadata: false }), blocks = [];
    for (const [i, list] of byPage) {
      const box = src.getPage(i).getCropBox();
      for (const line of new Set(list.map(x => x.line))) {
        const c = [rot(box.x, box.y, line.angle)[0], rot(box.x + box.width, box.y + box.height, line.angle)[0]].sort((a, b) => a - b);
        const mates = before[i].filter(x => x.angle === line.angle && x.c.trim());
        const lo = mates.reduce((t, x) => Math.min(t, x.u0), Infinity), hi = mates.reduce((t, x) => Math.max(t, x.u1), -Infinity);
        // שוליים: עד קצה הטקסט בדף, או עד מרווח שווה לזה שבצד השני
        const soft = line.hebrew ? -Math.min(lo, c[0] + Math.max(12, c[1] - hi)) : Math.max(hi, c[1] - Math.max(12, lo - c[0]));
        const hard = line.hebrew ? -(c[0] + 12) : c[1] - 12;
        for (const b of makeBlocks(line, list.filter(x => x.line === line), edges.get(`${i}|${line.angle}`))) {
          b.page = i; b.soft = soft; b.place = () => place(b, x => x.w, soft, hard); b.place(); blocks.push(b);
        }
      }
    }

    // 2. המשך השורה זז בגופן המקורי: לכל קטע מכינים עותק של הדף שנשאר בו רק הקטע הזה
    const wanted = blocks.flatMap(b => b.pieces.filter(p => !p.hit && Math.abs(p.d) > 0.05).map(p => ({ b, p, page: b.page })));
    if (wanted.length) {
      const part = P.FPDF_CreateNewDocument();
      try {
        alloc(4 * wanted.length, r => { M.HEAP32.set(wanted.map(w => w.page), r / 4); if (!P.FPDF_ImportPagesByIndex(part, h.doc, r, wanted.length, 0)) wanted.forEach(w => { w.b.fixed = true; }); });
        wanted.forEach((w, k) => {
          if (w.b.fixed) return;
          const cs = charsOf(w.b.line, w.p.i, w.p.j), keep = new Set(cs.map(c => c.i));
          withPage(part, k, pg => {
            for (let o = P.FPDFPage_CountObjects(pg) - 1; o >= 0; o--) {
              const obj = P.FPDFPage_GetObject(pg, o);
              if (P.FPDFPageObj_GetType(obj) !== 1 && P.FPDFPage_RemoveObject(pg, obj)) P.FPDFPageObj_Destroy(obj);
            }
            const rects = [];
            for (const L of buildLines(before[w.page])) {
              let run = [];
              const flush = () => { if (run.length) rects.push(...bands(L, run)); run = []; };
              for (const c of L.raw) if (keep.has(c.i)) flush(); else run.push(c);
              flush();
            }
            for (const c of before[w.page]) if (c.angle == null) rects.push(spot(c));
            erase(pg, rects);
            const left = P.FPDFPage_GenerateContent(pg) ? nonSpace(readChars(pg)) : [], idx = new Set(cs.map(key));
            if (left.length !== cs.length || !left.every(c => near(idx, c))) w.b.fixed = true;
          });
        });
        moved = saveDoc(part);
      } finally { P.FPDF_CloseDocument(part); }
      for (const b of blocks) if (b.fixed) b.place();
      moves = wanted.map((w, k) => ({ ...w, k })).filter(w => !w.b.fixed);
    }

    // 3. מחיקת הטקסט הישן מתוך תוכן הדף
    for (const i of byPage.keys()) withPage(h.doc, i, pg => {
      erase(pg, [...byPage.get(i).flatMap(x => bands(x.line, charsOf(x.line, x.i, x.j))), ...moves.filter(m => m.page === i).flatMap(m => bands(m.b.line, charsOf(m.b.line, m.p.i, m.p.j)))]);
      if (!P.FPDFPage_GenerateContent(pg)) throw new UserError(`לא ניתן לערוך את עמוד ${i + 1}.`);
    });
    redacted = saveDoc(h.doc);

    const spill = new Set(blocks.filter(b => { const z = b.pieces.at(-1); return z.s1 <= b.soft + 1 && (z.hit ? z.s0 + z.d + z.hit.w * z.scale : z.s1 + z.d) > b.soft + 1; }).map(b => b.page + 1));
    if (spill.size) warnings.push(`יש שורות שהתארכו לתוך השוליים בעמודים: ${[...spill].join(', ')}.`);
    for (const b of blocks) for (const p of b.pieces) if (p.hit) {
      const hit = p.hit, w = hit.w * p.scale, s = p.s0 + p.d;
      hit.newSize = hit.size * p.scale;
      hit.newBox = b.rtl ? [-s - w, hit.v, -s, hit.newSize] : [s, hit.v, s + w, hit.newSize];
      if (p.scale < 0.93) warnings.push(`עמוד ${hit.page + 1}: "${hit.neu}" ארוך מהמקום הפנוי והוקטן ל-${Math.round(p.scale * 100)}%.`);
    }
  } finally { h.close(); }

  // 4. בקרה: הישן נעלם, וכל שאר התווים נשארו במקומם
  h = open(redacted);
  try {
    before.forEach((all, i) => {
      const now = withPage(h.doc, i, pg => nonSpace(readChars(pg))), was = nonSpace(all), gone = new Set();
      for (const x of byPage.get(i) ?? []) for (const c of charsOf(x.line, x.i, x.j)) gone.add(c.i);
      for (const m of moves) if (m.page === i) for (const c of charsOf(m.b.line, m.p.i, m.p.j)) gone.add(c.i);
      const idx = new Set(now.map(key)), kept = was.filter(c => !gone.has(c.i));
      const lost = kept.filter(c => !near(idx, c)).length, marks = kept.filter(c => /\p{M}/u.test(c.c)).length;
      if (now.length > kept.length) throw new UserError(`בעמוד ${i + 1} חלק מהטקסט הישן לא נמחק, ולכן לא הופק קובץ.`);
      if (lost > marks) throw new UserError(`בעמוד ${i + 1} המחיקה פגעה בטקסט סמוך, ולכן לא הופק קובץ.`);
    });
  } finally { h.close(); }

  // 5. כתיבת הערכים החדשים והצבת הקטעים שזזו
  const out = await PDFDocument.load(redacted, { updateMetadata: false });
  out.registerFontkit(fontkit);
  const fonts = {}, pages = out.getPages();
  for (const hit of hits) {
    const font = fonts[hit.font] ??= await out.embedFont(await fontBytes(hit.font), { subset: true });
    let u = hit.newBox[0];
    for (const r of hit.runs) {
      const [x, y] = unrot(u, hit.v, hit.line.angle);
      pages[hit.page].drawText(r.t, { x, y, size: hit.newSize, font, color: rgb(...hit.style.color), rotate: degrees(hit.line.angle) });
      u += font.widthOfTextAtSize(r.t, hit.newSize);
    }
  }
  if (moves.length) {
    const part = await PDFDocument.load(moved, { updateMetadata: false }), from = moves.map(m => part.getPage(m.k));
    // בעותק נשאר רק טקסט, ולכן אין צורך בתמונות ובתבניות שעלולות להכיל את התוכן הישן
    for (const p of from) { const res = p.node.Resources(), x = PDFName.of('XObject'); if (res?.has(x)) { const c = res.clone(part.context); c.delete(x); p.node.set(PDFName.of('Resources'), c); } }
    const boxes = moves.map(m => {
      const cs = charsOf(m.b.line, m.p.i, m.p.j), pad = cs[0].size * 0.5;
      return { left: Math.min(...cs.map(c => c.l)) - pad, bottom: Math.min(...cs.map(c => c.b)) - pad, right: Math.max(...cs.map(c => c.rt)) + pad, top: Math.max(...cs.map(c => c.top)) + pad };
    });
    const embedded = await out.embedPages(from, boxes);
    moves.forEach((m, k) => {
      const [dx, dy] = unrot(m.b.rtl ? -m.p.d : m.p.d, 0, m.b.line.angle);
      m.dx = dx; m.dy = dy;
      pages[m.page].drawPage(embedded[k], { x: boxes[k].left + dx, y: boxes[k].bottom + dy });
    });
  }
  await out.flush();
  dropUnreachable(out);
  const done = await out.save();

  // 6. בקרה אחרונה: הקטעים שזזו נמצאים במקומם החדש. PDFium מדווח מיקום שגוי לסוגריים בקטע מוטבע, ולכן הם לא נבדקים.
  if (moves.length) {
    h = open(done);
    try {
      for (const i of new Set(moves.map(m => m.page))) {
        const idx = new Set(withPage(h.doc, i, readChars).map(key));
        for (const m of moves) if (m.page === i && !charsOf(m.b.line, m.p.i, m.p.j).every(c => same(c.c) === '(' || near(idx, { c: c.c, l: c.l + m.dx, b: c.b + m.dy }))) throw new UserError(`בעמוד ${i + 1} המשך השורה לא הוצב נכון, ולכן לא הופק קובץ.`);
      }
    } finally { h.close(); }
  }
  return { bytes: done, warnings };
}

// גרסאות ישנות של תוכן הדף עלולות להישאר בקובץ כאובייקטים יתומים. מוחקים אותן.
function dropUnreachable(doc) {
  const ctx = doc.context, seen = new Set(), stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) { if (!seen.has(o.toString())) { seen.add(o.toString()); const t = ctx.lookup(o); if (t) stack.push(t); } }
    else if (o instanceof PDFStream) stack.push(o.dict);
    else if (o instanceof PDFDict) stack.push(...o.values());
    else if (o instanceof PDFArray) stack.push(...o.asArray());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
}

// marks: [{angle, box:[u0, v, u1, size]}] -> ציור הדף עם סימון
export function render(bytes, index, cssWidth, marks, canvas) {
  const h = open(bytes);
  try {
    withPage(h.doc, index, pg => {
      const pw = P.FPDF_GetPageWidthF(pg), ph = P.FPDF_GetPageHeightF(pg);
      const w = Math.round(cssWidth), ht = Math.round(cssWidth * ph / pw);
      const bmp = P.FPDFBitmap_Create(w, ht, 0);
      P.FPDFBitmap_FillRect(bmp, 0, 0, w, ht, 0xffffffff);
      P.FPDF_RenderPageBitmap(bmp, pg, 0, 0, w, ht, 0, 0x11);
      const buf = P.FPDFBitmap_GetBuffer(bmp), data = new Uint8ClampedArray(M.HEAPU8.slice(buf, buf + w * ht * 4));
      for (let k = 3; k < data.length; k += 4) data[k] = 255;
      P.FPDFBitmap_Destroy(bmp);
      canvas.width = w; canvas.height = ht;
      const g = canvas.getContext('2d');
      g.putImageData(new ImageData(data, w, ht), 0, 0);
      for (const m of marks) alloc(8, r => {
        const [u0, v, u1, s] = m.box, pts = [[u0 - 1, v - s * 0.28], [u1 + 1, v + s * 0.9]].map(([a, b]) => {
          const [x, y] = unrot(a, b, m.angle);
          P.FPDF_PageToDevice(pg, 0, 0, w, ht, 0, x, y, r, r + 4);
          return [M.HEAP32[r / 4], M.HEAP32[r / 4 + 1]];
        });
        const x = Math.min(pts[0][0], pts[1][0]), y = Math.min(pts[0][1], pts[1][1]);
        g.fillStyle = m.fill; g.strokeStyle = m.stroke; g.lineWidth = 1.5;
        const W = Math.abs(pts[0][0] - pts[1][0]), H = Math.abs(pts[0][1] - pts[1][1]);
        g.fillRect(x, y, W, H); g.strokeRect(x, y, W, H);
      });
    });
  } finally { h.close(); }
}
