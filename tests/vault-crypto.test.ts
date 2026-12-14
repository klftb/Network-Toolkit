import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptVaultRecords,
  deriveVaultKey,
  encryptVaultRecords,
  generateRandomHex,
  generateSecurePassword,
  hashMasterPassword,
} from '../src/lib/vaultCrypto.ts';

test('hashMasterPassword produces deterministic salted SHA-256 hex digest', async () => {
  const salt = generateRandomHex(16);
  assert.equal(salt.length, 32);
  const h1 = await hashMasterPassword('MyMasterPass!1', salt);
  const h2 = await hashMasterPassword('MyMasterPass!1', salt);
  const h3 = await hashMasterPassword('WrongPass', salt);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.equal(h1.length, 64);
});

test('encryptVaultRecords and decryptVaultRecords round-trip and reject wrong passwords', async () => {
  const kdfSalt = generateRandomHex(16);
  const key = await deriveVaultKey('CorrectHorseBattery', kdfSalt);
  const records = [
    { id: '1', title: 'Core Switch', username: 'admin', password: 'S3cure!Password#9' },
  ];

  const encrypted = await encryptVaultRecords(records, key, kdfSalt);
  assert.ok(encrypted.ciphertext.length > 0);
  assert.ok(!encrypted.ciphertext.includes('S3cure!Password#9'));

  const decrypted = await decryptVaultRecords<typeof records[number]>(encrypted, 'CorrectHorseBattery');
  assert.deepEqual(decrypted.records, records);

  await assert.rejects(async () => {
    await decryptVaultRecords(encrypted, 'WrongPassword');
  });
});

test('generateSecurePassword returns exact length using only allowed charset', () => {
  const charset = 'ABC123!@';
  const pwd = generateSecurePassword(32, charset);
  assert.equal(pwd.length, 32);
  for (const ch of pwd) {
    assert.ok(charset.includes(ch));
  }
  assert.equal(generateSecurePassword(10, ''), '');
});
