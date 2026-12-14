import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import iconv from 'iconv-lite';
import {
  buildSftpConnectConfig,
  buildSftpPoolKey,
  decodeCommandOutput,
  formatSshHandshakeDebugLine,
  isLoopbackAddress,
  isSafeTarget,
  isSafePathWithinRoot,
  resolveConnectTimeoutMs,
  sanitizeLocalFilename,
  sanitizeTransferId,
  validatePortScanInput,
} from '../server/utils.ts';

test('isSafeTarget accepts valid hosts and rejects option/shell injection', () => {
  assert.equal(isSafeTarget('8.8.8.8'), true);
  assert.equal(isSafeTarget('example.com'), true);
  assert.equal(isSafeTarget('2001:4860:4860::8888'), true);

  assert.equal(isSafeTarget(''), false);
  assert.equal(isSafeTarget('-t'), false);
  assert.equal(isSafeTarget('8.8.8.8 && calc'), false);
  assert.equal(isSafeTarget('8.8.8.8;id'), false);
  assert.equal(isSafeTarget('host\nwhoami'), false);
});

test('isSafePathWithinRoot blocks traversal while allowing valid relative or leading-slash paths', () => {
  const root = path.resolve('/tmp/tftp-test-root');
  assert.equal(isSafePathWithinRoot(root, 'firmware.bin'), path.join(root, 'firmware.bin'));
  assert.equal(isSafePathWithinRoot(root, '/sub/config.cfg'), path.join(root, 'sub', 'config.cfg'));

  assert.equal(isSafePathWithinRoot(root, '../secret.txt'), null);
  assert.equal(isSafePathWithinRoot(root, '/../../etc/passwd'), null);
  assert.equal(isSafePathWithinRoot(root, 'sub/../../outside'), null);
  assert.equal(isSafePathWithinRoot(root, 'bad\0file'), null);
  assert.equal(isSafePathWithinRoot(root, ''), null);
});

test('sanitizeTransferId strips path separators and unsafe characters', () => {
  assert.equal(sanitizeTransferId('abc-123_XYZ'), 'abc-123_XYZ');
  assert.equal(sanitizeTransferId('../../etc/passwd'), '______etc_passwd');
  assert.equal(sanitizeTransferId(''), 'transfer');
});

test('validatePortScanInput enforces bounds and target validity', () => {
  const ok = validatePortScanInput(['192.168.1.1'], [80, 443]);
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.ports, [80, 443]);

  const tooManyTargets = Array.from({ length: 257 }, (_, i) => `10.0.0.${i % 255}`);
  assert.equal(validatePortScanInput(tooManyTargets, [80]).valid, false);

  const tooManyProbes = validatePortScanInput(['10.0.0.1', '10.0.0.2'], Array.from({ length: 40000 }, (_, i) => i + 1));
  assert.equal(tooManyProbes.valid, false);

  assert.equal(validatePortScanInput(['-bad'], [80]).valid, false);
  assert.equal(validatePortScanInput(['127.0.0.1'], [0, 70000]).valid, false);
});

test('decodeCommandOutput decodes UTF-8 and falls back to cp936 GBK on Windows output', () => {
  assert.equal(decodeCommandOutput(Buffer.from('Reply from 8.8.8.8: bytes=32', 'utf-8')), 'Reply from 8.8.8.8: bytes=32');
  const gbkText = '来自 8.8.8.8 的回复: 字节=32 时间=12ms TTL=56';
  const gbkBuf = iconv.encode(gbkText, 'cp936');
  assert.equal(decodeCommandOutput(gbkBuf), gbkText);
});

