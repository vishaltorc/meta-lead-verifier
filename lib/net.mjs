// Outbound fetching with an SSRF guard. Lead forms are user input, so a "website" could be
// http://169.254.169.254/ or http://localhost:8080/admin. Every hop is resolved and checked.
import { lookup } from 'node:dns/promises';
import net from 'node:net';

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith('64:ff9b:');
}

// Throws unless the URL is http(s) on a standard port and every address it resolves to is public.
export async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs');
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('Only ports 80 and 443');
  if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('Blocked private or internal address');
  return u;
}

// Fetch a public page: manual redirects (each hop re-checked), byte cap while streaming, timeout.
export async function safeFetch(raw, { maxBytes = 1_500_000, timeoutMs = 12000, headers = {} } = {}) {
  let url = raw;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 5; hop++) {
    const u = await assertPublicUrl(url);
    const r = await fetch(u, { redirect: 'manual', headers, signal });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      url = new URL(r.headers.get('location'), u).href;
      continue;
    }
    if (Number(r.headers.get('content-length') || 0) > maxBytes * 4) throw new Error('Page too large');
    const reader = r.body?.getReader();
    const chunks = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(value);
      if (size >= maxBytes) { reader.cancel().catch(() => {}); break; }
    }
    return { ok: r.ok, status: r.status, url: u.href, text: Buffer.concat(chunks).toString('utf8') };
  }
  throw new Error('Too many redirects');
}
