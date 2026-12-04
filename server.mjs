// Meta Lead Verifier · Torc Infotech
// Zero-dependency Node server. Run:  node server.mjs   → http://localhost:4317
// Optional env: FIRECRAWL_API_KEY (better scraping), ANTHROPIC_API_KEY (AI ICP scoring + battle cards)

import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolveMx, resolve4 } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(DIR, 'data');
const LEADS_FILE = path.join(DATA, 'leads.json');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const PORT = Number(process.env.PORT || 4317);
const FIRECRAWL = process.env.FIRECRAWL_API_KEY || '';
const CLAUDE = process.env.ANTHROPIC_API_KEY || '';
const CLAUDE_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com') + '/v1/messages';
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

const DEFAULT_SETTINGS = {
  offer: 'Torc Infotech: websites, custom software, Meta/Google ads and GTM automation for growing businesses.',
  icp: 'Owner-led or funded businesses with 10–500 staff that sell online or need leads: SaaS, IT services, D2C brands, clinics, real estate, education. Decision makers: founder, CEO, director, marketing head.',
  include: 'software, saas, it services, technology, ecommerce, d2c, startup, agency, real estate, clinic, hospital, education, edtech, marketing, digital',
  exclude: 'student, job seeker, looking for job, need a job, internship, fresher, salary, mlm, network marketing, personal loan',
};

// ---------- storage ----------
let leads = [];
let settings = { ...DEFAULT_SETTINGS };
async function load() {
  if (!existsSync(DATA)) await mkdir(DATA, { recursive: true });
  if (existsSync(LEADS_FILE)) leads = JSON.parse(await readFile(LEADS_FILE, 'utf8'));
  if (existsSync(SETTINGS_FILE)) settings = { ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(SETTINGS_FILE, 'utf8')) };
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeFile(LEADS_FILE, JSON.stringify(leads, null, 1)), 150);
}

// ---------- normalising Meta lead rows ----------
const FIELD_MAP = {
  name: ['full_name', 'name', 'full name', 'first_name'],
  email: ['email', 'email_address', 'work_email', 'e-mail'],
  phone: ['phone_number', 'phone', 'mobile', 'mobile_number', 'whatsapp', 'whatsapp_number', 'contact_number'],
  company: ['company_name', 'company', 'business_name', 'organisation', 'organization', 'brand'],
  website: ['website', 'company_website', 'website_url', 'url', 'site'],
  title: ['job_title', 'designation', 'title', 'role', 'position'],
  city: ['city', 'location', 'state', 'country'],
  created: ['created_time', 'created', 'submitted', 'date', 'timestamp'],
  campaign: ['campaign_name', 'campaign', 'ad_name', 'form_name'],
};
const META_NOISE = new Set(['id', 'ad_id', 'adset_id', 'adset_name', 'campaign_id', 'form_id', 'is_organic', 'platform', 'lead_status', 'inbox_url', 'is_qualified', 'is_quality', 'ad_name', 'form_name', 'campaign_name']);
const keyOf = (k) => String(k).trim().toLowerCase().replace(/[?:]/g, '').replace(/\s+/g, '_');

function normalise(raw) {
  const flat = {};
  for (const [k, v] of Object.entries(raw || {})) if (v != null && String(v).trim() !== '') flat[keyOf(k)] = String(v).trim();
  const lead = { answers: {} };
  const used = new Set();
  for (const [field, keys] of Object.entries(FIELD_MAP)) {
    for (const k of keys) {
      const kk = keyOf(k);
      if (flat[kk] && !lead[field]) { lead[field] = flat[kk]; used.add(kk); }
    }
  }
  if (!lead.name && (flat.first_name || flat.last_name)) lead.name = [flat.first_name, flat.last_name].filter(Boolean).join(' ');
  for (const [k, v] of Object.entries(flat)) if (!used.has(k) && !META_NOISE.has(k) && k !== 'last_name') lead.answers[k] = v;
  // Meta prefixes values like "p:+91..." in some exports
  if (lead.phone) lead.phone = lead.phone.replace(/^p:/i, '');
  return lead;
}

