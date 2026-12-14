import test from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import {
  buildSystemInstruction,
  getEffectiveGeminiKey,
  getGeminiThinkingConfig,
  ensureWavHeader,
  extractReadableErrorMessage,
  isTransientModelError,
  getGeminiFallbackModels,
  withModelFallback,
  formatFriendlyError,
} from '../src/lib/translator';

test('buildSystemInstruction builds directional and tone instructions', () => {
  const autoFormal = buildSystemInstruction('formal', 'auto');
  assert.match(autoFormal, /English-Chinese bilingual translation assistant/);
  assert.match(autoFormal, /translate it directly into Chinese/);
  assert.match(autoFormal, /formal business tone/);
  assert.match(autoFormal, /ONLY output the translated text/);

  const zhEnCasual = buildSystemInstruction('casual', 'zh-en');
  assert.match(zhEnCasual, /from Chinese into English/);
  assert.match(zhEnCasual, /idiomatic everyday spoken tone/);

  const enZhNatural = buildSystemInstruction('natural', 'en-zh');
  assert.match(enZhNatural, /from English into Chinese/);
  assert.match(enZhNatural, /natural, polite, and conversational tone/);
});

test('getEffectiveGeminiKey prioritizes user key, falls back to env, and throws when missing', () => {
  const prevEnv = process.env.GEMINI_API_KEY;
  try {
    process.env.GEMINI_API_KEY = 'env-test-key';
    assert.equal(getEffectiveGeminiKey('  user-key-123  '), 'user-key-123');
    assert.equal(getEffectiveGeminiKey('   '), 'env-test-key');

    delete process.env.GEMINI_API_KEY;
    assert.throws(() => getEffectiveGeminiKey(''), /API_KEY_MISSING/);
  } finally {
    if (prevEnv === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prevEnv;
    }
  }
});

test('ensureWavHeader prepends 44-byte RIFF/WAVE header for raw PCM and preserves existing RIFF', () => {
  const pcm = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const wav = ensureWavHeader(pcm, 24000);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(String.fromCharCode(wav[36], wav[37], wav[38], wav[39]), 'data');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint32(4, true), 36 + pcm.length);
  assert.equal(view.getUint32(24, true), 24000);
  assert.equal(view.getUint32(40, true), pcm.length);
  assert.deepEqual(Array.from(wav.slice(44)), Array.from(pcm));

  const existingWav = new Uint8Array([82, 73, 70, 70, 99, 100]);
  const untouched = ensureWavHeader(existingWav);
  assert.equal(untouched, existingWav);
});

test('extractReadableErrorMessage unwraps nested Gemini JSON errors', () => {
  const nested503 = new Error(
    '{"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n","code":503,"status":""}}'
  );
  assert.equal(
    extractReadableErrorMessage(nested503),
    'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.'
  );
  assert.equal(isTransientModelError(nested503), true);
  assert.equal(isTransientModelError(new Error('401 API_KEY_INVALID')), false);
});

test('getGeminiThinkingConfig selects low-latency thinkingLevel per model family', () => {
  assert.deepEqual(getGeminiThinkingConfig('gemini-3.5-flash-lite'), {
    thinkingLevel: ThinkingLevel.MINIMAL,
  });
  assert.deepEqual(getGeminiThinkingConfig('gemini-3.8-flash'), {
    thinkingLevel: ThinkingLevel.LOW,
  });
  assert.deepEqual(getGeminiThinkingConfig('gemini-4-hydrogen'), {
    thinkingLevel: ThinkingLevel.LOW,
  });
  assert.equal(getGeminiThinkingConfig('gemini-2.5-flash'), undefined);
  assert.equal(getGeminiThinkingConfig('gemini-3.8-flash-lite-tts'), undefined);
  assert.equal(getGeminiThinkingConfig('gemini-3-pro-image'), undefined);
});

