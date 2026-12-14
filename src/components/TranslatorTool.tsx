import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ImagePlus,
  Key,
  Languages,
  Loader2,
  Mic,
  RefreshCw,
  Send,
  Settings,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import { showAppToast } from '../lib/uiPrompt';
import {
  blobToBase64,
  DEEPSEEK_MODELS,
  DeepSeekModel,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TTS_MODEL,
  DirectionMode,
  formatFriendlyError,
  FREE_GEMINI_MODELS,
  FREE_GEMINI_TTS_MODELS,
  GeminiModel,
  GeminiTtsModel,
  generateGeminiTTS,
  Message,
  POLITE_PHRASES,
  Provider,
  ToneMode,
  transcribeAndTranslateAudio,
  translateTextOrImage,
  WELCOME_MESSAGE,
} from '../lib/translator';

const STORAGE_KEYS = {
  provider: 'AI_PROVIDER',
  geminiKey: 'GEMINI_API_KEY',
  deepseekKey: 'DEEPSEEK_API_KEY',
  geminiModel: 'GEMINI_MODEL',
  deepseekModel: 'DEEPSEEK_MODEL',
  geminiTtsModel: 'GEMINI_TTS_MODEL',
  tone: 'TRANSLATION_TONE',
  direction: 'TRANSLATION_DIRECTION',
  autoVoice: 'AUTO_VOICE_OUTPUT',
  messages: 'CHAT_HISTORY_V1',
  modelMigratedV2: 'TRANSLATOR_MODEL_MIGRATED_V2',
};

const LEGACY_OR_PAID_MODELS = new Set(['gemini-3.1-pro-preview', 'gemini-2.5-flash', 'gemini-2.5-pro']);
const LEGACY_DEEPSEEK_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash']);

const MAX_PERSISTED_MESSAGES = 40;
const MAX_IMAGE_SIZE_BYTES = 8 * 1024 * 1024;

/** 从 localStorage 安全恢复聊天记录（清理已失效的 Blob URL） */
function loadPersistedMessages(): Message[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.messages);
    if (!raw) return [WELCOME_MESSAGE];
    const parsed = JSON.parse(raw) as Message[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [WELCOME_MESSAGE];
    return parsed.map((m) => ({
      ...m,
      audioUrl: null,
      isAudioLoading: false,
      canSynthesize: m.role === 'model' && m.id !== 'welcome' && !m.isError,
    }));
  } catch {
    return [WELCOME_MESSAGE];
  }
}

