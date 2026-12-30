// בדיקה מקצה לקצה בדפדפן, מתוך file:// ובלי רשת. דורש playwright ו-pdftotext.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { PDFDocument, StandardFonts, degrees, PDFRawStream } from 'pdf-lib';
const { chromium } = createRequire(import.meta.url)('playwright');
const dir = fileURLToPath(new URL('shots/', import.meta.url)); mkdirSync(dir, { recursive: true });
const page$ = new URL('../../pdf-editor/index.html', import.meta.url).href;
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(ok ? '  ok  ' : '  FAIL', name, ok ? '' : extra); };

const b = await chromium.launch();
const hp = await b.newPage();
await hp.setContent(`<html dir=rtl><body style="font-family:'Liberation Sans';font-size:16px">
<h2 style="color:#134;background:#e8f4f0">הסכם הלוואה</h2>
<p>שם הלקוח: דנה כהן, ת.ז. 012345678 (להלן: הלווה)</p>
<p>סכום ההלוואה: <b>1,000 ₪</b> בתאריך 05/03/2026</p>
<p>סכום אחר: 11,000 ₪ ושוב נכתב לדנה כהן.</p>
<table border=1 style="width:60%"><tr><td>ריבית</td><td>4.5%</td></tr><tr><td>Name</td><td dir=ltr>Alice Cohen, ID 555</td></tr></table>
<p style="font-family:'Liberation Serif';background:#fd8;color:#900;padding:6px">רחוב הרצל 5, תל אביב</p>
<div style="page-break-before:always">עמוד שני: דנה כהן</div></body></html>`);
const hePdf = await hp.pdf({ format: 'A4', printBackground: true }); await hp.close();

// דף מסובב, CropBox מוזז, וטקסט בתוך Form XObject שמשותף לשני עמודים
async function oddPdf() {
  const inner = await PDFDocument.create(), f0 = await inner.embedFont(StandardFonts.Helvetica);
  inner.addPage([300, 40]).drawText('Letterhead Acme Ltd - Main St', { x: 5, y: 15, size: 12, font: f0 });
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.TimesRoman), [emb] = await d.embedPdf(await inner.save());
  for (const r of [90, 0]) {
    const p = d.addPage([500, 400]); p.setCropBox(50, 40, 420, 330); p.setRotation(degrees(r));
    p.drawPage(emb, { x: 80, y: 300 });
    p.drawText('Contract Old Name end', r ? { x: 200, y: 100, size: 14, font: f, rotate: degrees(90) } : { x: 100, y: 200, size: 14, font: f });
  }
  return Buffer.from(await d.save());
}
// pdftotext עשוי להחזיר מילים עבריות בסדר חזותי
const has = (t, ...w) => w.every(x => t.includes(x));
const sheet = rows => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: false }), 'S'); return wb; };
const xl = wb => XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

