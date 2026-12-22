import dns from 'dns/promises';
import net from 'net';
import { AgentTool } from '../types.js';

const MAX_REDIRECTS = 3;
const MAX_RESPONSE_BYTES = 25 * 1024;

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIP(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase();
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    return isPrivateOrReservedIPv4(clean);
  }
  if (ipVersion === 6) {
    if (clean === '::1' || clean === '::') return true;
    // IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIPv4(mapped);
      }
    }
    // Unique local (fc00::/7) and link-local (fe80::/10)
    if (/^(fc|fd|fe[89ab])[0-9a-f]{2}:/.test(clean) || clean.startsWith('fe80:')) {
      return true;
    }
    return false;
  }
  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
]);

export async function validateFetchUrl(
  rawUrl: string,
  options: { skipDnsLookup?: boolean } = {}
): Promise<{ allowed: boolean; url?: URL; reason?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `Invalid URL: "${rawUrl}"` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `Blocked URL protocol "${parsed.protocol}". Only http: and https: are permitted.`,
    };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    return { allowed: false, reason: 'URL is missing a hostname.' };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return {
      allowed: false,
      reason: `SSRF Protection: Access to local/internal host "${hostname}" is blocked.`,
    };
  }

  // If hostname is a literal IP, validate directly
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIP(hostname)) {
      return {
        allowed: false,
        reason: `SSRF Protection: Access to private or reserved IP "${hostname}" is blocked.`,
      };
    }
    return { allowed: true, url: parsed };
  }

  // Resolve DNS to guard against DNS rebinding / private A/AAAA records
  if (!options.skipDnsLookup) {
    try {
      const addresses = await dns.lookup(hostname, { all: true });
      for (const entry of addresses) {
        if (isPrivateOrReservedIP(entry.address)) {
          return {
            allowed: false,
            reason: `SSRF Protection: Host "${hostname}" resolves to private/reserved IP "${entry.address}".`,
          };
        }
      }
    } catch {
      // Let fetch report network/DNS resolution failure naturally
    }
  }

  return { allowed: true, url: parsed };
}

export const webFetchTool: AgentTool = {
  name: 'fetch_url',
  description: 'Fetch text content from a public web URL (HTTP/HTTPS). Blocks private/internal network targets.',
  source: 'builtin',
  securityLevel: 'safe',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The public HTTP/HTTPS URL to fetch',
      },
    },
    required: ['url'],
  },
  execute: async (args, context) => {
    try {
      let currentUrl = args.url;
      let response: Response | undefined;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const validation = await validateFetchUrl(currentUrl);
        if (!validation.allowed || !validation.url) {
          return {
            success: false,
            output: `Security Alert: ${validation.reason}`,
            error: 'SSRF_BLOCKED',
          };
        }

        const timeoutSignal = AbortSignal.timeout(15000);
        const signal = context.signal
          ? AbortSignal.any([context.signal, timeoutSignal])
          : timeoutSignal;

        response = await fetch(validation.url.toString(), {
          headers: {
            'User-Agent': 'Qingmei-Agent-CLI/1.0',
          },
          redirect: 'manual',
          signal,
        });

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) break;
          if (hop === MAX_REDIRECTS) {
            return {
              success: false,
              output: `Error: Too many redirects (max ${MAX_REDIRECTS}).`,
              error: 'TOO_MANY_REDIRECTS',
            };
          }
          currentUrl = new URL(location, validation.url).toString();
          continue;
        }
        break;
      }

      if (!response) {
        return {
          success: false,
          output: 'Failed to fetch URL: No response received.',
          error: 'NO_RESPONSE',
        };
      }

      if (!response.ok) {
        return {
          success: false,
          output: `HTTP Error: ${response.status} ${response.statusText}`,
          error: `HTTP_${response.status}`,
        };
      }

      const text = await response.text();
      const buf = Buffer.from(text, 'utf-8');
      let output = text;
      if (buf.length > MAX_RESPONSE_BYTES) {
        output =
          buf.subarray(0, MAX_RESPONSE_BYTES).toString('utf-8') +
          '\n\n[... Web content truncated ...]';
      }

      return {
        success: true,
        output: output.trim(),
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Failed to fetch URL: ${err.message}`,
        error: String(err),
      };
    }
  },
};
