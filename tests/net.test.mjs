import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPrivateIp, assertPublicUrl, pinnedRequest, safeFetch } from '../lib/net.mjs';

test('isPrivateIp: internal ranges blocked, public allowed', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', '::ffff:7f00:1', '::ffff:127.0.0.1', '::7f00:1', 'fe80::1', 'fd00::1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', 'not-an-ip'])
    assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '23.192.228.80', '2606:4700::1', '2600:1406::1'])
    assert.equal(isPrivateIp(ip), false, ip);
});

test('assertPublicUrl: rejects every disguised internal address', async () => {
  for (const u of ['http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[0:0:0:0:0:ffff:7f00:1]/', 'http://[::1]/',
    'http://127.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://169.254.169.254/latest/meta-data/', 'http://localhost/'])
    await assert.rejects(assertPublicUrl(u), /Blocked/, u);
  await assert.rejects(assertPublicUrl('ftp://example.org/'), /http/);
  await assert.rejects(assertPublicUrl('http://example.org:8080/'), /ports/);
  await assert.rejects(assertPublicUrl('http://user:pw@example.org/'), /credentials/);
});

test('pinnedRequest: hard deadline stops a slow-drip server', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200);
    const t = setInterval(() => res.write('x'), 200);
    res.on('close', () => clearInterval(t));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const t0 = Date.now();
  await assert.rejects(pinnedRequest({ url: new URL(`http://drip.test:${srv.address().port}/`), address: '127.0.0.1', family: 4 },
    { headers: {}, timeoutMs: 1000, maxBytes: 1e6 }), /Timed out/);
  assert.ok(Date.now() - t0 < 2000);
  srv.close();
});

test('pinnedRequest: connects to the pinned address, not DNS', async () => {
  const srv = http.createServer((req, res) => res.end(`host=${req.headers.host}`)).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const r = await pinnedRequest({ url: new URL(`http://does-not-resolve.invalid:${srv.address().port}/`), address: '127.0.0.1', family: 4 },
    { headers: {}, timeoutMs: 2000, maxBytes: 1e6 });
  assert.equal(r.status, 200);
  assert.match(r.body.toString(), /does-not-resolve\.invalid/);
  srv.close();
});

test('safeFetch: real public page (NETWORK=1 only)', { skip: !process.env.NETWORK }, async () => {
  const r = await safeFetch('https://example.org/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Example Domain/);
});
