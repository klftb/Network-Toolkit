import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export type Provider = 'gemini' | 'deepseek';
export type ToneMode = 'natural' | 'formal' | 'casual';
export type DirectionMode = 'auto' | 'zh-en' | 'en-zh';
export type GeminiModel = string;
export type DeepSeekModel = string;
export type GeminiTtsModel = 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-flash';
export const DEFAULT_GEMINI_TTS_MODEL: GeminiTtsModel = 'gemini-3.8-flash-lite-tts';
export const DEFAULT_REQUEST_TIMEOUT_MS = 12000;
export const DEFAULT_AUDIO_TIMEOUT_MS = 25000;

export const FREE_GEMINI_MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite（推荐 · 极速翻译 · 免费）' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash（均衡主力 · 图文语音 · 免费）' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen（深度语义 · 高峰易拥堵）' },
] as const;

export const DEEPSEEK_MODELS = [
  { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash（推荐 · 极速翻译）' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro（高性能旗舰）' },
] as const;

export const FREE_GEMINI_TTS_MODELS = [
  { id: 'gemini-3.8-flash-lite-tts', label: '3.8 Flash-Lite TTS（推荐 · 低延迟）' },
  { id: 'gemini-3.8-flash-tts', label: '3.8 Flash TTS（高保真 · 免费）' },
] as const;

export interface Message {
  id: string;
  role: 'user' | 'model';
  content: string;
  audioUrl?: string | null;
  imageUrl?: string | null;
  isAudioLoading?: boolean;
  canSynthesize?: boolean;
  isError?: boolean;
}

export interface PolitePhrase {
  phrase: string;
  tip: string;
}

export const POLITE_PHRASES: PolitePhrase[] = [
  {
    phrase: '"I was wondering if you could..."',
    tip: '比 "Can you..." 更委婉礼貌，适合向同事或陌生人请求协助。',
  },
  {
    phrase: '"Would you mind if I..."',
    tip: '用于礼貌征求对方同意，例如打开窗户或调整会议时间。',
  },
  {
    phrase: '"I\'d really appreciate it if..."',
    tip: '表达对他人帮忙的诚挚感谢，比单纯说 "Please" 更有温度。',
  },
  {
    phrase: '"Could you possibly let me know..."',
    tip: '温和催促或确认进度时使用，显得专业而不冒犯。',
  },
  {
    phrase: '"Thank you for your patience and understanding."',
    tip: '出现延迟或需要对方等待时常用的得体致谢表达。',
  },
  {
    phrase: '"Just wanted to follow up on..."',
    tip: '邮件或聊天中跟进事项的标准自然开场白。',
  },
  {
    phrase: '"Please let me know if that works for you."',
    tip: '提出时间或方案建议后，礼貌询问对方是否方便。',
  },
  {
    phrase: '"Sorry to bother you, but..."',
    tip: '打断别人工作或临时提问时的礼貌缓冲句。',
  },
];

export const WELCOME_MESSAGE: Message = {
  id: 'welcome',
  role: 'model',
  content:
    '你好！我是你的会话翻译助手。支持文字、语音和截图直接中英互译。\n\nHello! I am your conversational translation assistant. Send text, voice, or an image to translate.',
};

const TONE_DESCRIPTIONS: Record<ToneMode, string> = {
  natural: 'Use a natural, polite, and conversational tone, as if speaking normally.',
  formal: 'Use a professional, polite, and formal business tone suitable for emails or meetings.',
  casual: 'Use a relaxed, friendly, and idiomatic everyday spoken tone.',
};

const DIRECTION_DESCRIPTIONS: Record<DirectionMode, string> = {
  auto: 'When the user sends text in English, translate it directly into Chinese. When the user sends text in Chinese, translate it directly into English.',
  'zh-en': 'Translate the user input from Chinese into English.',
  'en-zh': 'Translate the user input from English into Chinese.',
};

