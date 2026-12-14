import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAuthPayload,
  buildFtpProfileId,
  clampTimeoutSec,
  getEffectivePort,
  getSiteDisplayName,
  upsertFtpProfile,
} from '../src/lib/ftpProfiles';
import type { SavedFtpProfile } from '../src/types';

function makeProfile(overrides: Partial<SavedFtpProfile> = {}): SavedFtpProfile {
  return {
    id: 'sftp://deploy@ftpus.alchip.com:22',
    label: 'US 节点 (ftpus.alchip.com:22)',
    siteName: 'US 节点',
    protocol: 'SFTP',
    host: 'ftpus.alchip.com',
    port: '22',
    username: 'deploy',
    password: 'secret',
    timeoutSec: 45,
    updatedAt: 1000,
    ...overrides,
  };
}

test('clampTimeoutSec clamps values within [5, 300] and handles invalid inputs', () => {
  assert.equal(clampTimeoutSec(45), 45);
  assert.equal(clampTimeoutSec(1), 5);
  assert.equal(clampTimeoutSec('3'), 5);
  assert.equal(clampTimeoutSec(999), 300);
  assert.equal(clampTimeoutSec('60.4'), 60);
  assert.equal(clampTimeoutSec(60.6), 61);
  assert.equal(clampTimeoutSec(''), 45);
  assert.equal(clampTimeoutSec(undefined, 30), 30);
  assert.equal(clampTimeoutSec(Number.NaN, 20), 20);
});

test('getEffectivePort respects explicit port and protocol defaults', () => {
  assert.equal(getEffectivePort(' 2222 ', 'SFTP'), '2222');
  assert.equal(getEffectivePort('', 'SFTP'), '22');
  assert.equal(getEffectivePort('   ', 'FTP'), '21');
});

test('buildFtpProfileId builds normalized canonical site ids', () => {
  assert.equal(
    buildFtpProfileId({ protocol: 'SFTP', host: '  FTPTW.Alchip.Com ', port: '', username: 'ben' }),
    'sftp://ben@ftptw.alchip.com:22'
  );
  assert.equal(
    buildFtpProfileId({ protocol: 'FTP', host: 'files.example.com', port: '2121', username: '  ' }),
    'ftp://anonymous@files.example.com:2121'
  );
});

test('getSiteDisplayName prefers siteName and falls back to host', () => {
  assert.equal(getSiteDisplayName({ siteName: ' TW 研发站 ', host: 'ftptw.alchip.com' }), 'TW 研发站');
  assert.equal(getSiteDisplayName({ siteName: '   ', host: ' ftpus.alchip.com ' }), 'ftpus.alchip.com');
  assert.equal(getSiteDisplayName({ host: 'ftpcn.alchip.com' }), 'ftpcn.alchip.com');
});

test('buildAuthPayload includes privateKey only for SFTP with non-empty key', () => {
  const sftpPayload = buildAuthPayload({
    siteName: 'US',
    protocol: 'SFTP',
    host: ' ftpus.alchip.com ',
    port: '',
    username: 'ben',
    password: 'pw',
    privateKey: '  -----BEGIN KEY-----\nabc  ',
    passphrase: '',
    timeoutSec: 500,
  });
  assert.deepEqual(sftpPayload, {
    protocol: 'SFTP',
    host: 'ftpus.alchip.com',
    port: '22',
    user: 'ben',
    password: 'pw',
    timeoutSec: 300,
    privateKey: '-----BEGIN KEY-----\nabc',
    passphrase: '',
  });

  const ftpPayload = buildAuthPayload({
    protocol: 'FTP',
    host: 'ftp.example.com',
    port: '',
    username: 'user1',
    password: 'pw',
    privateKey: '-----BEGIN KEY-----',
    passphrase: 'pass',
    timeoutSec: 2,
  });
  assert.deepEqual(ftpPayload, {
    protocol: 'FTP',
    host: 'ftp.example.com',
    port: '21',
    user: 'user1',
    password: 'pw',
    timeoutSec: 5,
  });

  const whitespaceKeyPayload = buildAuthPayload({
    protocol: 'SFTP',
    host: 'sftp.example.com',
    port: '2200',
    username: 'user2',
    password: 'pw',
    privateKey: '   \n  ',
    timeoutSec: 45,
  });
  assert.equal('privateKey' in whitespaceKeyPayload, false);
  assert.equal('passphrase' in whitespaceKeyPayload, false);
});

test('upsertFtpProfile deduplicates by id, moves updated item to front, and caps length', () => {
  const tw = makeProfile({ id: 'sftp://a@ftptw.alchip.com:22', siteName: 'TW 节点', host: 'ftptw.alchip.com', updatedAt: 100 });
  const us = makeProfile({ id: 'sftp://a@ftpus.alchip.com:22', siteName: 'US 节点', host: 'ftpus.alchip.com', updatedAt: 200 });
  const cn = makeProfile({ id: 'sftp://a@ftpcn.alchip.com:22', siteName: 'CN 节点', host: 'ftpcn.alchip.com', updatedAt: 300 });

  const updatedTw = makeProfile({
    id: 'sftp://a@ftptw.alchip.com:22',
    siteName: 'TW 台湾主站',
    host: 'ftptw.alchip.com',
    timeoutSec: 60,
    updatedAt: 400,
  });

  const merged = upsertFtpProfile([cn, us, tw], updatedTw, 2);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, updatedTw.id);
  assert.equal(merged[0].siteName, 'TW 台湾主站');
  assert.equal(merged[0].timeoutSec, 60);
  assert.equal(merged[1].id, cn.id);
});
