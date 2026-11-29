import dns from 'node:dns/promises';
import net from 'node:net';

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    out = (out << 8) | n;
  }
  return out >>> 0;
}

function inIpv4Cidr(ipInt: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isBlockedIp(rawIp: string): boolean {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  const kind = net.isIP(ip);
  if (!kind) return false;

  if (kind === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    return (
      inIpv4Cidr(n, '0.0.0.0', 8) ||
      inIpv4Cidr(n, '10.0.0.0', 8) ||
      inIpv4Cidr(n, '100.64.0.0', 10) ||
      inIpv4Cidr(n, '127.0.0.0', 8) ||
      inIpv4Cidr(n, '169.254.0.0', 16) ||
      inIpv4Cidr(n, '172.16.0.0', 12) ||
      inIpv4Cidr(n, '192.0.0.0', 24) ||
      inIpv4Cidr(n, '192.0.2.0', 24) ||
      inIpv4Cidr(n, '192.88.99.0', 24) ||
      inIpv4Cidr(n, '192.168.0.0', 16) ||
      inIpv4Cidr(n, '198.18.0.0', 15) ||
      inIpv4Cidr(n, '198.51.100.0', 24) ||
      inIpv4Cidr(n, '203.0.113.0', 24) ||
      inIpv4Cidr(n, '224.0.0.0', 4) ||
      inIpv4Cidr(n, '240.0.0.0', 4)
    );
  }

  // IPv6 checks
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIP(mapped) === 4) return isBlockedIp(mapped);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIp(v4);
    }
    return true;
  }
  // fc00::/7 (Unique Local Addresses)
  if (/^f[cd][0-9a-f]{2}:/.test(ip) || /^f[cd][0-9a-f]{0,2}$/.test(ip.split(':')[0] || '')) {
    const first = parseInt((ip.split(':')[0] || '0') || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true;
  }
  // fe80::/10 (Link-local) and ff00::/8 (Multicast)
  const firstGroup = ip.split(':')[0] || '';
  if (firstGroup) {
    const first = parseInt(firstGroup, 16);
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xff00) === 0xff00) return true;
    if (first === 0x0100) return true; // discard-only / NAT64 prefix
  }
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (BLOCKED_HOSTS.has(h)) return true;
  if (
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.localdomain') ||
    h.endsWith('.arpa')
  ) {
    return true;
  }
  if (net.isIP(h)) return isBlockedIp(h);
  return false;
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('URL http(s) valide requise');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Seules les URL http:// et https:// sont autorisées');
  }
  if (u.username || u.password) {
    throw new Error('Les identifiants intégrés dans l’URL ne sont pas autorisés');
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    throw new Error(`Hôte réseau privé ou réservé interdit : ${host}`);
  }
  if (!net.isIP(host)) {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length) throw new Error(`Impossible de résoudre l’hôte : ${host}`);
      for (const rec of records) {
        if (isBlockedIp(rec.address)) {
          throw new Error(`Adresse IP privée ou réservée interdite pour ${host}`);
        }
      }
    } catch (e: any) {
      if (String(e?.message || '').includes('interdite')) throw e;
      // Preserve explicit DNS failure without allowing bypass
      throw new Error(`Résolution DNS refusée ou impossible pour ${host}`);
    }
  }
  return u;
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit & { maxRedirects?: number; stripAuthOnCrossOrigin?: boolean } = {}
): Promise<Response> {
  const maxRedirects = init.maxRedirects ?? 5;
  const stripAuthOnCrossOrigin = init.stripAuthOnCrossOrigin !== false;
  let curUrl = (await assertPublicHttpUrl(rawUrl)).toString();
  const initialOrigin = new URL(curUrl).origin;

  const baseHeaders = new Headers(init.headers || {});
  let method = (init.method || 'GET').toUpperCase();
  let body = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const targetUrl = await assertPublicHttpUrl(curUrl);
    const hdrs = new Headers(baseHeaders);
    if (stripAuthOnCrossOrigin && targetUrl.origin !== initialOrigin) {
      hdrs.delete('authorization');
      hdrs.delete('cookie');
      hdrs.delete('x-api-key');
    }

    const res = await fetch(targetUrl.toString(), {
      ...init,
      method,
      headers: hdrs,
      body,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      if (hop === maxRedirects) throw new Error('Trop de redirections HTTP');
      const next = new URL(loc, targetUrl);
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        if (method !== 'GET' && method !== 'HEAD') {
          method = 'GET';
          body = undefined;
        }
      }
      curUrl = next.toString();
      continue;
    }
    return res;
  }
  throw new Error('Trop de redirections HTTP');
}
