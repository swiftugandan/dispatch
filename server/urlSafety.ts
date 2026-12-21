import dns from 'dns/promises';
import http from 'http';
import https from 'https';
import net from 'net';
import zlib from 'zlib';

export const DEFAULT_MAX_FETCH_BYTES = 512 * 1024; // 512 KB cap for public URL fetches

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  '0.0.0.0',
  '::1',
  '::',
  'metadata.google.internal',
  'metadata',
]);

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // "this", private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16.0.0/12
  if (a === 192 && b === 0) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // private 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv4MappedIpv6(ip: string): string | null {
  const lower = ip.toLowerCase();
  // Dotted form: ::ffff:127.0.0.1, 0:0:0:0:0:ffff:127.0.0.1, ::ffff:0:127.0.0.1, ::127.0.0.1
  const dottedMatch = lower.match(/^(?:0*:)+(?:ffff:(?:0+:)?)?(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedMatch) return dottedMatch[1];
  // Hex form: ::ffff:7f00:1, 0:0:0:0:0:ffff:7f00:0001, ::ffff:0:7f00:1
  const hexMatch = lower.match(/^(?:0*:)+ffff:(?:0+:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return null;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = clean.indexOf('%');
  const ip = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;
  const family = net.isIP(ip);
  if (family === 4) {
    return isBlockedIpv4(ip);
  }
  if (family === 6) {
    if (ip === '::' || ip === '::1') return true;
    const mapped = expandIpv4MappedIpv6(ip);
    if (mapped) return isBlockedIpv4(mapped);
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // unique local fc00::/7
    if (/^fe[89ab]/i.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith('ff')) return true; // multicast ff00::/8
    if (ip.startsWith('64:ff9b:')) return true; // NAT64 well-known prefix
    if (/^0*100::/i.test(ip) || /^0*100:0*:0*:0*:/i.test(ip)) return true; // discard-only 100::/64
    if (/^2001:0*db8:/i.test(ip)) return true; // documentation 2001:db8::/32
    return false;
  }
  return true;
}

function isNonCanonicalIpv4Host(hostname: string): boolean {
  // Catch decimal (2130706433), hex (0x7f000001), octal (0177.0.0.1), or short IPv4 (127.1).
  if (/^\d+$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  if (/^(?:0[0-7]*|\d+)(?:\.(?:0[0-7]*|\d+|0x[0-9a-f]+)){1,3}$/i.test(hostname)) {
    return (
      !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) ||
      hostname.split('.').some((octet) => octet.length > 1 && octet.startsWith('0'))
    );
  }
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!lower) return true;
  if (
    BLOCKED_HOSTNAMES.has(lower) ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isBlockedIpAddress(lower);
  }
  if (isNonCanonicalIpv4Host(lower)) {
    return true;
  }
  return false;
}

export function assertSafePublicUrlSync(
  rawUrl: string,
  options: { allowLocalUrls?: boolean } = {},
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL. Provide a full https:// or http:// URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (!options.allowLocalUrls && isBlockedHostname(parsed.hostname)) {
    throw new Error('Private or local network URLs are blocked.');
  }
  return parsed;
}

export interface ResolvedPublicTarget {
  url: URL;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
}

