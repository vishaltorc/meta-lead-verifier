// Boots the real server on a free port with a temp data folder, then exercises it over HTTP.
// No API keys: LLM off, Meta sync off, webhook on with test secrets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let server, base, dataDir;

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

async function boot(extraEnv = {}) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    env: { PATH: process.env.PATH, NO_DOTENV: '1', PORT: String(port), DATA_DIR: dataDir, META_VERIFY_TOKEN: 'tv', META_APP_SECRET: 'ts', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => d.toString().includes('Meta Lead Verifier') && resolve());
    proc.on('exit', (c) => reject(new Error(`server exited ${c}`)));
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
  return { proc, base: `http://127.0.0.1:${port}` };
}

const J = { 'Content-Type': 'application/json' };
const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { ...J, ...headers }, body: JSON.stringify(body) });

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'lv-test-'));
  ({ proc: server, base } = await boot());
});
after(() => { server?.kill(); rmSync(dataDir, { recursive: true, force: true }); });

test('serves the UI and state', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  const s = await (await fetch(base + '/api/state')).json();
  assert.deepEqual(s.leads, []);
  assert.equal(s.keys.llm, false);
  assert.equal(s.keys.webhook, true);
});

test('blocks DNS rebinding, CSRF and oversize bodies', async () => {
  const code = (p, init) => fetch(base + p, init).then((r) => r.status);
  // fetch() cannot spoof Host, so use a raw request for that one
  const host = await new Promise((resolve) => {
    const s = net.connect(new URL(base).port, '127.0.0.1', () => s.write('GET /api/state HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n'));
    let buf = ''; s.on('data', (d) => (buf += d)); s.on('end', () => resolve(Number(buf.split(' ')[1])));
  });
  assert.equal(host, 403);
  assert.equal(await code('/api/reverify', { method: 'POST', headers: { 'Content-Type': 'text/plain; x=application/json' }, body: '{}' }), 415);
  assert.equal(await code('/api/meta/sync', { method: 'POST' }), 415);
  assert.equal(await code('/api/reverify', { method: 'POST', headers: { ...J, Origin: 'https://evil.example' }, body: '{}' }), 403);
  assert.equal(await code('/api/reverify', { method: 'POST', headers: { ...J, 'Sec-Fetch-Site': 'cross-site' }, body: '{}' }), 403);
  assert.equal(await code('/api/leads', { method: 'POST', headers: J, body: 'x'.repeat(6 * 1024 * 1024) }), 413);
});

test('imports leads, de-dupes Meta ids, verifies spam', async () => {
  const csvRows = readFileSync(path.join(ROOT, 'fixtures/sample-leads.csv'), 'utf8').trim().split('\n');
  const head = csvRows[0].split(',');
  const spam = Object.fromEntries(head.map((h, i) => [h, csvRows[2].split(',')[i] || '']));
  assert.equal((await (await post('/api/leads', { leads: [spam] })).json()).added, 1);
  const metaRow = { meta_lead_id: 'M1', full_name: 'Asha Example', phone_number: '+12025550199' };
  assert.equal((await (await post('/api/leads', { leads: [metaRow] })).json()).added, 1);
  assert.equal((await (await post('/api/leads', { leads: [metaRow] })).json()).added, 0, 'same Meta lead twice');

  let lead;
  for (let i = 0; i < 40 && lead?.state !== 'done'; i++) {
    await new Promise((r) => setTimeout(r, 250));
    lead = (await (await fetch(base + '/api/state')).json()).leads.find((l) => l.name === 'asdf asdf');
  }
  assert.equal(lead.verdict, 'Spam');
  assert.ok(lead.checks.flags.includes('Phone is one repeated digit'));
});

test('SSRF: a lead website on a private address is never fetched', async () => {
  await post('/api/leads', { leads: [{ full_name: 'Ravi Example', phone_number: '+12025550111', website: 'http://169.254.169.254/latest/meta-data/' }] });
  let lead;
  for (let i = 0; i < 40 && lead?.state !== 'done'; i++) {
    await new Promise((r) => setTimeout(r, 250));
    lead = (await (await fetch(base + '/api/state')).json()).leads.find((l) => l.name === 'Ravi Example');
  }
  assert.equal(lead.site.via, 'blocked');
  assert.ok(lead.checks.flags.includes('Website points to a private address'));
});

test('tool API: list, call, validate', async () => {
  const names = (await (await fetch(base + '/api/tools')).json()).map((t) => t.function.name);
  for (const n of ['call_queue', 'get_lead', 'log_call', 'sync_meta']) assert.ok(names.includes(n), n);
  const [first] = (await (await post('/api/tools/search_leads', { query: 'Asha' })).json()).result;
  const logged = (await (await post('/api/tools/log_call', { id: first.id, outcome: 'No answer', next_call: '2030-01-01T10:00:00Z', note: 'Try later' })).json()).result;
  assert.equal(logged.status, 'Attempted');
  assert.equal(logged.next_call, '2030-01-01T10:00:00.000Z');
  assert.equal((await post('/api/tools/update_lead', { id: first.id, status: 'Maybe' })).status, 400);
  assert.equal((await post('/api/tools/nope', {})).status, 404);
});

test('MCP over HTTP and through the stdio bridge', async () => {
  const init = await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
  assert.equal(init.result.serverInfo.name, 'meta-lead-verifier');
  assert.equal((await post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const list = await (await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.ok(list.result.tools.length >= 12);
  const bad = await (await post('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_lead', arguments: { id: 'nope' } } })).json();
  assert.equal(bad.result.isError, true);

  const out = execFileSync(process.execPath, [path.join(ROOT, 'mcp.mjs')], {
    input: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'pipeline_stats', arguments: {} } }) + '\n',
    env: { PATH: process.env.PATH, VERIFIER_URL: base }, timeout: 5000,
  }).toString();
  assert.ok(JSON.parse(JSON.parse(out).result.content[0].text).total >= 3);
});

test('Meta webhook: handshake and signature', async () => {
  const hs = await fetch(`${base}/meta/webhook?hub.mode=subscribe&hub.verify_token=tv&hub.challenge=777`);
  assert.equal(await hs.text(), '777');
  assert.equal((await fetch(`${base}/meta/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1`)).status, 403);
  const body = JSON.stringify({ object: 'page', entry: [] });
  const sig = 'sha256=' + createHmac('sha256', 'ts').update(body).digest('hex');
  assert.equal((await fetch(base + '/meta/webhook', { method: 'POST', headers: J, body })).status, 401);
  assert.equal((await fetch(base + '/meta/webhook', { method: 'POST', headers: { ...J, 'X-Hub-Signature-256': sig }, body })).status, 200);
});

test('API_TOKEN mode requires the token; exposed host without token refuses to start', async () => {
  const { proc, base: b } = await boot({ API_TOKEN: 'tok-test' });
  try {
    assert.equal((await fetch(b + '/api/state')).status, 401);
    assert.equal((await fetch(b + '/api/state', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.equal((await fetch(b + '/api/state', { headers: { Authorization: 'Bearer tok-test' } })).status, 200);
    assert.equal((await fetch(b + '/api/state', { headers: { 'x-api-key': 'tok-test' } })).status, 200);
  } finally { proc.kill(); }
  await assert.rejects(boot({ HOST: '0.0.0.0' }), /server exited 1/);
});
