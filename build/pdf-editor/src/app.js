import { readWorkbook, readSheet, buildRules, sampleWorkbook } from './excel.js';
import { findAll } from './match.js';
import { start, analyze, build, render, outsideText, UserError } from './engine.js';

const $ = id => document.getElementById(id);
const S = { pdf: null, pdfName: '', wb: null, sheet: null, rules: [], out: null, ver: 0 };

async function asset(id) {
  const bin = Uint8Array.from(atob($(id).textContent), c => c.charCodeAt(0));
  return new Uint8Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
const cache = {};
const fontBytes = id => cache[id] ??= asset('font-' + id);
const engine = () => cache.wasm ??= asset('wasm').then(start);

function say(id, text, kind = '') { const e = $(id); e.className = 'status ' + kind; e.textContent = text; }
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
const fail = (id, e) => { if (!(e instanceof UserError)) console.error(e); say(id, e instanceof UserError ? e.message : 'משהו השתבש בעיבוד הקובץ, ולא הופק מסמך.', 'error'); };
const paint = () => new Promise(r => setTimeout(r, 30));
function save(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type })), a = el('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function clearOutput() { S.ver++; S.out = null; $('download').classList.add('hidden'); $('result').classList.add('hidden'); $('pages').replaceChildren(); }
function clearResults() { clearOutput(); S.rules = []; $('rules').replaceChildren(); $('step4').classList.add('hidden'); }
function ready() {
  const ok = S.pdf && S.sheet && $('oldcol').value !== '' && $('newcol').value !== '' && $('oldcol').value !== $('newcol').value;
  $('analyze').disabled = !ok;
  if (ok) say('status', 'אפשר לחפש את הערכים במסמך.');
  else if (S.pdf && S.sheet) say('status', 'יש לבחור שתי עמודות שונות: ערך ישן וערך חדש.', 'warn');
  else say('status', S.pdf ? 'חסר קובץ Excel.' : S.wb ? 'חסר קובץ PDF.' : 'יש לבחור קובץ PDF וקובץ Excel.');
}

$('pdf').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  clearResults(); S.pdf = new Uint8Array(await f.arrayBuffer()); S.pdfName = f.name; $('pdfname').textContent = f.name; ready();
};
$('xlsx').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  clearResults(); $('xlsname').textContent = f.name;
  try {
    S.wb = readWorkbook(new Uint8Array(await f.arrayBuffer()), f.name);
    $('sheet').replaceChildren(...S.wb.SheetNames.map(n => new Option(n, n)));
    $('cols').classList.remove('hidden'); pickSheet();
  } catch (err) { console.error(err); S.wb = S.sheet = null; $('cols').classList.add('hidden'); $('analyze').disabled = true; say('status', 'לא ניתן לקרוא את קובץ ה-Excel.', 'error'); }
};
function pickSheet() {
  clearResults(); S.sheet = readSheet(S.wb, $('sheet').value);
  for (const [id, col] of [['oldcol', S.sheet.oldCol], ['newcol', S.sheet.newCol]]) {
    $(id).replaceChildren(new Option('בחירת עמודה', ''), ...S.sheet.columns.map(c => new Option(c.label, c.index)));
    $(id).value = col >= 0 ? String(col) : '';
  }
  ready();
}
$('sheet').onchange = pickSheet;
$('oldcol').onchange = $('newcol').onchange = () => { clearResults(); ready(); };
$('sample').onclick = () => save(sampleWorkbook(), 'טבלת-החלפות.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
$('reset').onclick = () => location.reload();
for (const u of document.querySelectorAll('.upload')) {
  u.ondragover = e => { e.preventDefault(); u.classList.add('over'); };
  u.ondragleave = () => u.classList.remove('over');
  u.ondrop = e => { e.preventDefault(); u.classList.remove('over'); const i = u.querySelector('input'); i.files = e.dataTransfer.files; i.dispatchEvent(new Event('change')); };
}

$('analyze').onclick = async () => {
  clearResults(); const ver = S.ver; $('analyze').disabled = true; say('status', 'מחפש את הערכים במסמך…'); await paint();
  try {
    await engine();
    const doc = await analyze(S.pdf);
    const rules = buildRules(S.sheet, +$('oldcol').value, +$('newcol').value);
    if (ver !== S.ver) return;
    if (doc.pages.every(p => p.empty)) throw new UserError('אין במסמך טקסט שאפשר לסמן. כנראה שזו סריקה, והכלי לא יודע לערוך סריקות.');
    if (!rules.length) throw new UserError('לא נמצאו שורות עם ערך ישן בעמודה שנבחרה.');
    findAll(doc.pages, rules); S.rules = rules;
    const outside = await outsideText(S.pdf, rules.flatMap(r => r.variants.map(v => v.text)).filter(t => t.length > 2));
    if (ver !== S.ver) return;
    const total = rules.reduce((t, r) => t + r.hits.length, 0), miss = rules.filter(r => !r.problem && !r.hits.length).length, bad = rules.filter(r => r.problem).length;
    const notes = [total ? `נמצאו ${total} מופעים במסמך.` : 'אף ערך ישן לא נמצא במסמך.'];
    if (miss) notes.push(`${miss} ערכים לא נמצאו.`);
    if (bad) notes.push(`${bad} שורות ב-Excel דורשות תיקון.`);
    if (rules.some(r => r.hits.some(h => !h.on))) notes.push('מופעים לא מסומנים הם חלק ממילה או מספר ארוכים יותר, או ערכים קצרים מאוד. כדאי לבדוק אותם.');
    const scans = doc.pages.filter(p => p.empty).map(p => p.index + 1);
    if (scans.length) notes.push(`עמודים בלי טקסט שאפשר לסמן: ${scans.join(', ')}.`);
    if (doc.signed) notes.push('המסמך חתום דיגיטלית. החתימה לא תהיה תקפה בעותק המעודכן.');
    if (outside.length) notes.push(`ערכים ישנים מופיעים גם ב${outside.join(' וב')}, ושם הם לא יוחלפו.`);
    say('status', notes.join('\n'), total && notes.length === 1 ? 'good' : 'warn');
    drawRules(); $('step4').classList.toggle('hidden', !total); syncBuild();
  } catch (e) { if (ver === S.ver) fail('status', e); } finally { $('analyze').disabled = false; }
};

function syncBuild() { $('build').disabled = !S.rules.some(r => r.hits.some(h => h.on)); }
function drawRules() {
  $('rules').replaceChildren(...S.rules.map(r => {
    const box = el('div', 'rule'), pair = el('div', 'pair');
    const o = el('del'), n = el('ins'); o.append(el('bdi', '', r.old)); n.append(el('bdi', '', r.hits[0]?.neu ?? (r.neu || '—')));
    pair.append(o, el('span', 'muted', 'יוחלף ב-'), n, el('span', 'pill' + (r.problem ? ' bad' : r.hits.length ? '' : ' warn'), r.problem || (r.hits.length ? `${r.hits.length} מופעים` : 'לא נמצא במסמך')));
    pair.prepend(el('span', 'muted', `שורה ${r.row}`)); box.append(pair);
    if (r.hits.length) {
      const hits = el('div', 'hits');
      for (const h of r.hits) {
        const l = el('label', 'hit'), c = el('input'); c.type = 'checkbox'; c.checked = h.on;
        c.onchange = () => { h.on = c.checked; clearOutput(); syncBuild(); };
        l.append(c, el('span', 'where', `עמוד ${h.page + 1}`), el('bdi', '', h.context));
        if (h.partial) l.append(el('span', 'why', 'חלק מטקסט ארוך יותר'));
        else if (h.short) l.append(el('span', 'why', 'ערך קצר'));
        hits.append(l);
      }
      box.append(hits);
    }
    return box;
  }));
}

$('build').onclick = async () => {
  clearOutput(); const ver = S.ver; $('build').disabled = true; say('result', 'מכין את המסמך…'); await paint();
  try {
    const hits = S.rules.flatMap(r => r.hits).filter(h => h.on), src = S.pdf;
    const res = await build(src, hits, fontBytes);
    if (ver !== S.ver) return;
    S.out = res.bytes; $('download').classList.remove('hidden');
    say('result', [`הוחלפו ${hits.length} מופעים. שאר הטקסט נבדק ולא נפגע. יש לעבור על העמודים לפני ההורדה.`, ...res.warnings].join('\n'), res.warnings.length ? 'warn' : 'good');
    for (const i of [...new Set(hits.map(h => h.page))].sort((a, b) => a - b)) {
      const mine = hits.filter(h => h.page === i), v = el('div', 'pageview'), two = el('div', 'two');
      v.append(el('h3', '', `עמוד ${i + 1}`), two); $('pages').append(v);
      const mk = (cap, bytes, marks) => { const f = el('figure'), c = el('canvas'); f.append(el('figcaption', '', cap), c); two.append(f); render(bytes, i, 1000, marks, c); };
      mk('לפני', src, mine.map(h => ({ angle: h.line.angle, box: [h.u0, h.v, h.u1, h.size], fill: '#d9443722', stroke: '#c0392b' })));
      mk('אחרי', S.out, mine.map(h => ({ angle: h.line.angle, box: h.newBox, fill: '#20a99d1c', stroke: '#08786f' })));
      await paint(); if (ver !== S.ver) return;
    }
  } catch (e) { if (ver === S.ver) { S.out = null; $('download').classList.add('hidden'); fail('result', e); } } finally { syncBuild(); }
};
$('download').onclick = () => S.out && save(S.out, S.pdfName.replace(/\.pdf$/i, '') + '_updated.pdf', 'application/pdf');
