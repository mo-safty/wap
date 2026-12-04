// WAP · قراءة حجوزات iCal لكل وحدة وكتابتها في بيانات التطبيق (app_kv → المفتاح "ical")
// يشتغل من GitHub Actions الآن، ويمكن تشغيله كما هو على أي سيرفر:  WAP_USER=… WAP_PASS=… node tools/ical-sync.mjs
// لا يطبع روابط iCal ولا كلمات السر ولا أسماء الضيوف.
import { readFileSync } from 'node:fs';

const DAY = 864e5;
const TZ = 'Africa/Cairo';
const isoIn = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ── قراءة ملف iCal ──
export function parseIcs(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = []; let ev = null;
  const toDate = (name, val) => {
    const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?/.exec(String(val || '').trim()); if (!m) return null;
    if (!m[4] || /VALUE=DATE(?!-)/i.test(name)) return { date: m[1] + '-' + m[2] + '-' + m[3], time: '' };
    if (m[7]) { const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])); const hm = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d); return { date: isoIn(d), time: hm }; }
    return { date: m[1] + '-' + m[2] + '-' + m[3], time: m[4] + ':' + m[5] };
  };
  for (const ln of lines) {
    if (/^BEGIN:VEVENT/i.test(ln)) { ev = {}; continue; }
    if (/^END:VEVENT/i.test(ln)) { if (ev && ev.s && ev.e) out.push(ev); ev = null; continue; }
    if (!ev) continue;
    const i = ln.indexOf(':'); if (i < 0) continue; const name = ln.slice(0, i), val = ln.slice(i + 1); const key = name.split(';')[0].toUpperCase();
    if (key === 'DTSTART') ev.s = toDate(name, val);
    else if (key === 'DTEND') ev.e = toDate(name, val);
    else if (key === 'SUMMARY') ev.sum = val;
    else if (key === 'UID') ev.uid = val;
    else if (key === 'STATUS') ev.status = val.toUpperCase();
  }
  return out;
}
// حجز حقيقي أم أيام مقفولة؟ (الأيام المقفولة لا تُنشئ تذاكر)
const isBlock = (ev) => ev.status === 'CANCELLED' || /not available|unavailable|blocked|closed|owner|maintenance/i.test(ev.sum || '');
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

export function bookingsOf(text, todayIso) {
  const from = addDays(todayIso, -1), to = addDays(todayIso, 90); const seen = {}; const L = [];
  parseIcs(text).forEach((ev) => {
    if (isBlock(ev)) return; const a = ev.s.date, b = ev.e.date; if (!(b > a) || b < from || a > to) return;
    const k = a + '>' + b; if (seen[k]) return; seen[k] = 1;
    L.push({ in: a, out: b, ot: ev.e.time || '', it: ev.s.time || '', u: hash(String(ev.uid || k)) });
  });
  return L.sort((x, y) => (x.out + x.in).localeCompare(y.out + y.in));
}

async function main() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const cfg = /window\.WAP_CFG = \{ url: '([^']+)', key: '([^']+)' \}/.exec(html); if (!cfg) throw new Error('WAP_CFG not found in index.html');
  const URL0 = cfg[1], KEY = cfg[2];
  let DEF = {}; { const m = /WAPU_ICAL = (\{.*?\});/.exec(html); if (m) { try { DEF = JSON.parse(m[1].replace(/\\"/g, '"')); } catch (e) { DEF = {}; } } }
  const user = String(process.env.WAP_USER || '').trim().toLowerCase(), pass = process.env.WAP_PASS || '';
  if (!user || !pass) { console.log('WAP_USER / WAP_PASS not set yet · nothing done'); return; }
  const email = user.includes('@') ? user : user + '@wap.app';
  const J = async (path, init) => { const r = await fetch(URL0 + path, init); const t = await r.text(); if (!r.ok) throw new Error(path.split('?')[0] + ' → ' + r.status + ' ' + t.slice(0, 160)); return t ? JSON.parse(t) : null; };
  const ses = await J('/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: pass }) });
  const H = { apikey: KEY, authorization: 'Bearer ' + ses.access_token, 'content-type': 'application/json' };
  const rows = await J('/rest/v1/app_kv?select=k,v&k=in.(%22org%2Funits%22,%22ical%22)', { headers: H });
  const units = ((rows.find((r) => r.k === 'org/units') || {}).v) || []; const prev = ((rows.find((r) => r.k === 'ical') || {}).v) || {};
  if (!Array.isArray(units) || !units.length) throw new Error('لا توجد وحدات في بيانات التطبيق');
  const today = isoIn(new Date()); const out = { v: 1, ts: Date.now(), day: today, units: {}, err: {} }; let ok = 0, bad = 0, none = 0, total = 0;
  for (const U of units) {
    if (!U || !U.id || U.active === false) continue; const link = String(U.ical || DEF[U.id] || '').trim();
    if (!/^https?:\/\//i.test(link)) { none++; continue; }
    try {
      const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 25000);
      const r = await fetch(link, { signal: ac.signal, headers: { 'user-agent': 'WAP-iCal-Sync/1' } }); clearTimeout(tm);
      if (!r.ok) throw new Error('HTTP ' + r.status); const txt = await r.text(); if (!/BEGIN:VCALENDAR/i.test(txt)) throw new Error('ليس ملف iCal');
      out.units[U.id] = bookingsOf(txt, today); total += out.units[U.id].length; ok++;
    } catch (e) { bad++; out.err[U.id] = String(e && e.message || e).slice(0, 80); if (prev.units && prev.units[U.id]) out.units[U.id] = prev.units[U.id]; } // فشل القراءة: نحتفظ بآخر حجوزات معروفة
  }
  // لا نكتب إلا لو المحتوى تغيّر (غير وقت القراءة) أو مرّت ساعة، حتى لا نُحدّث التطبيق بلا داعٍ
  const same = JSON.stringify(prev.units || {}) === JSON.stringify(out.units) && JSON.stringify(prev.err || {}) === JSON.stringify(out.err) && prev.day === out.day;
  if (!same || !prev.ts || Date.now() - prev.ts > 3600e3) {
    await J('/rest/v1/app_kv?on_conflict=k', { method: 'POST', headers: { ...H, prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([{ k: 'ical', v: out, updated_at: new Date().toISOString(), updated_by: ses.user.id }]) });
  }
  { const all = Object.values(out.units).flat(); const c = (n) => all.filter((b) => b.out === addDays(today, n)).length; console.log('checkouts · today: ' + c(0) + ' · tomorrow: ' + c(1) + ' · next 14 days: ' + all.filter((b) => b.out >= today && b.out <= addDays(today, 13)).length); }
  console.log('units with link: ' + (ok + bad) + ' · read ok: ' + ok + ' · failed: ' + bad + ' · without link: ' + none + ' · bookings: ' + total + (same ? ' · no change' : ' · updated'));
  if (ok === 0 && bad > 0) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) main().catch((e) => { console.error('FAILED: ' + (e && e.message || e)); process.exit(1); });