// ---------- genuineness checks ----------
const DISPOSABLE = new Set('mailinator.com guerrillamail.com 10minutemail.com tempmail.com temp-mail.org yopmail.com trashmail.com sharklasers.com getnada.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com emailondeck.com mohmal.com tempail.com moakt.com'.split(' '));
const FREEMAIL = new Set('gmail.com yahoo.com yahoo.co.in hotmail.com outlook.com live.com icloud.com aol.com rediffmail.com protonmail.com proton.me gmx.com zoho.com ymail.com msn.com me.com'.split(' '));
const JUNK_WORDS = /\b(test|testing|asdf|qwerty|abc|xyz|dummy|fake|sample|none|na|n\/a|nil|null|no|nothing|hello|hi)\b/i;

function digitsOf(p) { return String(p || '').replace(/\D/g, ''); }

function checkPhone(phone) {
  const out = { ok: false, flags: [] };
  if (!phone) { out.flags.push('No phone number'); return out; }
  let d = digitsOf(phone);
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length < 8 || d.length > 15) { out.flags.push(`Phone has ${d.length} digits`); return out; }
  if (/^(\d)\1+$/.test(d)) { out.flags.push('Phone is one repeated digit'); return out; }
  if ('01234567890123456789'.includes(d) || '98765432109876543210'.includes(d)) { out.flags.push('Phone is a number sequence'); return out; }
  const uniq = new Set(d).size;
  if (uniq <= 3) out.flags.push('Phone uses only ' + uniq + ' distinct digits');
  if (d.length === 10 && /^[0-5]/.test(d) && String(phone).replace(/\s/g, '').match(/^(\+?91)?[0-9]{10}$/)) out.flags.push('Not a valid Indian mobile prefix');
  out.ok = out.flags.length === 0;
  return out;
}

function looksGibberish(s) {
  if (!s) return false;
  const t = s.toLowerCase().replace(/[^a-z]/g, '');
  if (t.length < 2) return true;
  if (/(.)\1{3,}/.test(t)) return true;
  if (t.length >= 5 && !/[aeiouy]/.test(t)) return true;
  if (/(qwer|asdf|zxcv|hjkl|sdfg|dfgh|fghj)/.test(t)) return true;
  return JUNK_WORDS.test(s.trim()) && s.trim().split(/\s+/).length <= 2;
}

async function checkEmail(email) {
  const out = { ok: false, flags: [], domain: '', free: false, mx: false };
  if (!email) { out.flags.push('No email'); return out; }
  const m = email.toLowerCase().match(/^[^\s@]+@([a-z0-9.-]+\.[a-z]{2,})$/);
  if (!m) { out.flags.push('Email is not well formed'); return out; }
  out.domain = m[1];
  out.free = FREEMAIL.has(out.domain);
  if (DISPOSABLE.has(out.domain)) out.flags.push('Disposable email domain');
  if (looksGibberish(email.split('@')[0]) && email.split('@')[0].length > 3) out.flags.push('Email name looks random');
  try { const mx = await resolveMx(out.domain); out.mx = mx.length > 0; } catch { out.mx = false; }
  if (!out.mx) out.flags.push('Email domain has no mail server');
  out.ok = out.flags.length === 0;
  return out;
}

// ---------- web scraping ----------
function cleanUrl(u) {
  if (!u) return '';
  u = u.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  try { const x = new URL(u); return x.hostname.includes('.') ? x.origin + x.pathname : ''; } catch { return ''; }
}
const SOCIAL = /(facebook|instagram|linkedin|wa\.me|whatsapp|youtube|twitter|x\.com|linktr\.ee)/i;

async function scrape(url) {
  if (!url) return null;
  if (FIRECRAWL) {
    try {
      const r = await fetch('https://api.firecrawl.dev/v1/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FIRECRAWL}` },
        body: JSON.stringify({ url, formats: ['markdown'], onlyMainContent: true, timeout: 25000 }),
        signal: AbortSignal.timeout(30000),
      });
      const j = await r.json();
      if (j.success && j.data?.markdown) {
        return { url, ok: true, via: 'firecrawl', title: j.data.metadata?.title || '', description: j.data.metadata?.description || '', text: j.data.markdown.slice(0, 6000) };
      }
    } catch { /* fall through to direct fetch */ }
  }
  try {
    const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) LeadVerifier/1.0' }, signal: AbortSignal.timeout(12000) });
    const html = await r.text();
    const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
    const description = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || [])[1] || '';
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
    return { url, ok: r.ok && text.length > 200, via: 'direct', status: r.status, title: title.trim(), description, text: text.slice(0, 6000) };
  } catch (e) {
    return { url, ok: false, via: 'direct', error: String(e.cause?.code || e.name || e.message) };
  }
}

