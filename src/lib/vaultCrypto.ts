export interface EncryptedVaultPayload {
  version: 1;
  kdfSalt: string;
  iv: string;
  ciphertext: string;
}

const PBKDF2_ITERATIONS = 100000;

function getCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('Web Crypto API is unavailable in this environment');
  }
  return c;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Generate cryptographically random hex string. */
export function generateRandomHex(byteLength = 16): string {
  const arr = new Uint8Array(byteLength);
  getCrypto().getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Compute salted SHA-256 hash for master password verification. */
export async function hashMasterPassword(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const data = enc.encode(salt + password);
  const hashBuffer = await getCrypto().subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Derive an AES-GCM-256 CryptoKey from the user's master password via PBKDF2-SHA256. */
export async function deriveVaultKey(password: string, kdfSaltHex: string): Promise<CryptoKey> {
  const subtle = getCrypto().subtle;
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const saltBytes = hexToBytes(kdfSaltHex);
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes as unknown as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Encrypt records array with AES-GCM-256. */
export async function encryptVaultRecords<T>(
  records: T[],
  key: CryptoKey,
  kdfSalt: string
): Promise<EncryptedVaultPayload> {
  const c = getCrypto();
  const iv = new Uint8Array(12);
  c.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(records));
  const cipherBuffer = await c.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );
  return {
    version: 1,
    kdfSalt,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

/** Decrypt records array using the master password and payload salt. */
export async function decryptVaultRecords<T>(
  payload: EncryptedVaultPayload,
  password: string
): Promise<{ records: T[]; key: CryptoKey }> {
  if (!payload || payload.version !== 1 || !payload.kdfSalt || !payload.iv || !payload.ciphertext) {
    throw new Error('Invalid encrypted vault format');
  }
  const key = await deriveVaultKey(password, payload.kdfSalt);
  const iv = base64ToBytes(payload.iv);
  const cipherBytes = base64ToBytes(payload.ciphertext);
  const plainBuffer = await getCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    cipherBytes as unknown as BufferSource
  );
  const parsed = JSON.parse(new TextDecoder().decode(plainBuffer));
  if (!Array.isArray(parsed)) {
    throw new Error('Decrypted vault payload is not an array');
  }
  return { records: parsed as T[], key };
}

/** Generate a cryptographically secure random password without modulo bias. */
export function generateSecurePassword(length: number, charset: string): string {
  if (!charset || length <= 0) return '';
  const c = getCrypto();
  const maxValid = Math.floor(0x100000000 / charset.length) * charset.length;
  const buf = new Uint32Array(1);
  let result = '';
  while (result.length < length) {
    c.getRandomValues(buf);
    if (buf[0] < maxValid) {
      result += charset.charAt(buf[0] % charset.length);
    }
  }
  return result;
}