/** 为支持思考深度的 Gemini 3/4 模型配置低延迟思考级别，避免翻译长时间卡在内部推理 */
export function getGeminiThinkingConfig(model: string): { thinkingLevel: ThinkingLevel } | undefined {
  const normalized = model.trim().toLowerCase();
  if (!normalized || normalized.includes('tts') || normalized.includes('image')) {
    return undefined;
  }
  if (normalized.includes('lite')) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (normalized.startsWith('gemini-3') || normalized.startsWith('gemini-4')) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return undefined;
}

/** 构建翻译系统提示词 */
export function buildSystemInstruction(tone: ToneMode, direction: DirectionMode): string {
  return [
    'You are a highly skilled English-Chinese bilingual translation assistant.',
    DIRECTION_DESCRIPTIONS[direction],
    TONE_DESCRIPTIONS[tone],
    'ONLY output the translated text. Do not include conversational filler, explanations, or quotes around the translation.',
  ].join('\n');
}

/** 获取有效的 Gemini API Key（优先用户配置，其次环境变量注入） */
export function getEffectiveGeminiKey(userKey: string): string {
  const envKey =
    typeof process !== 'undefined' && process.env ? process.env.GEMINI_API_KEY || '' : '';
  const effectiveKey = userKey.trim() || envKey;
  if (!effectiveKey) {
    throw new Error('API_KEY_MISSING');
  }
  return effectiveKey;
}

/** 将 Blob 转为不含前缀的 Base64 字符串 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}

/** 为裸 PCM 数据补全标准 44 字节 RIFF/WAV 头 */
export function ensureWavHeader(bytes: Uint8Array, sampleRate = 24000): Uint8Array {
  const hasRiffHeader =
    bytes.length > 4 &&
    bytes[0] === 82 &&
    bytes[1] === 73 &&
    bytes[2] === 70 &&
    bytes[3] === 70;
  if (hasRiffHeader) return bytes;

  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + bytes.length, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, bytes.length, true);

  const wavBytes = new Uint8Array(44 + bytes.length);
  wavBytes.set(new Uint8Array(header), 0);
  wavBytes.set(bytes, 44);
  return wavBytes;
}