async function run(name, pdf, xls, { xname = 'a.xlsx', before } = {}) {
  console.log(name);
  const pg = await b.newPage({ acceptDownloads: true, viewport: { width: 1100, height: 900 } });
  const errs = [], net = [];
  pg.on('pageerror', e => errs.push(String(e))); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  pg.on('request', r => /^https?:/.test(r.url()) && net.push(r.url()));
  await pg.goto(page$);
  await pg.setInputFiles('#pdf', { name: 'a.pdf', mimeType: 'application/pdf', buffer: pdf });
  await pg.setInputFiles('#xlsx', { name: xname, mimeType: 'application/octet-stream', buffer: xls });
  await pg.waitForFunction(() => !document.getElementById('analyze').disabled);
  await pg.click('#analyze'); await pg.waitForFunction(() => !document.getElementById('analyze').disabled);
  const res = { status: await pg.textContent('#status'), rules: await pg.$$eval('.rule', x => x.map(e => e.innerText.replace(/\s+/g, ' '))) };
  if (before) await before(pg);
  if (await pg.isVisible('#build') && await pg.isEnabled('#build')) {
    await pg.click('#build'); await pg.waitForFunction(() => !document.getElementById('build').disabled);
    res.result = await pg.textContent('#result');
    if (await pg.isVisible('#download')) {
      const [d] = await Promise.all([pg.waitForEvent('download'), pg.click('#download')]);
      const out = `${dir}${name}.pdf`; await d.saveAs(out);
      res.bytes = readFileSync(out);
      res.text = execFileSync('pdftotext', ['-raw', out, '-']).toString().replace(/[\u200e\u200f\u202a-\u202e]/g, '');
      execFileSync('pdftoppm', ['-r', '80', '-png', out, `${dir}${name}`]);
    }
  }
  await pg.screenshot({ path: `${dir}${name}_ui.png`, fullPage: true });
  await pg.setViewportSize({ width: 390, height: 800 });
  check('אין גלישה בנייד', await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('אין שגיאות ואין גישה לרשת', !errs.length && !net.length, errs.concat(net).join(' | '));
  await pg.close(); return res;
}
async function streams(bytes) {
  const d = await PDFDocument.load(bytes); let s = '';
  for (const [, o] of d.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream) { try { s += inflateSync(o.contents).toString('latin1'); } catch { s += Buffer.from(o.contents).toString('latin1'); } }
  return s;
}

const wb = sheet([['טבלת החלפות'], ['ערך ישן', 'ערך חדש'], ['דנה כהן', 'אורית לוי (גולן)'], [1000, 2500], [46086, 46118], [0.045, 0.0525], ['Alice Cohen', 'Bob Li'], ['הרצל 5', 'ויצמן 12'], ['לא קיים', 'x'], ['012345678', '']]);
for (const c of ['A5', 'B5']) { wb.Sheets.S[c].z = 'dd/mm/yyyy'; delete wb.Sheets.S[c].w; }
for (const c of ['A6', 'B6']) { wb.Sheets.S[c].z = '0.0#%'; delete wb.Sheets.S[c].w; }
let r = await run('hebrew', hePdf, xl(wb));
console.log(r.status, r.rules, r.result, '\n' + r.text);
const t = r.text ?? '';
check('שם עברי הוחלף', has(t, 'אורית', 'לוי') && t.includes('גולן'));
check('שאר השורה נשמר', t.includes('012345678') && t.includes('ID 555') && has(t, 'שם', 'הלקוח'));
check('סכום בפורמט המסמך', t.includes('2,500') && t.includes('11,000') && !/(^|[^1])1,000/.test(t));
check('תאריך', t.includes('06/04/2026') && !t.includes('05/03/2026'));
check('אחוז', t.includes('5.25%') && !t.includes('4.5%'));
check('אנגלית וכתובת', t.includes('Bob Li') && !t.includes('Alice') && has(t, 'ויצמן', '12'));
check('מופע עם אות שימוש לא מסומן', r.rules[0].includes('חלק מטקסט ארוך יותר') && has(t, 'לדנה', 'כהן'));
check('שם באמצע משפט לא מוקטן', !/הוקטן/.test(r.result), r.result);
check('שורה בלי ערך חדש מסומנת', r.rules.some(x => x.includes('אין ערך חדש')));

r = await run('partial', hePdf, xl(sheet([['ישן', 'חדש'], ['דנה כהן', 'רן']])), { before: pg => pg.$$eval('.hit input:not(:checked)', x => x.forEach(i => i.click())) });
check('אישור ידני של מופע חלקי', (r.text?.match(/רן/g) ?? []).length === 3 && !r.text.includes('דנה'), r.text);

r = await run('odd', await oddPdf(), xl(sheet([['old', 'new'], ['Old Name', 'New Person'], ['Acme Ltd', 'Zed Inc']])));
console.log(r.status, r.result, '\n' + r.text);
check('דף מסובב ו-XObject משותף', (r.text?.match(/New Person/g) ?? []).length === 2 && (r.text.match(/Zed\s+Inc/g) ?? []).length === 2 && !/Acme|Old Name/.test(r.text), r.text);
if (r.bytes) { const s = await streams(r.bytes); check('הטקסט הישן לא נשאר בשום זרם', !/Acme|Old Name|41636D65|4F6C64/i.test(s)); }

r = await run('csv', hePdf, Buffer.from('ישן,חדש\r\n05/03/2026,06/04/2026\r\n"1,000","3,000"\r\n'), { xname: 'a.csv' });
check('CSV', r.text?.includes('06/04/2026') && r.text.includes('3,000'), r.text);

r = await run('long', hePdf, xl(sheet([['ישן', 'חדש'], ['דנה כהן', 'אלכסנדרה רוזנברג-אברמוביץ מתל אביב'], ['דנה כהן', 'אחר']])));
check('סתירה נחסמת', !r.bytes && r.rules.every(x => x.includes('ערך חדש אחר')), JSON.stringify(r));
r = await run('long2', hePdf, xl(sheet([['ישן', 'חדש'], ['דנה כהן', 'אלכסנדרה רוזנברג-אברמוביץ מתל אביב '.repeat(3)]])));
check('ערך ארוך מוקטן עם אזהרה', /הוקטן/.test(r.result), r.result);

// מסמך ממעבד תמלילים: פסקה מיושרת לשני הצדדים וטבלה צפופה
writeFileSync(`${dir}lo.html`, `<html dir=rtl><meta charset=utf-8><body style="font-family:Liberation Serif;font-size:12pt"><p dir=rtl align=justify>${'הסכם זה נערך בין החברה לבין דנה כהן (להלן: הלווה), והוא מסדיר את תנאי ההלוואה בסך 1,000 ש"ח. '.repeat(4)}</p><table dir=rtl border=1 width=60%><tr><td>דנה כהן</td><td>1,000</td><td>הערה</td></tr></table></body></html>`);
execFileSync('soffice', ['--headless', '--convert-to', 'pdf:writer_web_pdf_Export', '--outdir', dir, `${dir}lo.html`], { stdio: 'ignore' });
r = await run('office', readFileSync(`${dir}lo.pdf`), xl(sheet([['ישן', 'חדש'], ['דנה כהן', 'אלכסנדרה רוזן'], [1000, 1250000.5]])));
console.log(r.result);
check('מסמך ממעבד תמלילים', (r.text?.match(/אלכסנדרה/g) ?? []).length === 5 && (r.text.match(/1,250,000\.5/g) ?? []).length === 5 && !r.text.includes('דנה') && !/[0-7]\d%/.test(r.result) && /שוליים/.test(r.result), r.result + r.text);
r = await run('quotes', readFileSync(`${dir}lo.pdf`), xl(sheet([['ישן', 'חדש'], ['ש"ח', 'דולר']])));
check('ערך עם גרשיים', (r.text?.match(/דולר/g) ?? []).length === 4 && !r.text.includes('ש"'), r.status + r.result);

const sc = await PDFDocument.create(); sc.addPage();
r = await run('scan', Buffer.from(await sc.save()), xl(sheet([['ישן', 'חדש'], ['א', 'ב']])));
check('סריקה מקבלת הודעה', /סריקה/.test(r.status), r.status);
await b.close();
console.log(failed ? `${failed} נכשלו` : 'הכול עבר'); process.exit(failed ? 1 : 0);
