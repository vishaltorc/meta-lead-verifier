// Outbound fetching with an SSRF guard. Lead forms are user input, so a "website" could be
// http://169.254.169.254/, http://[::ffff:7f00:1]/ or a DNS name that resolves to 10.x.
// Every hop is resolved, every address is checked against a subnet block list, and the
// connection is pinned to the address that passed, so DNS rebinding cannot swap it afterwards.
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

// Separate lists: a single BlockList also matches plain IPv4 against the ::ffff:0:0/96 rule,
// which would block the whole IPv4 internet.
const V4 = new net.BlockList();
const V6 = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) V4.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['::', 96],            // unspecified, loopback, IPv4-compatible
  ['::ffff:0:0', 96],                               // IPv4-mapped, in any spelling
  ['64:ff9b::', 96], ['64:ff9b:1::', 48],           // NAT64
  ['2001::', 32], ['2002::', 16],                   // Teredo, 6to4 (can embed private IPv4)
  ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) V6.addSubnet(a, p, 'ipv6');

export function isPrivateIp(ip) {
  const family = net.isIP(ip);
  if (!family) return true; // not an IP we understand: refuse
  return family === 6 ? V6.check(ip, 'ipv6') : V4.check(ip, 'ipv4');
}

// Resolves the URL and returns one checked address to connect to. Throws if any address is internal.
export async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Only ports 80 and 443');
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('Blocked private or internal address');
  return { url: u, address: addrs[0].address, family: addrs[0].family };
}

// One request, connected to the pre-checked address (TLS still verifies the real hostname).
export function pinnedRequest({ url, address, family }, { headers, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(url, {
      method: 'GET',
      headers: { 'Accept-Encoding': 'identity', ...headers },
      timeout: Math.min(timeoutMs, 8000), // idle-socket timeout: catches a stalled connect
      lookup: (_host, opts, cb) => (opts?.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
    }, (res) => {
      if (Number(res.headers['content-length'] || 0) > maxBytes * 4) { res.destroy(); return finish(reject, new Error('Page too large')); }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        chunks.push(c);
        if (size >= maxBytes) res.destroy(); // stop reading; keep what we have
      });
      const done = () => finish(resolve, { status: res.statusCode, location: res.headers.location, body: Buffer.concat(chunks) });
      res.on('end', done);
      res.on('close', done);
      res.on('error', (e) => finish(reject, e));
    });
    // Hard deadline for connect + headers + body. The socket timeout above only fires when the
    // connection goes idle, so a server dripping one byte every few seconds would never trip it.
    const timer = setTimeout(() => { finish(reject, new Error('Timed out')); req.destroy(); }, timeoutMs);
    req.on('timeout', () => { finish(reject, new Error('Timed out')); req.destroy(); });
    req.on('error', (e) => finish(reject, e));
    req.end();
  });
}

// Fetch a public page: manual redirects (each hop re-checked and re-pinned), byte cap, timeout.
export async function safeFetch(raw, { maxBytes = 1_500_000, timeoutMs = 12000, headers = {} } = {}) {
  let url = raw;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop < 5; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('Timed out');
    const target = await assertPublicUrl(url);
    const r = await pinnedRequest(target, { headers, timeoutMs: left, maxBytes });
    if (r.status >= 300 && r.status < 400 && r.location) {
      url = new URL(r.location, target.url).href;
      continue;
    }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, url: target.url.href, text: r.body.toString('utf8') };
  }
  throw new Error('Too many redirects');
}
