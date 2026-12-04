import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

process.env.META_ACCESS_TOKEN = 'test-token';
process.env.META_PAGE_ID = '111';
process.env.META_APP_SECRET = 'test-secret';
process.env.META_VERIFY_TOKEN = 'test-verify';
const meta = await import('../lib/meta.mjs');
const fixture = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}`, import.meta.url)));

test('leadToRow flattens Graph field_data, keeps custom questions', () => {
  const row = meta.leadToRow(fixture('meta-lead.json'), 'Torc enquiry');
  assert.equal(row.meta_lead_id, '900000000000001');
  assert.equal(row.full_name, 'Asha Example');
  assert.equal(row['what_is_your_monthly_budget?'], '1-2 lakh');
  assert.equal(row.campaign_name, 'GTM Dec');
  assert.equal(row.form_name, 'Torc enquiry');
});

test('leadgenEvents reads the webhook payload', () => {
  assert.deepEqual(meta.leadgenEvents(fixture('meta-webhook.json')), [{ leadgenId: '900000000000001', formId: '200000000000001' }]);
  assert.deepEqual(meta.leadgenEvents({ entry: [{ changes: [{ field: 'feed', value: {} }] }] }), []);
});

test('webhook handshake and signature', () => {
  const q = (t) => new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': '42' });
  assert.equal(meta.verifyHandshake(q('test-verify')), '42');
  assert.equal(meta.verifyHandshake(q('wrong')), null);
  const body = Buffer.from(JSON.stringify(fixture('meta-webhook.json')));
  const sig = 'sha256=' + createHmac('sha256', 'test-secret').update(body).digest('hex');
  assert.equal(meta.validSignature(body, sig), true);
  assert.equal(meta.validSignature(body, 'sha256=00'), false);
  assert.equal(meta.validSignature(Buffer.from('tampered'), sig), false);
});

test('pullLeads: skips archived forms, follows paging, filters by time', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    seen.push(u.pathname + (u.searchParams.has('after') ? '?after' : ''));
    assert.equal(u.searchParams.get('access_token'), 'test-token');
    if (u.pathname.endsWith('/111/leadgen_forms')) return Response.json({ data: [{ id: 'f1', name: 'Torc enquiry', status: 'ACTIVE' }, { id: 'f2', name: 'Old', status: 'ARCHIVED' }] });
    if (u.pathname.endsWith('/f1/leads') && !u.searchParams.has('after')) {
      assert.match(u.searchParams.get('filtering'), /GREATER_THAN.*1700000000/);
      return Response.json({ data: [fixture('meta-lead.json')], paging: { next: 'https://graph.facebook.com/v27.0/f1/leads?after=abc&access_token=test-token' } });
    }
    if (u.pathname.endsWith('/f1/leads')) return Response.json({ data: [{ id: 'L2', field_data: [{ name: 'email', values: ['b@example.com'] }] }] });
    return Response.json({ error: { message: `unexpected ${u.pathname}` } }, { status: 400 });
  });
  const r = await meta.pullLeads(1700000000);
  assert.equal(r.forms, 2);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map((x) => x.meta_lead_id), ['900000000000001', 'L2']);
  assert.ok(!seen.some((p) => p.includes('/f2/')), 'archived form not pulled');
});

test('a hostile paging link never leaves graph.facebook.com', async (t) => {
  const hosts = new Set();
  let n = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    hosts.add(u.host);
    if (u.pathname.endsWith('/leadgen_forms')) return Response.json({ data: [{ id: 'f1', name: 'x', status: 'ACTIVE' }] });
    return Response.json({ data: [], paging: n++ ? undefined : { next: 'https://evil.example/steal' } });
  });
  await meta.pullLeads(0);
  assert.deepEqual([...hosts], ['graph.facebook.com']);
});
