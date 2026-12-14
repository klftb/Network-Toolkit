import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, generateHtmlReport, parseTargetRanges } from '../src/lib/utils.ts';

test('generateHtmlReport escapes HTML in both title and body', () => {
  const html = generateHtmlReport('<script>alert(1)</script>', 'Target: <img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes(escapeHtml('<script>alert(1)</script>')));
});

test('parseTargetRanges parses CIDR, dash ranges, and deduplicates targets', () => {
  const cidrTargets = parseTargetRanges('192.168.10.0/30');
  assert.deepEqual(cidrTargets, ['192.168.10.1', '192.168.10.2']);

  const rangeTargets = parseTargetRanges('10.0.0.1-3, 10.0.0.2');
  assert.deepEqual(rangeTargets, ['10.0.0.1', '10.0.0.2', '10.0.0.3']);
});