test('buildSftpConnectConfig extends timeout and orders multi-factor / keyboard-interactive auth', () => {
  const pwdOnly = buildSftpConnectConfig({ host: 'ftpcn.alchip.com', port: '', user: 'alice', password: 'secret' });
  assert.equal(pwdOnly.port, 22);
  assert.equal(pwdOnly.readyTimeout, 25000);
  assert.equal(pwdOnly.tryKeyboard, true);

  const chosen: unknown[] = [];
  const pwdAuth = pwdOnly.authHandler as unknown as (a: string[] | null, p: boolean, cb: (m: unknown) => void) => void;
  pwdAuth(null, false, (m) => chosen.push(m));
  pwdAuth(['keyboard-interactive'], false, (m) => chosen.push(m));
  assert.deepEqual(chosen, ['password', 'keyboard-interactive']);

  const twoFactor = buildSftpConnectConfig({
    host: 'ftpcn.alchip.com',
    port: '22',
    user: 'alice',
    password: 'secret',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
  });
  const mfaFlow: unknown[] = [];
  const mfaAuth = twoFactor.authHandler as unknown as (a: string[] | null, p: boolean, cb: (m: unknown) => void) => void;
  mfaAuth(null, false, (m) => mfaFlow.push(m));
  mfaAuth(['password'], true, (m) => mfaFlow.push(m));
  mfaAuth(['password'], false, (m) => mfaFlow.push(m));
  assert.deepEqual(mfaFlow, ['publickey', 'password', false]);
});

test('buildSftpPoolKey produces deterministic opaque hash and distinguishes auth differences', () => {
  const k1 = buildSftpPoolKey({ host: 'Ftpcn.Alchip.com', port: '', user: 'alice', password: 'p1' });
  const k2 = buildSftpPoolKey({ host: 'ftpcn.alchip.com', port: 22, user: 'alice', password: 'p1' });
  const k3 = buildSftpPoolKey({ host: 'ftpcn.alchip.com', port: 22, user: 'alice', password: 'p2' });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.match(k1, /^[0-9a-f]{64}$/);
  assert.equal(k1.includes('p1'), false);
});

test('isLoopbackAddress accepts localhost variants and rejects remote hosts', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.50'), false);
  assert.equal(isLoopbackAddress(undefined), false);
});

test('sanitizeLocalFilename strips paths and dangerous Windows characters', () => {
  assert.equal(sanitizeLocalFilename('/home/user/report.tar.gz'), 'report.tar.gz');
  assert.equal(sanitizeLocalFilename('..\\..\\evil:file?.bin'), 'evil_file_.bin');
  assert.equal(sanitizeLocalFilename('..'), 'download.bin');
});

test('formatSshHandshakeDebugLine extracts server ident and handshake stages safely', () => {
  assert.equal(
    formatSshHandshakeDebugLine("Remote ident: 'SSH-2.0-CerberusFTPServer_9.0'"),
    '服务端版本标识 (Banner): SSH-2.0-CerberusFTPServer_9.0'
  );
  assert.equal(formatSshHandshakeDebugLine('Socket connected'), 'TCP 连接已建立');
  assert.equal(
    formatSshHandshakeDebugLine('Outbound: Sending USERAUTH_REQUEST (password)'),
    '已发送认证请求: (password)（等待服务端应答）'
  );
  assert.equal(formatSshHandshakeDebugLine('Custom crypto binding not available'), null);
});

test('resolveConnectTimeoutMs clamps timeout seconds to [5s, 300s] and forwards via buildSftpConnectConfig', () => {
  assert.equal(resolveConnectTimeoutMs(undefined), 25000);
  assert.equal(resolveConnectTimeoutMs(''), 25000);
  assert.equal(resolveConnectTimeoutMs(1), 5000);
  assert.equal(resolveConnectTimeoutMs('60'), 60000);
  assert.equal(resolveConnectTimeoutMs(999), 300000);
  assert.equal(resolveConnectTimeoutMs('invalid', 45000), 45000);

  const custom = buildSftpConnectConfig({ host: 'ftptw.alchip.com', timeoutSec: 90 });
  assert.equal(custom.readyTimeout, 90000);
});