export async function resolveSafePublicTarget(
  rawUrl: string,
  options: { allowLocalUrls?: boolean } = {},
): Promise<ResolvedPublicTarget> {
  const parsed = assertSafePublicUrlSync(rawUrl, options);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = net.isIP(host);
  if (literalFamily === 4 || literalFamily === 6) {
    if (!options.allowLocalUrls && isBlockedIpAddress(host)) {
      throw new Error('Private or local network URLs are blocked.');
    }
    return { url: parsed, pinnedAddress: host, pinnedFamily: literalFamily };
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve host ${host}.`);
  }
  if (records.length === 0) {
    throw new Error(`Host ${host} returned no DNS records.`);
  }
  if (!options.allowLocalUrls) {
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        throw new Error('Host resolves to a private or local network address.');
      }
    }
  }
  const primary = records[0];
  return {
    url: parsed,
    pinnedAddress: primary.address,
    pinnedFamily: primary.family === 6 ? 6 : 4,
  };
}

export async function assertSafePublicUrl(
  rawUrl: string,
  options: { allowLocalUrls?: boolean } = {},
): Promise<URL> {
  const target = await resolveSafePublicTarget(rawUrl, options);
  return target.url;
}

function readStreamCapped(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(Buffer.concat(chunks));
      }
    };
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        const remaining = maxBytes - (total - buf.byteLength);
        if (remaining > 0) chunks.push(buf.subarray(0, remaining));
        const destroyable = stream as { destroy?: () => void };
        destroyable.destroy?.();
        finish();
        return;
      }
      chunks.push(buf);
    });
    stream.on('end', () => finish());
    stream.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
  });
}

function requestPinnedHop(
  target: ResolvedPublicTarget,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; headers: Headers; body: Buffer | null; location?: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const req = mod.request(
      target.url,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent': 'DispatchAgentBot/1.0 (+https://fx.sh)',
          Accept:
            'text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.5',
          'Accept-Encoding': 'identity',
        },
        lookup: (_hostname, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            cb(null, [{ address: target.pinnedAddress, family: target.pinnedFamily }]);
            return;
          }
          cb(null, target.pinnedAddress, target.pinnedFamily);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            v.forEach((item) => headers.append(k, item));
          } else {
            headers.set(k, v);
          }
        }
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;

        if ((status >= 300 && status < 400) || status === 101 || status === 204 || status === 205 || status === 304) {
          res.resume();
          resolve({ status, headers, body: null, location });
          return;
        }

        const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const isCompressed = encoding === 'gzip' || encoding === 'deflate' || encoding === 'br';
        let rawWireBytes = 0;
        if (isCompressed) {
          res.on('data', (chunk: Buffer) => {
            rawWireBytes += chunk.byteLength;
            if (rawWireBytes > maxBytes) {
              res.destroy();
            }
          });
        }
        const stream: NodeJS.ReadableStream =
          encoding === 'gzip'
            ? res.pipe(zlib.createGunzip())
            : encoding === 'deflate'
              ? res.pipe(zlib.createInflate())
              : encoding === 'br'
                ? res.pipe(zlib.createBrotliDecompress())
                : res;

        readStreamCapped(stream, maxBytes)
          .then((buf) => {
            if (!res.destroyed) res.destroy();
            headers.delete('content-encoding');
            headers.delete('content-length');
            resolve({ status, headers, body: buf });
          })
          .catch((err) => {
            res.destroy();
            reject(err);
          });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out while fetching URL.'));
    });
    req.on('error', (err) => {
      reject(err instanceof Error ? err : new Error(String(err)));
    });
    req.end();
  });
}

export async function readResponseTextCapped(
  resp: globalThis.Response,
  maxBytes = DEFAULT_MAX_FETCH_BYTES,
): Promise<string> {
  if (!resp.body) {
    return (await resp.text()).slice(0, maxBytes);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        const remaining = maxBytes - (total - value.byteLength);
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function safeFetchPublicUrl(
  rawUrl: string,
  timeoutMs = 9000,
  maxRedirects = 4,
  maxBytes = DEFAULT_MAX_FETCH_BYTES,
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = rawUrl;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = Math.max(500, deadline - Date.now());
    const target = await resolveSafePublicTarget(currentUrl);
    const hopResp = await requestPinnedHop(target, remainingMs, maxBytes);

    if (hopResp.status >= 300 && hopResp.status < 400) {
      if (!hopResp.location) {
        throw new Error(`Redirect (${hopResp.status}) missing Location header.`);
      }
      if (hop === maxRedirects) {
        throw new Error('Too many redirects while fetching URL.');
      }
      currentUrl = new URL(hopResp.location, target.url.href).href;
      continue;
    }

    const response = new Response(hopResp.body ? new Uint8Array(hopResp.body) : null, {
      status: hopResp.status || 200,
      headers: hopResp.headers,
    });
    return { response, finalUrl: target.url.href };
  }

  throw new Error('Too many redirects while fetching URL.');
}
