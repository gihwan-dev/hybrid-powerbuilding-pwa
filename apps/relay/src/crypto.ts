import {
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
} from '@liftlog/sync-protocol';

const textEncoder = new TextEncoder();

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(input),
  );
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Constant-time string comparison using fixed-length SHA-256 digests so
 * neither string content nor length leaks via early exit timing.
 */
export async function timingSafeEqualString(
  a: string,
  b: string,
): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  if (hashA.length !== hashB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < hashA.length; i += 1) {
    diff |= hashA[i]! ^ hashB[i]!;
  }
  return diff === 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateOpaqueToken(byteLength: number = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Generates an unbiased 6-character pairing code from PAIRING_CODE_ALPHABET.
 * Alphabet length is 32, which evenly divides 256 (zero modulo bias).
 */
export function generatePairingCode(): string {
  const alphabetLen = PAIRING_CODE_ALPHABET.length;
  const mask = alphabetLen - 1;
  const randomBytes = new Uint8Array(PAIRING_CODE_LENGTH);
  crypto.getRandomValues(randomBytes);

  let code = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    code += PAIRING_CODE_ALPHABET[randomBytes[i]! & mask]!;
  }
  return code;
}
