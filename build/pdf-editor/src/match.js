// חיפוש טקסט לפי מיקום חזותי על הדף. כך אין תלות בסדר שבו ה-PDF שומר עברית.
import bidiFactory from 'bidi-js';
const bidi = bidiFactory();

export const hasHebrew = s => /[\u0590-\u05ff\ufb1d-\ufb4f]/.test(s);
const IGNORE = /[\p{M}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00ad]/u;

function norm(ch) {
  let s = ch.normalize('NFKC');
  s = s.replace(/[\u05f4\u201c\u201d\u201e]/g, '"').replace(/[\u05f3\u2018\u2019]/g, "'")
    .replace(/[\u05be\u2010-\u2015\u2212]/g, '-')
    .replace(/[()[\]{}<>]/g, '('); // סוגריים מתהפכים בכתיבה מימין לשמאל
  return [...s].filter(c => !IGNORE.test(c));
}

export function toVisual(text, dir) {
  return bidi.getReorderedString(text, bidi.getEmbeddingLevels(text, dir));
}

// chars: {c, u0, u1, v, size, angle, ...} במערכת הצירים של כיוון הכתיבה
export function buildLines(chars) {
  const groups = new Map();
  for (const ch of chars) {
    if (!ch.c.trim() || ch.angle == null) continue;
    if (!groups.has(ch.angle)) groups.set(ch.angle, []);
    groups.get(ch.angle).push(ch);
  }
  const lines = [];
  for (const [angle, list] of groups) {
    list.sort((a, b) => b.v - a.v);
    let cur = null;
    for (const ch of list) {
      if (!cur || Math.abs(cur.v - ch.v) > 0.25 * Math.min(cur.size, ch.size)) lines.push(cur = { angle, v: ch.v, size: ch.size, raw: [] });
      cur.raw.push(ch);
    }
  }
  for (const L of lines) {
    L.raw.sort((a, b) => a.u0 - b.u0);
    L.items = [];
    for (const ch of L.raw) {
      const last = L.items.slice(-3).find(p => p.src === ch.c && Math.abs(p.chars[0].u0 - ch.u0) < 0.12 * ch.size);
      if (last) { last.chars.push(ch); continue; } // הדגשה מלאכותית: אותו תו מצויר פעמיים
      const box = [ch];
      for (const c of norm(ch.c)) L.items.push({ c, src: ch.c, chars: box, u0: ch.u0, u1: ch.u1, size: ch.size });
    }
    L.items.forEach((it, i) => {
      const p = L.items[i - 1];
      it.gap = !p ? Infinity : p.chars === it.chars ? 0 : (it.u0 - p.u1) / Math.max(it.size, p.size);
    });
    L.text = L.items.map(i => i.c).join('');
    L.hebrew = hasHebrew(L.text);
  }
  return lines;
}

function pattern(visual) {
  const cs = [], sp = [];
  let space = false;
  for (const ch of visual) {
    if (!ch.trim()) { space = true; continue; }
    for (const c of norm(ch)) { cs.push(c); sp.push(space); space = false; }
  }
  return { s: cs.join(''), sp };
}

const SPACE = 0.14;
const isWord = c => /[\p{L}\p{N}]/u.test(c ?? '');
const isDigit = c => /\d/.test(c ?? '');

// האם התו הצמוד הופך את ההתאמה לחלק ממילה או ממספר ארוך יותר
function touches(L, edge, step) {
  const at = i => L.items[i], glued = i => {
    const a = step > 0 ? at(i) : at(i + 1);
    return a && at(i) && a.gap < SPACE;
  };
  const inner = at(edge).c, i = edge + step;
  if (!at(i) || !glued(i)) return false;
  if (isWord(at(i).c) && isWord(inner)) return true;
  if (isDigit(inner) && /[.,/\-:]/.test(at(i).c)) {
    if (at(i).c === '-' && step < 0) return true;
    return !!at(i + step) && glued(i + step) && isDigit(at(i + step).c);
  }
  return false;
}

export function context(L, i, j) {
  const from = Math.max(0, i - 28), to = Math.min(L.items.length, j + 28);
  let s = '';
  for (let k = from; k < to; k++) s += (k > from && L.items[k].gap >= SPACE ? ' ' : '') + L.items[k].src;
  return toVisual(s, L.hebrew ? 'rtl' : 'ltr');
}

// pages: [{index, lines}]. ממלא rule.hits
export function findAll(pages, rules) {
  const jobs = [];
  for (const rule of rules) {
    rule.hits = [];
    for (const v of rule.variants) {
      const pats = new Map();
      for (const dir of ['ltr', 'rtl']) { const p = pattern(toVisual(v.text, dir)); if (p.s && !pats.has(p.s)) pats.set(p.s, { ...p, dir }); }
      for (const p of pats.values()) jobs.push({ rule, v, p, dir: pats.size > 1 ? p.dir : null });
    }
  }
  jobs.sort((a, b) => b.p.s.length - a.p.s.length); // הארוך קודם, כדי ש"דנה כהן" ינצח את "כהן"
  for (const page of pages) for (const L of page.lines) {
    const taken = new Array(L.items.length).fill(false), found = [];
    // קודם התאמות שלמות של כל הכללים, ורק אחר כך חלקיות
    for (const wantPartial of [false, true]) for (const job of jobs) {
      const n = job.p.s.length;
      for (let i = L.text.indexOf(job.p.s); i >= 0; i = L.text.indexOf(job.p.s, i + 1)) {
        const j = i + n;
        if (taken.slice(i, j).some(Boolean)) continue;
        let ok = true;
        for (let k = 1; k < n && ok; k++) { const g = L.items[i + k].gap; ok = job.p.sp[k] ? g >= SPACE * 0.6 && g < 3 : g < 0.3; }
        if (!ok) continue;
        const partial = touches(L, i, -1) || touches(L, j - 1, 1);
        if (partial !== wantPartial) continue;
        taken.fill(true, i, j);
        found.push({ rule: job.rule, page: page.index, line: L, i, j, text: job.v.text, neu: job.v.neu, dir: job.dir, partial, context: context(L, i, j) });
      }
    }
    for (const h of found) {
      h.short = h.j - h.i <= 2;
      h.on = !h.partial && !h.short;
      h.rule.hits.push(h);
    }
  }
}

// חלוקה למקטעים לפי סדר חזותי משמאל לימין; כל מקטע עברי נשמר בסדר לוגי, כפי שהגופן מצפה.
export function visualRuns(text, dir) {
  const vis = [...toVisual(text, dir)], runs = [];
  for (const c of vis) {
    const he = hasHebrew(c), last = runs[runs.length - 1];
    if (last && last.he === he) last.t = he ? c + last.t : last.t + c;
    else runs.push({ he, t: c });
  }
  return runs;
}
export function drawDir(hit) {
  const t = hit.neu;
  if (hasHebrew(t)) return 'rtl';
  if (!/\s/.test(t) || !hit.line.hebrew) return 'ltr';
  return hit.dir ?? 'rtl';
}
