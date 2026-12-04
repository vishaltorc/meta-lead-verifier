// Meta Lead Ads via the Graph API.
// Two ways in:
//   1. Sync (pull): lists the Page's lead forms and pulls leads created since the last sync.
//      Works on localhost, no public URL needed.
//   2. Webhook (push): Meta POSTs a leadgen_id to /meta/webhook; we fetch that lead.
//      Needs a public HTTPS URL (Cloudflare Tunnel, ngrok, or a server).
//
// Env:
//   META_ACCESS_TOKEN   Page access token with leads_retrieval, pages_show_list, pages_read_engagement, pages_manage_metadata, ads_management
//   META_PAGE_ID        the Facebook Page id (optional: "me" works with a Page token)
//   META_FORM_IDS       optional comma list to sync only these forms
//   META_APP_SECRET     verifies webhook signatures (X-Hub-Signature-256)
//   META_VERIFY_TOKEN   any string; type the same one in the App dashboard when adding the webhook
//   META_GRAPH_VERSION  default v27.0
import { createHmac, timingSafeEqual } from 'node:crypto';

const env = process.env;
const TOKEN = env.META_ACCESS_TOKEN || '';
const VERSION = env.META_GRAPH_VERSION || 'v27.0';
const PAGE = env.META_PAGE_ID || 'me';
const FORM_IDS = (env.META_FORM_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const LEAD_FIELDS = 'id,created_time,field_data,ad_id,ad_name,adset_name,campaign_name,form_id,platform,is_organic';
const GRAPH = 'https://graph.facebook.com/';

export const metaReady = !!TOKEN;
export const webhookReady = !!(env.META_APP_SECRET && env.META_VERIFY_TOKEN);

async function graph(pathOrUrl, params = {}) {
  // paging.next links come back as full graph.facebook.com URLs; nothing else is followed
  const u = new URL(pathOrUrl.startsWith(GRAPH) ? pathOrUrl : `${GRAPH}${VERSION}/${pathOrUrl}`);
  if (u.origin + '/' !== GRAPH) throw new Error('Refusing non-Graph URL');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  if (!u.searchParams.has('access_token')) u.searchParams.set('access_token', TOKEN);
  const r = await fetch(u, { signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`Meta: ${j.error?.message || `HTTP ${r.status}`}`);
  return j;
}

async function* pages(path, params, maxPages = 20) {
  let next = null;
  for (let i = 0; i < maxPages; i++) {
    const j = next ? await graph(next) : await graph(path, params);
    yield j.data || [];
    next = j.paging?.next;
    if (!next) return;
  }
}

// Graph lead → flat row the normaliser understands (full_name, email, phone_number, custom questions…)
export function leadToRow(m, formName = '') {
  const row = {
    meta_lead_id: String(m.id),
    created_time: m.created_time,
    campaign_name: m.campaign_name || m.ad_name || formName,
    form_name: formName,
    platform: m.platform,
  };
  for (const f of m.field_data || []) row[f.name] = (f.values || []).join(', ');
  return row;
}

const formNames = new Map();
async function formName(id) {
  if (!formNames.has(id)) {
    try { formNames.set(id, (await graph(String(id), { fields: 'name' })).name || ''); } catch { formNames.set(id, ''); }
  }
  return formNames.get(id);
}

export async function listForms() {
  const out = [];
  for await (const batch of pages(`${PAGE}/leadgen_forms`, { fields: 'id,name,status,leads_count', limit: '100' }, 5)) out.push(...batch);
  return out;
}

// Pull every lead created after `sinceUnix` from all forms (or META_FORM_IDS).
export async function pullLeads(sinceUnix) {
  if (!metaReady) throw new Error('Set META_ACCESS_TOKEN to sync from Meta');
  const forms = FORM_IDS.length ? await Promise.all(FORM_IDS.map(async (id) => ({ id, name: await formName(id) }))) : await listForms();
  const rows = [];
  const errors = [];
  for (const f of forms) {
    if (f.status && f.status !== 'ACTIVE' && !FORM_IDS.length) continue;
    formNames.set(f.id, f.name);
    try {
      for await (const batch of pages(`${f.id}/leads`, {
        fields: LEAD_FIELDS, limit: '100',
        filtering: [{ field: 'time_created', operator: 'GREATER_THAN', value: sinceUnix }],
      })) rows.push(...batch.map((m) => leadToRow(m, f.name)));
    } catch (e) { errors.push(`${f.name || f.id}: ${e.message}`); }
  }
  return { forms: forms.length, rows, errors };
}

export async function fetchLead(leadgenId, formId) {
  const m = await graph(String(leadgenId), { fields: LEAD_FIELDS });
  return leadToRow(m, await formName(formId || m.form_id));
}

// GET handshake: Meta sends hub.mode=subscribe&hub.verify_token=…&hub.challenge=…
export function verifyHandshake(q) {
  if (q.get('hub.mode') === 'subscribe' && env.META_VERIFY_TOKEN && q.get('hub.verify_token') === env.META_VERIFY_TOKEN) return q.get('hub.challenge');
  return null;
}

export function validSignature(rawBody, header) {
  if (!env.META_APP_SECRET || !header) return false;
  const expected = 'sha256=' + createHmac('sha256', env.META_APP_SECRET).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(header));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Pull leadgen ids out of a webhook body
export function leadgenEvents(body) {
  const out = [];
  for (const e of body?.entry || []) for (const c of e.changes || []) {
    if (c.field === 'leadgen' && c.value?.leadgen_id) out.push({ leadgenId: c.value.leadgen_id, formId: c.value.form_id });
  }
  return out;
}
