import { createHmac } from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(value: string) {
  const clean = value.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let buffer = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** Accept a bare base32 secret or an otpauth:// URI from an authenticator setup screen. */
export function parseTotpSecret(input: string) {
  const value = input.trim();
  if (value.toLowerCase().startsWith('otpauth://')) {
    const url = URL.parse(value);
    if (!url || url.host.toLowerCase() !== 'totp') return null;
    const secret = url.searchParams.get('secret');
    const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
    const digits = Number(url.searchParams.get('digits') ?? 6);
    const period = Number(url.searchParams.get('period') ?? 30);
    if (!secret || algorithm !== 'SHA1' || digits !== 6 || period !== 30) return null;
    return base32(secret) ? secret.toUpperCase().replace(/[\s-]/g, '') : null;
  }
  return base32(value) && value.replace(/[\s-]/g, '').length >= 16
    ? value.toUpperCase().replace(/[\s-]/g, '')
    : null;
}

/** RFC 6238 code: SHA-1, 30-second steps, six digits. */
export function totpCode(secret: string, now = Date.now()) {
  const key = base32(secret);
  if (!key) throw new Error('Invalid authenticator secret.');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, '0');
}
