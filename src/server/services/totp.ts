import 'server-only';

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238), the kind Google Authenticator,
 * Microsoft Authenticator and 1Password all read. Thirty-second steps, six
 * digits, SHA-1 — the defaults every one of those apps assumes when a QR code
 * says nothing else.
 *
 * Everything happens on this server and the phone. No SMS, no outside service.
 */

const STEP = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string) {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function codeAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const bin = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(bin % 1_000_000).padStart(6, '0');
}

/**
 * The step the code belongs to, or null. One step either side is accepted, so
 * a phone whose clock is half a minute out still works; a step at or before
 * the last one used is refused, so a code seen over a shoulder is spent.
 */
export function verifyTotp(secret: string, code: string, lastStep: number | null, now = Date.now()) {
  const digits = code.replace(/\D/g, '');
  if (digits.length !== 6) return null;
  const current = Math.floor(now / 1000 / STEP);
  for (const step of [current, current - 1, current + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    const expected = codeAt(secret, step);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(digits))) return step;
  }
  return null;
}

export function otpauthUrl(secret: string, account: string, issuer = 'TicketZone Ops') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

/* ---------- The secret at rest ---------- */

function key() {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error('AUTH_SECRET is missing');
  return createHash('sha256').update(`${value}:totp`).digest();
}

/** AES-256-GCM, so a copy of the database (a backup, say) does not carry usable secrets. */
export function sealSecret(secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${body.toString('base64')}`;
}

export function openSecret(sealed: string) {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1') throw new Error('unknown secret format');
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

/* ---------- Recovery codes ---------- */

const hashCode = (code: string) => createHash('sha256').update(code.replace(/[\s-]/g, '').toUpperCase()).digest('hex');

/** Eight one-use codes, shown once; only their hashes are kept. */
export function newRecoveryCodes() {
  const codes = Array.from({ length: 8 }, () => {
    const raw = base32Encode(randomBytes(5)).slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  return { codes, stored: JSON.stringify(codes.map(hashCode)) };
}

/** The remaining list after spending this code, or null when it is not one of them. */
export function spendRecoveryCode(stored: string | null, code: string): string | null {
  if (!stored) return null;
  let list: string[];
  try {
    list = JSON.parse(stored) as string[];
  } catch {
    return null;
  }
  const h = hashCode(code);
  if (!list.includes(h)) return null;
  return JSON.stringify(list.filter((x) => x !== h));
}

export function recoveryLeft(stored: string | null) {
  try {
    return stored ? (JSON.parse(stored) as string[]).length : 0;
  } catch {
    return 0;
  }
}