test('getGeminiFallbackModels deduplicates primary and builds fallback chain', () => {
  const defaultChain = getGeminiFallbackModels('gemini-3.5-flash-lite');
  assert.deepEqual(defaultChain, ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen']);

  const hydrogenChain = getGeminiFallbackModels('gemini-4-hydrogen');
  assert.deepEqual(hydrogenChain, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);

  const customChain = getGeminiFallbackModels('custom-model');
  assert.equal(customChain[0], 'custom-model');
  assert.equal(customChain.length, 4);
});

test('withModelFallback retries fallback models on 503 and stops on non-transient errors', async () => {
  const tried: string[] = [];
  const res = await withModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    async (model) => {
      tried.push(model);
      if (model === 'gemini-4-hydrogen') {
        throw new Error('{"error":{"code":503,"status":"UNAVAILABLE","message":"high demand"}}');
      }
      return `ok:${model}`;
    },
    { retryDelayMs: 0 }
  );
  assert.equal(res, 'ok:gemini-3.8-flash');
  assert.deepEqual(tried, ['gemini-4-hydrogen', 'gemini-3.8-flash']);

  const nonTransientTried: string[] = [];
  await assert.rejects(
    () =>
      withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        async (model) => {
          nonTransientTried.push(model);
          throw new Error('401 API_KEY_INVALID');
        },
        { retryDelayMs: 0 }
      ),
    /API_KEY_INVALID/
  );
  assert.deepEqual(nonTransientTried, ['gemini-4-hydrogen']);

  const noRetryTried: string[] = [];
  await assert.rejects(
    () =>
      withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        async (model) => {
          noRetryTried.push(model);
          throw new Error('503 UNAVAILABLE');
        },
        { canRetry: () => false, retryDelayMs: 0 }
      ),
    /503/
  );
  assert.deepEqual(noRetryTried, ['gemini-4-hydrogen']);
});

test('withModelFallback aborts stalled request on timeout and switches to fallback model', async () => {
  const tried: string[] = [];
  const res = await withModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.8-flash'],
    (model, { signal }) =>
      new Promise<string>((resolve, reject) => {
        tried.push(model);
        if (model === 'gemini-4-hydrogen') {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          return;
        }
        resolve(`recovered:${model}`);
      }),
    { timeoutMs: 25, retryDelayMs: 0 }
  );
  assert.equal(res, 'recovered:gemini-3.8-flash');
  assert.deepEqual(tried, ['gemini-4-hydrogen', 'gemini-3.8-flash']);
});

test('withModelFallback stops immediately on user abort without fallback', async () => {
  const controller = new AbortController();
  const tried: string[] = [];
  await assert.rejects(
    () =>
      withModelFallback(
        ['gemini-4-hydrogen', 'gemini-3.8-flash'],
        (model, { signal }) =>
          new Promise<string>((_resolve, reject) => {
            tried.push(model);
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            setTimeout(() => controller.abort(), 10);
          }),
        { signal: controller.signal, timeoutMs: 5000, retryDelayMs: 0 }
      ),
    /USER_ABORTED/
  );
  assert.deepEqual(tried, ['gemini-4-hydrogen']);
});

test('formatFriendlyError maps known error codes including timeout, user abort, nested 503 and fallback JSON', () => {
  assert.equal(
    formatFriendlyError(new Error('USER_ABORTED')),
    '已停止本次翻译请求。',
  );
  assert.match(formatFriendlyError(new Error('REQUEST_TIMEOUT')), /12 秒无响应/);
  assert.equal(
    formatFriendlyError(new Error('API_KEY_MISSING')),
    '请先在右上角设置中配置对应的 API Key。',
  );
  assert.match(formatFriendlyError(new Error('AUDIO_EMPTY_RESPONSE')), /未能识别这段语音/);
  assert.match(formatFriendlyError(new Error('AUDIO_PARSE_FAILED')), /未能识别这段语音/);
  assert.match(formatFriendlyError(new Error('TTS_EMPTY_RESPONSE')), /语音合成返回为空/);
  assert.match(
    formatFriendlyError(
      new Error('{"error":{"message":"{\\"error\\":{\\"code\\":503,\\"status\\":\\"UNAVAILABLE\\"}}","code":503}}')
    ),
    /503 暂时不可用/
  );
  assert.match(formatFriendlyError(new Error('429 RESOURCE_EXHAUSTED')), /429 限流/);
  assert.match(formatFriendlyError(new Error('401 Incorrect API key provided')), /API Key 无效/);
  assert.match(formatFriendlyError(new Error('404 NOT_FOUND')), /404/);
  assert.match(formatFriendlyError(new Error('Failed to fetch')), /网络连接失败/);
  assert.equal(
    formatFriendlyError(new Error('{"error":{"message":"Custom bad request"}}')),
    '翻译请求失败：Custom bad request'
  );
});