async function findWebsite(company, city) {
  if (!FIRECRAWL || !company || looksGibberish(company)) return '';
  try {
    const r = await fetch('https://api.firecrawl.dev/v1/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${FIRECRAWL}` },
      body: JSON.stringify({ query: `${company} ${city || ''} official website`.trim(), limit: 3 }),
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json();
    const hit = (j.data || []).find((d) => d.url && !SOCIAL.test(d.url) && !/justdial|indiamart|zaubacorp|tofler|glassdoor|naukri|wikipedia/i.test(d.url));
    return hit ? new URL(hit.url).origin : '';
  } catch { return ''; }
}

// ---------- ICP scoring ----------
function keywordIcp(lead, site) {
  const hay = [lead.company, lead.title, site?.title, site?.description, site?.text, ...Object.values(lead.answers || {})].join(' ').toLowerCase();
  const list = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const hits = list(settings.include).filter((k) => hay.includes(k));
  const bad = list(settings.exclude).filter((k) => hay.includes(k));
  let score = 35 + hits.length * 15 - bad.length * 30;
  if (site?.ok) score += 10;
  score = Math.max(0, Math.min(100, score));
  return {
    icp_score: score,
    industry: hits[0] ? hits[0][0].toUpperCase() + hits[0].slice(1) : 'Unknown',
    what_they_do: site?.description || site?.title || '',
    icp_reason: hits.length || bad.length
      ? `Matched ${hits.length ? hits.join(', ') : 'no ICP keywords'}${bad.length ? `; red flags: ${bad.join(', ')}` : ''}.`
      : 'Not enough information to match against the ICP.',
    opener: `Hi ${firstName(lead.name)}, this is from Torc Infotech. You filled our form${lead.campaign ? ` on “${lead.campaign}”` : ''}. Do you have two minutes?`,
    pain_points: [],
    objection: 'Send me details on WhatsApp.',
    objection_reply: 'Happy to. So I send the right thing, what is the one result you want in the next 90 days?',
    ai: false,
  };
}
const firstName = (n) => (n || 'there').trim().split(/\s+/)[0];

async function claudeIcp(lead, site, checks) {
  const prompt = `You qualify inbound Meta (Facebook/Instagram) ad leads for a sales team.

WHAT WE SELL:
${settings.offer}

OUR IDEAL CUSTOMER (ICP):
${settings.icp}

LEAD FORM DATA:
${JSON.stringify({ name: lead.name, email: lead.email, phone: lead.phone, company: lead.company, title: lead.title, city: lead.city, website: lead.website, campaign: lead.campaign, answers: lead.answers }, null, 1)}

AUTOMATED CHECKS:
${JSON.stringify(checks)}

THEIR WEBSITE (scraped${site?.ok ? '' : ', FAILED or missing'}):
${site?.ok ? `Title: ${site.title}\nDescription: ${site.description}\n${site.text.slice(0, 4500)}` : 'No usable website content.'}

Return ONLY a JSON object, no prose, with these keys:
{"industry": short label,
 "what_they_do": one sentence on the business, from evidence,
 "size_guess": "solo" | "small" | "mid" | "large" | "unknown",
 "is_real_business": true | false | null,
 "spam_signals": [short strings, only if you see real evidence],
 "icp_score": 0-100 (how well they match what we sell and our ICP; a wrong industry is under 30),
 "icp_reason": one or two sentences citing the evidence,
 "opener": a natural first line for the call, using their name and business,
 "pain_points": [2-3 likely pains we can solve, specific to them],
 "objection": the most likely objection,
 "objection_reply": a short reply to it}`;
  const r = await fetch(CLAUDE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': CLAUDE, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 900, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(60000),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `Claude HTTP ${r.status}`);
  const text = (j.content || []).map((c) => c.text || '').join('');
  const obj = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  obj.icp_score = Math.max(0, Math.min(100, Number(obj.icp_score) || 0));
  obj.ai = true;
  return obj;
}

// ---------- conversion odds ----------
// How likely is this lead to convert, 0–100? This is the business call that ranks the call queue.
// Tune the weights to match what you see in your own pipeline.
function conversionOdds({ genuine, icp, lead, emailCheck, site }) {
  if (genuine < 35) return Math.round(genuine / 10);           // spam: never worth a dial
  const ageHours = lead.created ? (Date.now() - new Date(lead.created).getTime()) / 36e5 : 0;
  const freshness = ageHours < 1 ? 1 : ageHours < 24 ? 0.85 : ageHours < 72 ? 0.65 : 0.45; // speed-to-lead decay
  const senior = /(founder|owner|ceo|md|director|head|vp|partner|proprietor|president|cmo|cto)/i.test(lead.title || '') ? 1.15 : 1;
  const workEmail = emailCheck?.domain && !emailCheck.free ? 1.1 : 1;
  const hasSite = site?.ok ? 1.05 : 0.9;
  const base = icp * 0.6 + genuine * 0.4;                        // ICP fit matters more than form hygiene
  return Math.max(1, Math.min(95, Math.round(base * 0.55 * freshness * senior * workEmail * hasSite)));
}

// ---------- verify pipeline ----------
// don't spend a Firecrawl search on a lead that is already obvious junk
const genuineEnough = (flags) => flags.length < 2;

async function verify(lead) {
  lead.state = 'verifying';
  save();
  try {
    const [phoneCheck, emailCheck] = await Promise.all([Promise.resolve(checkPhone(lead.phone)), checkEmail(lead.email)]);
    const flags = [...phoneCheck.flags, ...emailCheck.flags];
    const good = [];
    if (phoneCheck.ok) good.push('Phone format valid');
    if (emailCheck.mx && !emailCheck.free && !DISPOSABLE.has(emailCheck.domain)) good.push(`Work email on ${emailCheck.domain}, which receives mail`);
    if (looksGibberish(lead.name)) flags.push('Name looks fake');
    if (lead.company && looksGibberish(lead.company)) flags.push('Company name looks fake');

    const dupes = leads.filter((l) => l.id !== lead.id && ((lead.phone && digitsOf(l.phone).slice(-10) === digitsOf(lead.phone).slice(-10)) || (lead.email && l.email?.toLowerCase() === lead.email.toLowerCase())));
    if (dupes.length) flags.push(`Duplicate of ${dupes.length} other lead${dupes.length > 1 ? 's' : ''}`);

    // Work out the website: form field → work-email domain → web search by company name
    let url = cleanUrl(lead.website);
    let urlSource = url ? 'form' : '';
    if (url && SOCIAL.test(url)) { good.push('Gave a social profile as website'); url = ''; }
    if (!url && emailCheck.domain && !emailCheck.free && emailCheck.mx && !DISPOSABLE.has(emailCheck.domain)) { url = `https://${emailCheck.domain}`; urlSource = 'email domain'; }
    if (!url && lead.company && genuineEnough(flags)) { url = await findWebsite(lead.company, lead.city); urlSource = url ? 'web search' : ''; }
    let site = url ? await scrape(url) : null;
    if (site && !site.ok && urlSource === 'form') {
      try { await resolve4(new URL(url).hostname); flags.push('Website did not load'); } catch { flags.push('Website domain does not exist'); }
    }
    if (site?.ok) {
      good.push(`Website loads (${urlSource})`);
      if (emailCheck.domain && !emailCheck.free && !new URL(site.url).hostname.endsWith(emailCheck.domain.replace(/^www\./, '')) && urlSource === 'form') flags.push('Email domain differs from website');
    }

    // Genuine score: start trusted, subtract per flag, add for corroboration
    let genuine = 70 + good.length * 6 - flags.length * 18;
    if (!lead.phone && !lead.email) genuine -= 40;
    const checks = { flags, good, phone_ok: phoneCheck.ok, email_mx: emailCheck.mx, free_email: emailCheck.free, website: site ? { url: site.url, loaded: site.ok, via: site.via } : null };

    let icp;
    try { icp = CLAUDE ? await claudeIcp(lead, site, checks) : keywordIcp(lead, site); }
    catch (e) { icp = { ...keywordIcp(lead, site), ai_error: String(e.message || e) }; }
    if (icp.is_real_business === false) genuine -= 20;
    if (icp.is_real_business === true) genuine += 10;
    for (const s of icp.spam_signals || []) if (!flags.includes(s)) flags.push(s);
    genuine = Math.max(0, Math.min(100, genuine));

    lead.verdict = genuine >= 65 ? 'Genuine' : genuine >= 35 ? 'Suspect' : 'Spam';
    lead.genuine = genuine;
    lead.icp = icp;
    lead.checks = checks;
    lead.site = site ? { url: site.url, ok: site.ok, title: site.title, description: site.description, via: site.via } : null;
    lead.odds = conversionOdds({ genuine, icp: icp.icp_score, lead, emailCheck, site });
    lead.state = 'done';
    lead.verifiedAt = new Date().toISOString();
  } catch (e) {
    lead.state = 'error';
    lead.error = String(e.message || e);
  }
  save();
}

// small worker pool so a 500-row import does not open 500 sockets
const queue = [];
let running = 0;
function enqueue(lead) { queue.push(lead); pump(); }
function pump() {
  while (running < 4 && queue.length) {
    const l = queue.shift();
    running++;
    verify(l).finally(() => { running--; pump(); });
  }
}

function addLeads(rows) {
  const added = [];
  for (const raw of [].concat(rows || [])) {
    const n = normalise(raw);
    if (!n.name && !n.email && !n.phone) continue;
    // Meta writes "2026-12-04T10:15:00+0530"; Date() wants "+05:30"
    const when = new Date(String(n.created || '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    const created = isNaN(when) ? new Date().toISOString() : when.toISOString();
    const lead = { id: randomUUID().slice(0, 8), ...n, created, importedAt: new Date().toISOString(), state: 'queued', status: 'New', notes: [], calls: [], nextCall: null };
    leads.unshift(lead);
    added.push(lead);
    enqueue(lead);
  }
  save();
  return added;
}

// ---------- http ----------
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const body = (req) => new Promise((ok, bad) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } }); });

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return send(res, 200, await readFile(path.join(DIR, 'index.html')), 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/logo.svg') return send(res, 200, await readFile(path.join(DIR, 'logo.svg')), 'image/svg+xml');
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, { leads, settings, keys: { firecrawl: !!FIRECRAWL, claude: !!CLAUDE } });
    if (req.method === 'POST' && p === '/api/settings') { settings = { ...settings, ...(await body(req)) }; await writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 1)); return send(res, 200, settings); }
    // /api/leads accepts one lead or an array: use it from the CSV import, Zapier, Make or a Meta webhook relay
    if (req.method === 'POST' && (p === '/api/leads' || p === '/api/import')) { const b = await body(req); return send(res, 200, { added: addLeads(b.leads || b).length }); }
    if (req.method === 'POST' && p === '/api/reverify') { leads.forEach(enqueue); return send(res, 200, { queued: leads.length }); }
    const m = p.match(/^\/api\/leads\/([\w-]+)(\/verify)?$/);
    if (m) {
      const lead = leads.find((l) => l.id === m[1]);
      if (!lead) return send(res, 404, { error: 'not found' });
      if (req.method === 'POST' && m[2]) { enqueue(lead); return send(res, 200, lead); }
      if (req.method === 'DELETE') { leads = leads.filter((l) => l !== lead); save(); return send(res, 200, { ok: true }); }
      if (req.method === 'PATCH') {
        const b = await body(req);
        if (b.status) lead.status = b.status;
        if ('nextCall' in b) lead.nextCall = b.nextCall || null;
        if (b.note) lead.notes.unshift({ at: new Date().toISOString(), text: String(b.note).slice(0, 2000) });
        if (b.call) lead.calls.unshift({ at: new Date().toISOString(), outcome: b.call });
        save();
        return send(res, 200, lead);
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: String(e.message || e) });
  }
}).listen(PORT, async () => {
  await load();
  leads.filter((l) => l.state === 'verifying' || l.state === 'queued').forEach(enqueue);
  console.log(`Meta Lead Verifier → http://localhost:${PORT}`);
  console.log(`  Firecrawl: ${FIRECRAWL ? 'on' : 'off (direct fetch)'}   Claude ICP: ${CLAUDE ? CLAUDE_MODEL : 'off (keyword match)'}`);
});
