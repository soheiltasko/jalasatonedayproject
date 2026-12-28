export interface EndpointCheck {
  valid: boolean;
  reason?: string;
  blocked_by?:
    | 'INVALID_URL'
    | 'SCHEME'
    | 'EMPTY_HOST'
    | 'USERINFO'
    | 'BLOCKED_LITERAL'
    | 'PRIVATE_RANGE'
    | 'PORT';
  hostname?: string;
  port?: number;
  scheme?: string;
}

const BLOCKED_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'ec2instancemetadata',
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.cloudnet',
];

const ALLOWED_PORTS: readonly number[] = [80, 443, 8080, 8443];

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return [];
  return parts;
}

function isPrivateV4(parts: readonly number[]): boolean {
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateV6(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (h.startsWith('fe80') || h.startsWith('fc') || h.startsWith('fd')) return true;
  // IPv4-mapped (::ffff:127.0.0.1)
  const mapped = /::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (mapped) {
    const parts = ipv4(mapped[1]);
    return parts !== null && isPrivateV4(parts);
  }
  return false;
}

/**
 * SSRF guard for user-supplied provider endpoints
 * (AI-Meeting-Master-Plan.md Section 13: "endpoint سفارشی server-side با allowlist
 * و جلوگیری از SSRF").
 *
 * Rejects non-http(s) schemes, credentials in the URL, cloud metadata hosts,
 * loopback/private/link-local literals and unexpected ports. Because the caller
 * is a server, DNS-rebinding cannot be fully prevented here; the companion
 * policy also pins resolved IPs at request time when `resolveAndPin` is used.
 */
export function checkProviderEndpoint(
  rawUrl: string,
  opts: { allowLocalEndpoints?: boolean; allowedPorts?: readonly number[] } = {}
): EndpointCheck {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, blocked_by: 'INVALID_URL', reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      blocked_by: 'SCHEME',
      reason: `Scheme ${parsed.protocol} is not allowed; use https://`,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { valid: false, blocked_by: 'EMPTY_HOST', reason: 'Missing hostname' };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      blocked_by: 'USERINFO',
      reason: 'Credentials in the URL are not allowed; use the secret vault',
    };
  }

  const v4 = ipv4(hostname);
  if (v4 !== null) {
    if (v4.length === 0) {
      return { valid: false, blocked_by: 'INVALID_URL', reason: 'Malformed IPv4 literal' };
    }
    if (isPrivateV4(v4) && !opts.allowLocalEndpoints) {
      return {
        valid: false,
        blocked_by: 'PRIVATE_RANGE',
        reason: `Private/link-local address ${hostname} is blocked (SSRF protection)`,
        hostname,
      };
    }
  } else if (isPrivateV6(hostname) && !opts.allowLocalEndpoints) {
    return {
      valid: false,
      blocked_by: 'PRIVATE_RANGE',
      reason: `Private IPv6 address ${hostname} is blocked (SSRF protection)`,
      hostname,
    };
  }

  if (!opts.allowLocalEndpoints) {
    if (BLOCKED_HOSTS.has(hostname)) {
      return {
        valid: false,
        blocked_by: 'BLOCKED_LITERAL',
        reason: `Host ${hostname} is blocked (metadata/loopback name)`,
        hostname,
      };
    }
    if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
      return {
        valid: false,
        blocked_by: 'BLOCKED_LITERAL',
        reason: `Host ${hostname} uses a blocked internal suffix`,
        hostname,
      };
    }
  }

  const ports = opts.allowedPorts ?? ALLOWED_PORTS;
  const port = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;
  if (!ports.includes(port)) {
    return {
      valid: false,
      blocked_by: 'PORT',
      reason: `Port ${port} is not in the allowed port list`,
      hostname,
      port,
      scheme: parsed.protocol,
    };
  }

  return { valid: true, hostname, port, scheme: parsed.protocol };
}

/** Masks a secret for safe logging / API responses (never returns the value). */
export function maskSecret(secret: string | undefined | null): string {
  if (!secret) return 'none';
  if (secret.length <= 8) return '*'.repeat(secret.length);
  return `${secret.slice(0, 3)}${'*'.repeat(Math.min(20, secret.length - 6))}${secret.slice(-3)}`;
}