export function TranslatorTool() {
  const [provider, setProvider] = useState<Provider>(
    () => (localStorage.getItem(STORAGE_KEYS.provider) as Provider) || 'gemini'
  );
  const [apiKey, setApiKey] = useState(() => localStorage.getItem(STORAGE_KEYS.geminiKey) || '');
  const [deepseekApiKey, setDeepseekApiKey] = useState(
    () => localStorage.getItem(STORAGE_KEYS.deepseekKey) || ''
  );
  const [geminiModel, setGeminiModel] = useState<GeminiModel>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.geminiModel);
    const migrated = localStorage.getItem(STORAGE_KEYS.modelMigratedV2);
    if (!migrated) {
      localStorage.setItem(STORAGE_KEYS.modelMigratedV2, '1');
      if (!saved || saved === 'gemini-4-hydrogen' || LEGACY_OR_PAID_MODELS.has(saved)) {
        localStorage.setItem(STORAGE_KEYS.geminiModel, DEFAULT_GEMINI_MODEL);
        return DEFAULT_GEMINI_MODEL;
      }
    }
    if (!saved || LEGACY_OR_PAID_MODELS.has(saved)) return DEFAULT_GEMINI_MODEL;
    return saved;
  });
  const [deepseekModel, setDeepseekModel] = useState<DeepSeekModel>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.deepseekModel);
    if (!saved || LEGACY_DEEPSEEK_MODELS.has(saved)) return DEFAULT_DEEPSEEK_MODEL;
    return saved;
  });
  const [geminiTtsModel, setGeminiTtsModel] = useState<GeminiTtsModel>(
    () => (localStorage.getItem(STORAGE_KEYS.geminiTtsModel) as GeminiTtsModel) || DEFAULT_GEMINI_TTS_MODEL
  );
  const [tone, setTone] = useState<ToneMode>(
    () => (localStorage.getItem(STORAGE_KEYS.tone) as ToneMode) || 'natural'
  );
  const [direction, setDirection] = useState<DirectionMode>(
    () => (localStorage.getItem(STORAGE_KEYS.direction) as DirectionMode) || 'auto'
  );
  const [autoVoiceOutput, setAutoVoiceOutput] = useState<boolean>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.autoVoice);
    return saved === null ? true : saved === 'true';
  });

  const [showSettings, setShowSettings] = useState(false);
  const [messages, setMessages] = useState<Message[]>(loadPersistedMessages);
  const [input, setInput] = useState('');
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [phraseIndex, setPhraseIndex] = useState(() => new Date().getDate() % POLITE_PHRASES.length);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlsRef = useRef<Set<string>>(new Set());
  const abortControllerRef = useRef<AbortController | null>(null);

  const showToast = useCallback((msg: string, type: 'info' | 'success' | 'error' = 'info') => {
    showAppToast(msg, type);
  }, []);

  /** 停止当前正在播放的语音（原生音频或 Web Speech） */
  const stopAudioPlayback = useCallback(() => {
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setPlayingMsgId(null);
  }, []);

  // 自动滚动到底部
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading, isRecording]);

  // 持久化对话历史（排除失效的音频 Blob URL 和超大图片）
  useEffect(() => {
    try {
      const serializable = messages.slice(-MAX_PERSISTED_MESSAGES).map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        isError: m.isError,
        canSynthesize: m.canSynthesize,
      }));
      localStorage.setItem(STORAGE_KEYS.messages, JSON.stringify(serializable));
    } catch {
      // 忽略配额限制
    }
  }, [messages]);

  // 持久化轻量偏好设置
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.tone, tone);
  }, [tone]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.direction, direction);
  }, [direction]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.autoVoice, String(autoVoiceOutput));
  }, [autoVoiceOutput]);

  // 组件卸载时清理所有音频 Blob URL 与播放实例
  useEffect(() => {
    return () => {
      stopAudioPlayback();
      audioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      audioUrlsRef.current.clear();
    };
  }, [stopAudioPlayback]);

  // 计算有效翻译记录对（用于 Stats 与 Recent History，排除欢迎语和失败记录）
  const translationPairs = useMemo(() => {
    const pairs: Array<{ id: string; source: string; translation: string }> = [];
    for (let i = 0; i < messages.length; i++) {
      const curr = messages[i];
      if (curr.role !== 'user') continue;
      const next = messages[i + 1];
      if (next && next.role === 'model' && !next.isError) {
        pairs.push({
          id: curr.id,
          source: curr.content,
          translation: next.content,
        });
      }
    }
    return pairs;
  }, [messages]);

  const saveSettings = () => {
    const cleanModel = geminiModel.trim() || DEFAULT_GEMINI_MODEL;
    const cleanDeepseekModel = deepseekModel.trim() || DEFAULT_DEEPSEEK_MODEL;
    setGeminiModel(cleanModel);
    setDeepseekModel(cleanDeepseekModel);
    localStorage.setItem(STORAGE_KEYS.provider, provider);
    localStorage.setItem(STORAGE_KEYS.geminiKey, apiKey.trim());
    localStorage.setItem(STORAGE_KEYS.deepseekKey, deepseekApiKey.trim());
    localStorage.setItem(STORAGE_KEYS.geminiModel, cleanModel);
    localStorage.setItem(STORAGE_KEYS.deepseekModel, cleanDeepseekModel);
    localStorage.setItem(STORAGE_KEYS.geminiTtsModel, geminiTtsModel);
    setShowSettings(false);
    showToast('翻译设置已保存', 'success');
  };

  /** 为单条译文生成 TTS 并在可选参数下直接播放 */
  const generateTTSForMessage = async (text: string, messageId: string, autoPlay = false) => {
    if (provider === 'deepseek') {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, isAudioLoading: false, canSynthesize: true } : m))
      );
      return;
    }

    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, isAudioLoading: true } : m))
    );

    try {
      const url = await generateGeminiTTS(text, apiKey, geminiTtsModel);
      audioUrlsRef.current.add(url);

      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, audioUrl: url, isAudioLoading: false, canSynthesize: true } : m
        )
      );

      if (autoPlay) {
        playAudioUrl(url, messageId);
      }
    } catch (error) {
      console.error('TTS generation error:', error);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, isAudioLoading: false, canSynthesize: true } : m
        )
      );
      if (autoPlay) {
        showToast(formatFriendlyError(error), 'error');
      }
    }
  };

  const playAudioUrl = (url: string, messageId: string) => {
    stopAudioPlayback();
    const audio = new Audio(url);
    activeAudioRef.current = audio;
    setPlayingMsgId(messageId);
    audio.onended = () => setPlayingMsgId(null);
    audio.onerror = () => setPlayingMsgId(null);
    audio.play().catch((err) => {
      console.error('Audio play error:', err);
      setPlayingMsgId(null);
    });
  };

  const handlePlayTranslation = async (msg: Message) => {
    if (playingMsgId === msg.id) {
      stopAudioPlayback();
      return;
    }

    if (msg.audioUrl) {
      playAudioUrl(msg.audioUrl, msg.id);
      return;
    }

    if (provider === 'gemini') {
      await generateTTSForMessage(msg.content, msg.id, true);
      return;
    }

    if ('speechSynthesis' in window) {
      stopAudioPlayback();
      const utterance = new SpeechSynthesisUtterance(msg.content);
      utterance.lang = /[\u4e00-\u9fa5]/.test(msg.content) ? 'zh-CN' : 'en-US';
      utterance.onend = () => setPlayingMsgId(null);
      utterance.onerror = () => setPlayingMsgId(null);
      setPlayingMsgId(msg.id);
      window.speechSynthesis.speak(utterance);
    } else {
      showToast('当前环境不支持语音朗读', 'error');
    }
  };

  const handleCopy = async (text: string, msgId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsgId(msgId);
      window.setTimeout(() => setCopiedMsgId((prev) => (prev === msgId ? null : prev)), 1500);
    } catch {
      showToast('复制失败，请手动选中复制', 'error');
    }
  };

  const handleStopTranslation = () => {
    abortControllerRef.current?.abort();
  };

  const handleClearChat = () => {
    abortControllerRef.current?.abort();
    stopAudioPlayback();
    audioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioUrlsRef.current.clear();
    setMessages([WELCOME_MESSAGE]);
    localStorage.removeItem(STORAGE_KEYS.messages);
    showToast('对话记录已清空', 'info');
  };

  const handleAudioSubmit = async (base64Audio: string, mimeType: string) => {
    if (provider === 'deepseek') {
      showToast('DeepSeek 暂不支持直接音频输入，请切换至 Gemini 或使用文字输入。', 'info');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsLoading(true);
    setLoadingStatus('正在识别并翻译语音...');
    try {
      const result = await transcribeAndTranslateAudio({
        base64Audio,
        mimeType,
        geminiKey: apiKey,
        geminiModel,
        tone,
        direction,
        signal: controller.signal,
      });

      const stamp = Date.now().toString();
      const userMsgId = `${stamp}-u`;
      const modelMsgId = `${stamp}-m`;

      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: 'user', content: result.transcript },
        {
          id: modelMsgId,
          role: 'model',
          content: result.translation,
          isAudioLoading: autoVoiceOutput,
          canSynthesize: true,
        },
      ]);

      if (autoVoiceOutput) {
        generateTTSForMessage(result.translation, modelMsgId, false);
      }
    } catch (err) {
      const friendly = formatFriendlyError(err);
      if (err instanceof Error && err.message === 'API_KEY_MISSING') {
        setShowSettings(true);
      }
      setMessages((prev) => [
        ...prev,
        { id: `${Date.now()}-err`, role: 'model', content: friendly, isError: true },
      ]);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setLoadingStatus('');
      setIsLoading(false);
    }
  };

  const loadImageFile = (file: File) => {
    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      showToast('图片大小不能超过 8 MB', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        setSelectedImage(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) loadImageFile(file);
  };

  const processTextSubmission = async (userText: string, imageBase64?: string) => {
    if ((!userText.trim() && !imageBase64) || isLoading) return;

    if (imageBase64 && provider === 'deepseek') {
      showToast('DeepSeek 暂不支持图片翻译，请切换至 Gemini 引擎。', 'info');
      imageBase64 = undefined;
      if (!userText.trim()) return;
    }

    const stamp = Date.now().toString();
    const userMsgId = `${stamp}-u`;
    const modelMsgId = `${stamp}-m`;
    const snapshotHistory = messages;

    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        content: userText.trim() || '图片文本翻译',
        imageUrl: imageBase64 || null,
      },
      {
        id: modelMsgId,
        role: 'model',
        content: '',
        canSynthesize: true,
      },
    ]);

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setInput('');
    setSelectedImage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setIsLoading(true);
    setLoadingStatus('正在连接翻译服务...');

    try {
      const translatedText = await translateTextOrImage({
        provider,
        geminiKey: apiKey,
        deepseekKey: deepseekApiKey,
        geminiModel,
        deepseekModel,
        tone,
        direction,
        text: userText,
        imageDataUrl: imageBase64,
        history: snapshotHistory,
        signal: controller.signal,
        onStatus: setLoadingStatus,
        onChunk: (partial) => {
          setLoadingStatus('');
          setMessages((prev) =>
            prev.map((m) => (m.id === modelMsgId ? { ...m, content: partial } : m))
          );
        },
      });

      const finalText = translatedText || '未获取到有效译文。';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === modelMsgId
            ? {
                ...m,
                content: finalText,
                isAudioLoading: autoVoiceOutput && provider === 'gemini',
                canSynthesize: true,
              }
            : m
        )
      );

      if (translatedText && autoVoiceOutput && provider === 'gemini') {
        generateTTSForMessage(finalText, modelMsgId, false);
      }
    } catch (error) {
      const friendly = formatFriendlyError(error);
      if (error instanceof Error && error.message === 'API_KEY_MISSING') {
        setShowSettings(true);
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === modelMsgId ? { ...m, content: friendly, isError: true, canSynthesize: false } : m
        )
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setLoadingStatus('');
      setIsLoading(false);
    }
  };

  const startRecording = async () => {
    if (provider === 'deepseek') {
      const SpeechRecognition =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRecognition) {
        showToast('当前浏览器或桌面端不支持原生语音识别，请切换 Gemini 引擎或输入文字。', 'info');
        return;
      }

      try {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.lang = direction === 'en-zh' ? 'en-US' : 'zh-CN';

        recognition.onstart = () => setIsRecording(true);
        recognition.onresult = (event: any) => {
          const transcript = event.results?.[0]?.[0]?.transcript;
          if (transcript) {
            setInput(transcript);
            setTimeout(() => processTextSubmission(transcript), 80);
          }
        };
        recognition.onerror = (event: any) => {
          setIsRecording(false);
          recognitionRef.current = null;
          if (event.error === 'network' || event.error === 'service-not-allowed') {
            showToast('原生语音识别服务不可用，请切换 Gemini 引擎以使用内置语音识别。', 'error');
          } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
            showToast(`语音识别错误：${event.error}`, 'error');
          }
        };
        recognition.onend = () => {
          setIsRecording(false);
          recognitionRef.current = null;
        };

        recognitionRef.current = recognition;
        recognition.start();
      } catch (e) {
        setIsRecording(false);
        showToast(`无法启动语音识别：${e instanceof Error ? e.message : String(e)}`, 'error');
      }
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: mimeType });
        const base64Audio = await blobToBase64(blob);
        handleAudioSubmit(base64Audio, mimeType);
      };

      mediaRecorder.start();
      mediaRecorderRef.current = mediaRecorder;
      setIsRecording(true);
    } catch {
      showToast('无法访问麦克风，请检查浏览器或系统录音权限。', 'error');
    }
  };

  const stopRecording = () => {
    if (!isRecording) return;
    if (provider === 'deepseek') {
      recognitionRef.current?.stop();
      setIsRecording(false);
      return;
    }
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    processTextSubmission(input, selectedImage || undefined);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e as unknown as React.FormEvent);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        e.preventDefault();
        if (provider === 'deepseek') {
          showToast('DeepSeek 暂不支持图片翻译，请切换至 Gemini 后再粘贴图片。', 'info');
          return;
        }
        const file = items[i].getAsFile();
        if (file) loadImageFile(file);
        break;
      }
    }
  };

  const currentPhrase = POLITE_PHRASES[phraseIndex];

  return (
    <div className="h-full min-h-[540px] w-full flex flex-col text-slate-800 relative">
      {/* Settings Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm">
          <div className="bg-white rounded-[24px] p-6 w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200">
            <div className="flex justify-between items-center mb-6">
              <div className="flex items-center gap-2">
                <Key size={20} className="text-blue-500" />
                <h2 className="text-lg font-bold text-slate-800">API 与模型设置</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="text-slate-400 hover:text-slate-600 transition-colors p-1 bg-slate-100 rounded-full"
              >
                <X size={20} />
              </button>
            </div>
            <div className="mb-6">
              <label className="block text-sm font-semibold text-slate-700 mb-2">AI 引擎</label>
              <div className="flex gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => setProvider('gemini')}
                  className={`flex-1 py-2 rounded-[12px] text-sm font-medium transition-colors ${
                    provider === 'gemini'
                      ? 'bg-blue-500 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  Google Gemini
                </button>
                <button
                  type="button"
                  onClick={() => setProvider('deepseek')}
                  className={`flex-1 py-2 rounded-[12px] text-sm font-medium transition-colors ${
                    provider === 'deepseek'
                      ? 'bg-blue-500 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  DeepSeek
                </button>
              </div>

              {provider === 'gemini' ? (
                <>
                  <label className="block text-sm font-semibold text-slate-700 mb-2">
                    Gemini 翻译模型（AI Studio 免费可用）
                  </label>
                  <div className="flex flex-col gap-1.5 mb-2">
                    {FREE_GEMINI_MODELS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setGeminiModel(m.id)}
                        className={`w-full text-left py-2 px-3 rounded-[10px] text-xs font-medium border transition-colors ${
                          geminiModel === m.id
                            ? 'border-blue-500 bg-blue-50 text-blue-600'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    placeholder="或输入自定义模型 ID，例如 gemini-3.5-flash-lite"
                    className="w-full border border-slate-200 bg-slate-50 rounded-[10px] px-3 py-2 text-xs text-slate-700 focus:outline-none focus:border-blue-500 transition-colors mb-3"
                  />

                  <label className="block text-sm font-semibold text-slate-700 mb-2">
                    语音朗读模型（TTS）
                  </label>
                  <div className="flex gap-2 mb-3">
                    {FREE_GEMINI_TTS_MODELS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setGeminiTtsModel(m.id)}
                        className={`flex-1 py-1.5 px-2 rounded-[10px] text-xs font-medium border transition-colors ${
                          geminiTtsModel === m.id
                            ? 'border-blue-500 bg-blue-50 text-blue-600'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <label className="block text-sm font-semibold text-slate-700 mb-2">
                    Gemini API Key
                  </label>
                  <input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="AIzaSy..."
                    className="w-full border-2 border-slate-200 bg-slate-50 rounded-[12px] px-4 py-3 text-sm focus:outline-none focus:border-blue-500 transition-colors"
                  />
                  <p className="text-xs text-slate-500 mt-2">
                    支持文本、截图图片与实时语音对话（STT & TTS）。
                  </p>
                </>
              ) : (
                <>
                  <label className="block text-sm font-semibold text-slate-700 mb-2">
                    DeepSeek 模型
                  </label>
                  <div className="flex flex-col gap-1.5 mb-2">
                    {DEEPSEEK_MODELS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setDeepseekModel(m.id)}
                        className={`w-full text-left py-2 px-3 rounded-[10px] text-xs font-medium border transition-colors ${
                          deepseekModel === m.id
                            ? 'border-blue-500 bg-blue-50 text-blue-600'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={deepseekModel}
                    onChange={(e) => setDeepseekModel(e.target.value)}
                    placeholder="或输入自定义模型 ID，例如 deepseek-v4-flash"
                    className="w-full border border-slate-200 bg-slate-50 rounded-[10px] px-3 py-2 text-xs text-slate-700 focus:outline-none focus:border-blue-500 transition-colors mb-3"
                  />

                  <label className="block text-sm font-semibold text-slate-700 mb-2">
                    DeepSeek API Key
                  </label>
                  <input
                    type="password"
                    value={deepseekApiKey}
                    onChange={(e) => setDeepseekApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="w-full border-2 border-slate-200 bg-slate-50 rounded-[12px] px-4 py-3 text-sm focus:outline-none focus:border-blue-500 transition-colors"
                  />
                  <p className="text-xs text-orange-600 mt-2">
                    注意：DeepSeek 仅支持纯文本翻译，语音与图片翻译请切换至 Gemini。
                  </p>
                </>
              )}

              <p className="text-xs text-slate-500 mt-4">
                密钥仅保存在本地浏览器 `localStorage` 中，不会上传至第三方服务器。
              </p>
            </div>
            <button
              type="button"
              onClick={saveSettings}
              className="w-full bg-blue-500 hover:bg-blue-600 text-white font-medium rounded-[12px] py-3 transition-colors"
            >
              保存并关闭
            </button>
          </div>
        </div>
      )}

      <div className="w-full h-full grid grid-cols-1 md:grid-cols-12 grid-rows-[auto_1fr_auto] md:grid-rows-10 gap-4">
        {/* Header */}
        <header
          className="bg-white rounded-[20px] border border-slate-200/80 shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] md:col-span-12 md:row-span-1 flex items-center justify-between px-4 sm:px-6 py-3"
          style={{ borderColor: 'rgba(226, 232, 240, 0.8)' }}
        >
          <div className="flex items-center gap-2">
            <div
              className="text-[20px] font-extrabold tracking-tight"
              style={{ letterSpacing: '-0.5px', color: '#3b82f6' }}
            >
              LinguaDirect
            </div>
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="font-normal text-xs sm:text-sm hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
              title="点击切换模型或修改 API 设置"
            >
              <span>| {provider === 'gemini' ? geminiModel : deepseekModel}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as DirectionMode)}
              className="text-xs bg-slate-100 hover:bg-slate-200/80 text-slate-700 font-medium rounded-xl px-2.5 py-1.5 border-none focus:outline-none cursor-pointer"
              title="翻译方向"
            >
              <option value="auto">中 ⇄ 英 自动</option>
              <option value="zh-en">中 → 英</option>
              <option value="en-zh">英 → 中</option>
            </select>

            <select
              value={tone}
              onChange={(e) => setTone(e.target.value as ToneMode)}
              className="text-xs bg-slate-100 hover:bg-slate-200/80 text-slate-700 font-medium rounded-xl px-2.5 py-1.5 border-none focus:outline-none cursor-pointer hidden sm:block"
              title="译文语气"
            >
              <option value="natural">自然礼貌</option>
              <option value="formal">商务正式</option>
              <option value="casual">地道口语</option>
            </select>

            <button
              type="button"
              onClick={() => setAutoVoiceOutput((v) => !v)}
              className={`md:hidden p-2 rounded-full transition-colors ${
                autoVoiceOutput
                  ? 'text-blue-500 bg-blue-50'
                  : 'text-slate-400 hover:bg-slate-100'
              }`}
              title={autoVoiceOutput ? '已开启自动语音合成' : '已关闭自动语音合成'}
            >
              {autoVoiceOutput ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>

            <button
              type="button"
              onClick={handleClearChat}
              className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-full transition-colors"
              title="清空对话记录"
            >
              <Trash2 size={18} />
            </button>

            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="p-2 text-slate-400 hover:text-blue-500 hover:bg-blue-50 rounded-full transition-colors"
              title="API 与模型设置"
            >
              <Settings size={18} />
            </button>

            <div
              className="w-8 h-8 rounded-full hidden sm:flex items-center justify-center text-slate-500"
              style={{ background: '#e2e8f0' }}
            >
              <Languages size={16} />
            </div>
          </div>
        </header>

        {/* Chat Area */}
        <main
          className="bg-white rounded-[20px] border shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] md:col-span-8 md:row-span-7 flex flex-col p-5 overflow-hidden"
          style={{ borderColor: 'rgba(226, 232, 240, 0.8)' }}
        >
          <span
            className="text-[10px] uppercase tracking-[0.05em] font-bold mb-2 block shrink-0"
            style={{ color: '#94a3b8' }}
          >
            Live Translation Session
          </span>

          <div className="flex-1 overflow-y-auto pr-2 flex flex-col pt-2">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const isPlaying = playingMsgId === msg.id;
              const isCopied = copiedMsgId === msg.id;

              return (
                <motion.div
                  key={msg.id}
                  initial={{ opacity: 0, y: 10, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.2, ease: 'easeOut' }}
                  className={`flex w-full mb-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] sm:max-w-[75%] px-4 py-3 text-[14px] leading-relaxed relative flex flex-col gap-2 ${
                      isUser
                        ? 'text-white rounded-[18px] rounded-br-[4px]'
                        : msg.isError
                          ? 'border border-red-200 bg-red-50 text-red-700 rounded-[18px] rounded-bl-[4px]'
                          : 'border border-slate-200 text-slate-800 rounded-[18px] rounded-bl-[4px]'
                    }`}
                    style={
                      msg.isError
                        ? undefined
                        : {
                            background: isUser ? '#3b82f6' : '#f8fafc',
                            borderColor: isUser ? undefined : '#e2e8f0',
                          }
                    }
                  >
                    {msg.imageUrl && (
                      <img
                        src={msg.imageUrl}
                        alt="Uploaded translation target"
                        className="w-full max-w-[200px] rounded-lg mt-1 mb-1 object-contain bg-white/20"
                      />
                    )}
                    <div className="whitespace-pre-wrap break-words">
                      {msg.content ||
                        (isLoading && !isUser ? (
                          <span className="inline-flex items-center gap-2 text-slate-400 text-xs">
                            <Loader2 size={13} className="animate-spin" />
                            <span>{loadingStatus || '正在翻译...'}</span>
                          </span>
                        ) : (
                          ''
                        ))}
                    </div>

                    {!isUser && !msg.isError && msg.id !== 'welcome' && msg.content && (
                      <div
                        className="flex items-center justify-between gap-3 mt-1 pt-2"
                        style={{ borderTop: '1px solid #e2e8f0' }}
                      >
                        <div className="flex items-center">
                          {msg.isAudioLoading ? (
                            <div className="flex items-center text-xs text-gray-400 gap-1.5">
                              <Loader2 size={12} className="animate-spin" />
                              生成语音中...
                            </div>
                          ) : (msg.audioUrl || msg.canSynthesize) ? (
                            <button
                              type="button"
                              onClick={() => handlePlayTranslation(msg)}
                              className="flex items-center text-xs font-medium px-2.5 py-1 rounded-full transition-colors gap-1.5"
                              style={{
                                color: isPlaying ? '#ef4444' : '#3b82f6',
                                background: isPlaying
                                  ? 'rgba(239, 68, 68, 0.1)'
                                  : 'rgba(59, 130, 246, 0.1)',
                              }}
                            >
                              {isPlaying ? <Square size={12} /> : <Volume2 size={14} />}
                              {isPlaying ? '停止播放' : '朗读译文'}
                            </button>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          onClick={() => handleCopy(msg.content, msg.id)}
                          className="flex items-center text-xs text-slate-400 hover:text-slate-600 transition-colors gap-1 px-1.5 py-1 rounded-md hover:bg-slate-200/50"
                          title="复制译文"
                        >
                          {isCopied ? (
                            <>
                              <Check size={13} className="text-emerald-500" />
                              <span className="text-emerald-600">已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </motion.div>
              );
            })}

            {isRecording && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex w-full justify-end mb-3"
              >
                <div
                  className="text-white rounded-[18px] rounded-br-[4px] px-4 py-3 flex items-center space-x-3 shadow-sm"
                  style={{ background: '#3b82f6' }}
                >
                  <div className="flex gap-1 justify-center items-center">
                    <span className="w-1.5 h-1.5 bg-white rounded-full animate-ping"></span>
                    <span
                      className="w-1.5 h-1.5 bg-white rounded-full animate-ping"
                      style={{ animationDelay: '200ms' }}
                    ></span>
                    <span
                      className="w-1.5 h-1.5 bg-white rounded-full animate-ping"
                      style={{ animationDelay: '400ms' }}
                    ></span>
                  </div>
                  <span className="text-sm font-medium">正在聆听，点击右侧红色按钮结束...</span>
                </div>
              </motion.div>
            )}
            <div ref={messagesEndRef} className="h-1" />
          </div>
        </main>

        {/* History Card */}
        <div
          className="bg-white rounded-[20px] border shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] hidden md:flex md:col-span-4 md:row-span-4 p-5 flex-col overflow-hidden"
          style={{ borderColor: 'rgba(226, 232, 240, 0.8)' }}
        >
          <span
            className="text-[10px] uppercase tracking-[0.05em] font-bold mb-2 block shrink-0"
            style={{ color: '#94a3b8' }}
          >
            Recent History
          </span>
          <div className="flex-1 overflow-y-auto pr-1">
            {translationPairs.length > 0 ? (
              translationPairs
                .slice()
                .reverse()
                .slice(0, 6)
                .map((pair) => (
                  <button
                    key={pair.id}
                    type="button"
                    onClick={() => setInput(pair.source)}
                    className="w-full text-left py-2 border-b last:border-0 flex flex-col hover:bg-slate-50 rounded-lg px-1.5 transition-colors"
                    style={{ borderBottomColor: '#f1f5f9' }}
                    title="点击填入输入框重新翻译"
                  >
                    <strong className="text-[13px] font-semibold text-slate-800 truncate w-full">
                      {pair.source}
                    </strong>
                    <span className="text-[12px] mt-0.5 truncate w-full text-slate-500">
                      {pair.translation}
                    </span>
                  </button>
                ))
            ) : (
              <div className="text-[12px] text-slate-400 mt-2">暂无有效翻译记录</div>
            )}
          </div>
        </div>

        {/* Stats Card */}
        <div
          className="text-white rounded-[20px] border border-transparent shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] hidden md:flex md:col-span-4 md:row-span-2 p-5 flex-col justify-center"
          style={{ background: '#3b82f6' }}
        >
          <div className="text-[24px] font-bold leading-none">{translationPairs.length}</div>
          <div className="text-[12px] opacity-90 mt-1">Total Phrases Translated</div>
        </div>

        {/* Phrase Card */}
        <div
          className="rounded-[20px] shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] hidden md:flex md:col-span-2 md:row-span-3 p-4 flex-col justify-between overflow-hidden"
          style={{ background: '#fef3c7' }}
        >
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span
                className="text-[10px] uppercase tracking-[0.05em] font-bold"
                style={{ color: '#94a3b8' }}
              >
                Polite Phrase
              </span>
              <button
                type="button"
                onClick={() => setPhraseIndex((i) => (i + 1) % POLITE_PHRASES.length)}
                className="text-amber-700/70 hover:text-amber-900 transition-colors"
                title="换一条"
              >
                <RefreshCw size={12} />
              </button>
            </div>
            <p
              onClick={() => setInput(currentPhrase.phrase.replace(/^"|"$/g, ''))}
              className="text-[13px] italic m-0 cursor-pointer hover:underline text-slate-800 line-clamp-2"
              title="点击填入输入框"
            >
              {currentPhrase.phrase}
            </p>
          </div>
          <p className="text-[11px] mt-1.5 line-clamp-3" style={{ color: '#92400e' }}>
            {currentPhrase.tip}
          </p>
        </div>

        {/* Settings Card */}
        <div
          className="bg-white rounded-[20px] border shadow-[0_4px_6px_-1px_rgba(0,0,0,0.05)] hidden md:flex md:col-span-2 md:row-span-3 p-4 flex-col justify-between"
          style={{ borderColor: 'rgba(226, 232, 240, 0.8)' }}
        >
          <div>
            <span
              className="text-[10px] uppercase tracking-[0.05em] font-bold mb-2 block shrink-0"
              style={{ color: '#94a3b8' }}
            >
              Quick Toggle
            </span>
            <div className="mt-2">
              <div className="text-[12px] text-slate-600 mb-1.5 flex items-center justify-between">
                <span>Auto TTS</span>
                <span className="text-[10px] text-slate-400">
                  {autoVoiceOutput ? 'ON' : 'OFF'}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoVoiceOutput}
                onClick={() => setAutoVoiceOutput((v) => !v)}
                className="w-[40px] h-[22px] rounded-[11px] relative cursor-pointer transition-colors"
                style={{ background: autoVoiceOutput ? '#3b82f6' : '#cbd5e1' }}
                title="切换翻译后自动生成语音（关闭可节省请求额度）"
              >
                <div
                  className={`w-[18px] h-[18px] bg-white rounded-full absolute top-[2px] transition-all shadow-sm ${
                    autoVoiceOutput ? 'right-[2px]' : 'left-[2px]'
                  }`}
                ></div>
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="text-[12px] text-blue-500 font-medium hover:underline flex items-center gap-1"
          >
            <Key size={12} /> API Settings
          </button>
        </div>

        {/* Input Area */}
        <div className="bg-white md:bg-transparent rounded-[20px] md:rounded-none md:col-span-8 md:row-span-2 flex flex-col md:flex-row gap-3 items-end md:items-center justify-center pt-2 md:pt-0 relative">
          <div
            className="w-full relative flex flex-col bg-white border-2 rounded-[16px] overflow-hidden focus-within:border-blue-500 transition-all shadow-sm"
            style={{ borderColor: '#e2e8f0', minHeight: '60px' }}
          >
            {selectedImage && (
              <div className="p-3 pb-0 relative">
                <div className="relative inline-block">
                  <img
                    src={selectedImage}
                    alt="Preview"
                    className="h-16 rounded-md border border-slate-200 object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedImage(null);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="absolute -top-2 -right-2 bg-white rounded-full p-0.5 shadow border border-slate-200 text-slate-500 hover:text-red-500"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}
            <div className="relative flex items-center w-full min-h-[60px]">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={
                  isRecording
                    ? '正在聆听语音...'
                    : provider === 'gemini'
                      ? '输入文字、Ctrl+V 粘贴截图，或点击麦克风说话...'
                      : '输入中文或英文进行翻译（Enter 发送，Shift+Enter 换行）...'
                }
                className="block w-full h-full min-h-[60px] max-h-[120px] resize-none bg-transparent py-4 pl-5 pr-24 text-[15px] border-none focus:outline-none placeholder:text-gray-400 disabled:opacity-50"
                rows={Math.min(4, Math.max(1, input.split('\n').length))}
                disabled={isLoading || isRecording}
              />
              <div className="absolute right-2 bottom-[10px] flex items-center gap-0.5 pl-2">
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  ref={fileInputRef}
                  onChange={handleImageSelect}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isLoading || isRecording || provider === 'deepseek'}
                  className={`p-2 rounded-xl text-gray-400 transition-colors ${
                    provider === 'deepseek'
                      ? 'opacity-30 cursor-not-allowed'
                      : 'hover:text-blue-500 hover:bg-blue-50'
                  }`}
                  title={
                    provider === 'deepseek' ? '图片翻译仅支持 Gemini' : '上传图片翻译'
                  }
                >
                  <ImagePlus size={20} />
                </button>

                {!isRecording ? (
                  <button
                    type="button"
                    onClick={startRecording}
                    disabled={isLoading}
                    className="p-2 rounded-xl text-gray-400 hover:text-blue-500 hover:bg-blue-50 disabled:opacity-50 transition-colors"
                    title="语音输入翻译"
                  >
                    <Mic size={20} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="p-2 rounded-xl text-red-500 bg-red-50 hover:bg-red-100 transition-colors"
                    title="停止录音"
                  >
                    <Square size={20} />
                  </button>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={isLoading ? handleStopTranslation : handleSubmit}
            disabled={!isLoading && ((!input.trim() && !selectedImage) || isRecording)}
            className="shrink-0 w-full md:w-[60px] h-[48px] md:h-[60px] rounded-[16px] disabled:opacity-50 transition-colors flex items-center justify-center border-none cursor-pointer text-white shadow-sm"
            style={{ background: isLoading ? '#ef4444' : '#3b82f6' }}
            title={isLoading ? '点击停止当前翻译' : '发送翻译'}
          >
            {isLoading ? (
              <Square size={20} className="text-white fill-white" />
            ) : (
              <Send size={24} className="text-white" strokeWidth={2.5} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