/** 将 Base64 PCM/WAV 音频转换为可播放的 Blob URL */
function createAudioBlobUrl(base64Audio: string): string {
  const binary = atob(base64Audio);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const finalBytes = ensureWavHeader(bytes);
  const blob = new Blob([finalBytes as unknown as BlobPart], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

export interface TranslateParams {
  provider: Provider;
  geminiKey: string;
  deepseekKey: string;
  geminiModel: GeminiModel;
  deepseekModel: DeepSeekModel;
  tone: ToneMode;
  direction: DirectionMode;
  text: string;
  imageDataUrl?: string;
  history?: Message[];
  signal?: AbortSignal;
  onChunk?: (partialText: string) => void;
  onStatus?: (status: string) => void;
}

/** 使用原生 fetch 流式调用 DeepSeek OpenAI 兼容接口 */
async function streamDeepSeekChat(params: {
  apiKey: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  signal?: AbortSignal;
  onChunk?: (partialText: string) => void;
  touchTimeout?: () => void;
}): Promise<string> {
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    signal: params.signal,
    body: JSON.stringify({
      model: params.model,
      stream: true,
      temperature: 0.3,
      messages: params.messages,
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status}: ${errBody || response.statusText}`);
  }

  params.touchTimeout?.();

  if (!response.body) {
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '';
    if (content) params.onChunk?.(content);
    return String(content).trim();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    params.touchTimeout?.();
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === '[DONE]') {
        return fullText.trim();
      }
      try {
        const parsed = JSON.parse(dataStr);
        const delta = parsed?.choices?.[0]?.delta?.content || '';
        if (delta) {
          fullText += delta;
          params.onChunk?.(fullText);
        }
      } catch {
        // Ignore partial or malformed SSE keep-alive chunks
      }
    }
  }

  return fullText.trim();
}

/** 执行流式文本或图片翻译 */
export async function translateTextOrImage(params: TranslateParams): Promise<string> {
  const {
    provider,
    geminiKey,
    deepseekKey,
    geminiModel,
    deepseekModel,
    tone,
    direction,
    text,
    imageDataUrl,
    history = [],
    signal,
    onChunk,
    onStatus,
  } = params;

  const systemInstruction = buildSystemInstruction(tone, direction);
  // 仅携带最近 4 条有效文本消息作为轻量上下文，避免 Token 膨胀
  const recentContext = history
    .filter((m) => m.id !== 'welcome' && !m.isError && !m.imageUrl && m.content.trim())
    .slice(-4);

  if (provider === 'gemini') {
    const ai = new GoogleGenAI({ apiKey: getEffectiveGeminiKey(geminiKey) });
    const promptText =
      text.trim() ||
      'Translate the text in this image directly. Do not include explanation. If it contains both English and Chinese, translate appropriately.';

    const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [];
    if (imageDataUrl) {
      const base64Data = imageDataUrl.split(',')[1];
      const mimeType = imageDataUrl.split(';')[0]?.split(':')[1] || 'image/png';
      parts.push({ inlineData: { data: base64Data, mimeType } });
    }
    parts.push({ text: promptText });

    const contents = [
      ...recentContext.map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts },
    ];

    let hasEmittedChunk = false;
    return withModelFallback(
      getGeminiFallbackModels(geminiModel),
      async (activeModel, { signal: attemptSignal, touchTimeout }) => {
        const thinkingConfig = getGeminiThinkingConfig(activeModel);
        const stream = await ai.models.generateContentStream({
          model: activeModel,
          contents,
          config: {
            systemInstruction,
            temperature: 0.3,
            abortSignal: attemptSignal,
            ...(thinkingConfig ? { thinkingConfig } : {}),
          },
        });
        touchTimeout();

        let fullText = '';
        for await (const chunk of stream) {
          touchTimeout();
          const delta = chunk.text || '';
          if (delta) {
            hasEmittedChunk = true;
            fullText += delta;
            onChunk?.(fullText);
          }
        }
        return fullText.trim();
      },
      {
        canRetry: () => !hasEmittedChunk,
        signal,
        timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
        onAttempt: (model, index) => {
          onStatus?.(
            index === 0 ? `正在请求 ${model}...` : `主模型繁忙或超时，正切换备用模型 ${model}...`
          );
        },
      }
    );
  }

  const trimmedDeepseekKey = deepseekKey.trim();
  if (!trimmedDeepseekKey) {
    throw new Error('API_KEY_MISSING');
  }

  const targetModel = deepseekModel || DEFAULT_DEEPSEEK_MODEL;
  return withModelFallback(
    [targetModel],
    (_activeModel, { signal: attemptSignal, touchTimeout }) =>
      streamDeepSeekChat({
        apiKey: trimmedDeepseekKey,
        model: targetModel,
        messages: [
          { role: 'system', content: systemInstruction },
          ...recentContext.map((m) => ({
            role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            content: m.content,
          })),
          { role: 'user', content: text },
        ],
        signal: attemptSignal,
        onChunk,
        touchTimeout,
      }),
    {
      signal,
      timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      onAttempt: (model) => {
        onStatus?.(`正在请求 ${model}...`);
      },
    }
  );
}

export interface AudioTranslationResult {
  transcript: string;
  translation: string;
}

/** 使用 Gemini 对录音进行转写与翻译 */
export async function transcribeAndTranslateAudio(params: {
  base64Audio: string;
  mimeType: string;
  geminiKey: string;
  geminiModel: GeminiModel;
  tone: ToneMode;
  direction: DirectionMode;
  signal?: AbortSignal;
}): Promise<AudioTranslationResult> {
  const { base64Audio, mimeType, geminiKey, geminiModel, tone, direction, signal } = params;
  const ai = new GoogleGenAI({ apiKey: getEffectiveGeminiKey(geminiKey) });

  const response = await withModelFallback(
    getGeminiFallbackModels(geminiModel),
    (activeModel, { signal: attemptSignal }) => {
      const thinkingConfig = getGeminiThinkingConfig(activeModel);
      return ai.models.generateContent({
        model: activeModel,
        contents: [
          {
            parts: [
              { inlineData: { data: base64Audio, mimeType } },
              {
                text: 'Listen to the audio. First, transcribe exactly what is spoken. Then, translate it according to the system instructions. Return JSON with "transcript" and "translation" fields.',
              },
            ],
          },
        ],
        config: {
          systemInstruction: buildSystemInstruction(tone, direction),
          responseMimeType: 'application/json',
          abortSignal: attemptSignal,
          ...(thinkingConfig ? { thinkingConfig } : {}),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              transcript: { type: Type.STRING },
              translation: { type: Type.STRING },
            },
            required: ['transcript', 'translation'],
          },
        },
      });
    },
    { signal, timeoutMs: DEFAULT_AUDIO_TIMEOUT_MS }
  );

  let jsonStr = response.text?.trim() || '';
  jsonStr = jsonStr.replace(/```json/gi, '').replace(/```/g, '').trim();

  if (!jsonStr) {
    throw new Error('AUDIO_EMPTY_RESPONSE');
  }

  try {
    const parsed = JSON.parse(jsonStr) as Partial<AudioTranslationResult>;
    if (parsed.transcript && parsed.translation) {
      return {
        transcript: parsed.transcript.trim(),
        translation: parsed.translation.trim(),
      };
    }
    if (parsed.translation) {
      return {
        transcript: parsed.transcript?.trim() || 'Voice message',
        translation: parsed.translation.trim(),
      };
    }
  } catch {
    if (!jsonStr.startsWith('{')) {
      return { transcript: 'Voice message', translation: jsonStr };
    }
  }

  throw new Error('AUDIO_PARSE_FAILED');
}

/** 使用 Gemini TTS 合成自然语音 */
export async function generateGeminiTTS(
  text: string,
  geminiKey: string,
  ttsModel: GeminiTtsModel = DEFAULT_GEMINI_TTS_MODEL
): Promise<string> {
  const ai = new GoogleGenAI({ apiKey: getEffectiveGeminiKey(geminiKey) });
  const ttsCandidates = [
    ttsModel,
    ...FREE_GEMINI_TTS_MODELS.map((m) => m.id).filter((id) => id !== ttsModel),
  ];
  const response = await withModelFallback(
    ttsCandidates,
    (activeModel, { signal: attemptSignal }) =>
      ai.models.generateContent({
        model: activeModel,
        contents: [{ parts: [{ text }] }],
        config: {
          responseModalities: ['AUDIO'],
          abortSignal: attemptSignal,
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
        },
      }),
    { timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS }
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('TTS_EMPTY_RESPONSE');
  }
  return createAudioBlobUrl(base64Audio);
}

/** 递归解包嵌套 JSON 错误对象中的可读 message */
export function extractReadableErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown error');
  let current = raw.trim();

  for (let depth = 0; depth < 4; depth++) {
    const jsonStart = current.indexOf('{');
    if (jsonStart === -1) break;
    try {
      const parsed = JSON.parse(current.slice(jsonStart)) as {
        message?: unknown;
        error?: { message?: unknown };
      };
      const nested = parsed?.error?.message ?? parsed?.message;
      if (typeof nested === 'string' && nested.trim() && nested.trim() !== current) {
        current = nested.trim();
        continue;
      }
      break;
    } catch {
      break;
    }
  }

  return current || raw;
}

/** 判断是否为模型临时高负载、服务端瞬态错误或请求超时 */
export function isTransientModelError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (raw === 'USER_ABORTED') return false;
  if (raw === 'REQUEST_TIMEOUT') return true;
  const extracted = extractReadableErrorMessage(err);
  const combined = `${raw}\n${extracted}`;
  return (
    /\b(500|502|503|504)\b/.test(combined) ||
    /UNAVAILABLE|high demand|overloaded|try again later|INTERNAL|REQUEST_TIMEOUT|timed out/i.test(
      combined
    )
  );
}

/** 构建 Gemini 翻译模型候选链（主选模型优先，其余免费模型兜底） */
export function getGeminiFallbackModels(primaryModel: string): string[] {
  const primary = primaryModel.trim() || DEFAULT_GEMINI_MODEL;
  return [primary, ...FREE_GEMINI_MODELS.map((m) => m.id).filter((id) => id !== primary)];
}

export interface ModelAttemptContext {
  signal: AbortSignal;
  touchTimeout: () => void;
}

/** 对瞬态高负载或超时错误按候选模型顺序自动延迟并回退重试 */
export async function withModelFallback<T>(
  candidates: string[],
  fn: (model: string, ctx: ModelAttemptContext) => Promise<T>,
  options: {
    canRetry?: () => boolean;
    retryDelayMs?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onAttempt?: (model: string, index: number, total: number) => void;
  } = {}
): Promise<T> {
  const {
    canRetry = () => true,
    retryDelayMs = 250,
    timeoutMs = 0,
    signal,
    onAttempt,
  } = options;
  let lastError: unknown;

  for (let i = 0; i < candidates.length; i++) {
    if (signal?.aborted) {
      throw new Error('USER_ABORTED');
    }

    onAttempt?.(candidates[i], i, candidates.length);
    const attemptController = new AbortController();
    let timedOut = false;
    let userCancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const resetTimer = () => {
      if (timerId !== null) clearTimeout(timerId);
      if (timeoutMs > 0) {
        timerId = setTimeout(() => {
          timedOut = true;
          attemptController.abort();
        }, timeoutMs);
      }
    };

    const onExternalAbort = () => {
      userCancelled = true;
      attemptController.abort();
    };
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    resetTimer();

    try {
      return await fn(candidates[i], {
        signal: attemptController.signal,
        touchTimeout: resetTimer,
      });
    } catch (err) {
      if (timerId !== null) clearTimeout(timerId);
      if (userCancelled || signal?.aborted) {
        throw new Error('USER_ABORTED');
      }
      const normalizedErr = timedOut ? new Error('REQUEST_TIMEOUT') : err;
      lastError = normalizedErr;
      const hasNext = i < candidates.length - 1;
      if (!hasNext || !canRetry() || !isTransientModelError(normalizedErr)) {
        throw normalizedErr;
      }
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    } finally {
      if (timerId !== null) clearTimeout(timerId);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw lastError;
}

/** 将各类底层异常映射为可读提示 */
export function formatFriendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown error');
  const readable = extractReadableErrorMessage(err);
  const combined = `${raw}\n${readable}`;

  if (raw === 'USER_ABORTED') {
    return '已停止本次翻译请求。';
  }
  if (raw === 'REQUEST_TIMEOUT') {
    return '翻译请求超时（12 秒无响应），请检查网络或代理连接，或在设置中切换 DeepSeek / 其他模型后重试。';
  }
  if (raw === 'API_KEY_MISSING') {
    return '请先在右上角设置中配置对应的 API Key。';
  }
  if (raw === 'AUDIO_EMPTY_RESPONSE' || raw === 'AUDIO_PARSE_FAILED') {
    return '未能识别这段语音的内容，请靠近麦克风再试一次。';
  }
  if (raw === 'TTS_EMPTY_RESPONSE') {
    return '语音合成返回为空，请稍后再试或切换 TTS 模型。';
  }
  if (isTransientModelError(combined)) {
    return '当前模型服务端高负载（503 暂时不可用），已自动尝试备用模型仍未恢复，请稍候片刻再试，或在设置中切换至 DeepSeek 引擎。';
  }
  if (combined.includes('429') || combined.includes('RESOURCE_EXHAUSTED')) {
    return '当前 API 请求过于频繁（429 限流），请稍候片刻再试，或在设置中切换为 Flash-Lite 模型。';
  }
  if (
    /\b(401|403)\b/.test(combined) ||
    /API_KEY_INVALID|Incorrect API key|PERMISSION_DENIED/i.test(combined)
  ) {
    return 'API Key 无效、无权限或已过期，请在右上角设置中检查密钥配置。';
  }
  if (/\b404\b/.test(combined) || /NOT_FOUND/i.test(combined)) {
    return '所选模型不存在或暂不可用（404），请在设置中更换模型。';
  }
  if (/Failed to fetch|NetworkError|ECONNRESET|ETIMEDOUT|fetch failed/i.test(combined)) {
    return '网络连接失败或请求超时，请检查本地网络或代理配置后重试。';
  }
  return `翻译请求失败：${readable}`;
}
