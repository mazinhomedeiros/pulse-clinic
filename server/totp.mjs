import crypto from "node:crypto";
import QRCode from "qrcode";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function encodeBase32(buf) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input) {
  const clean = String(input || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Gera segredo TOTP de 160 bits (32 chars Base32), compatível com Google Authenticator, Authy e 1Password. */
export function generateTotpSecret(bytes = 20) {
  return encodeBase32(crypto.randomBytes(bytes));
}

export function hotp(secretBase32, counter, digits = 6) {
  const key = decodeBase32(secretBase32);
  const counterBuf = Buffer.alloc(8);
  const big = BigInt(counter);
  counterBuf.writeBigUInt64BE(big, 0);
  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(codeInt % 10 ** digits).padStart(digits, "0");
}

export function totp(secretBase32, { timeMs = Date.now(), stepSec = 30, digits = 6 } = {}) {
  const step = Math.floor(timeMs / 1000 / stepSec);
  return { code: hotp(secretBase32, step, digits), step };
}

/**
 * Valida código TOTP de 6 dígitos com janela ±1 passo (30s) e bloqueio contra replay (lastStep).
 */
export function verifyTotp(secretBase32, inputCode, { timeMs = Date.now(), stepSec = 30, window = 1, lastStep = 0 } = {}) {
  const clean = String(inputCode || "").replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return { valid: false, step: 0 };
  const currentStep = Math.floor(timeMs / 1000 / stepSec);
  const given = Buffer.from(clean, "utf8");

  for (let delta = -window; delta <= window; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep <= Number(lastStep || 0)) continue;
    const expected = Buffer.from(hotp(secretBase32, candidateStep, 6), "utf8");
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) {
      return { valid: true, step: candidateStep };
    }
  }
  return { valid: false, step: 0 };
}

export function buildOtpAuthUri({ issuer = "Pulso", accountName, secret }) {
  const safeIssuer = String(issuer || "Pulso").replace(/:/g, " ").trim() || "Pulso";
  const safeAccount = String(accountName || "admin").trim();
  const label = `${encodeURIComponent(safeIssuer)}:${encodeURIComponent(safeAccount)}`;
  const params = new URLSearchParams({
    secret,
    issuer: safeIssuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function generateTotpQr(otpauthUri) {
  return QRCode.toDataURL(otpauthUri, {
    width: 220,
    margin: 1,
    errorCorrectionLevel: "M",
  });
}

export function normalizeRecoveryCode(code) {
  return String(code || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function generateRecoveryCodes(count = 8) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sem 0/O/1/I para evitar erro de leitura
  const codes = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = "";
    for (let j = 0; j < 8; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}
