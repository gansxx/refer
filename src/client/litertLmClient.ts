import type {
  AISummaryResult,
  Article,
  ArticleTranslation,
  LiteRTBackend,
  LiteRTLMConfig,
  TranslationTargetLang,
} from '../types';

const VALID_CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

export const LITERT_MODEL_BUNDLES: Array<{
  id: string;
  label: string;
  sizeLabel: string;
  recommendedBackend: LiteRTBackend;
  note: string;
}> = [
  {
    id: 'gemma-4-E2B-it.litertlm',
    label: 'Gemma 4 E2B (LiteRT-LM)',
    sizeLabel: '1.6 GB · INT4',
    recommendedBackend: 'GPU',
    note: 'Android 端侧推荐，支持 GPU/NPU 加速与毫秒级文章总结',
  },
  {
    id: 'gemma-3-4b-it.litertlm',
    label: 'Gemma 3 4B IT (LiteRT-LM)',
    sizeLabel: '2.5 GB · INT4',
    recommendedBackend: 'GPU',
    note: '高质量中文长文摘要与多标签分类，适合 8GB+ RAM 旗舰机',
  },
  {
    id: 'gemma-3-1b-it.litertlm',
    label: 'Gemma 3 1B IT (LiteRT-LM)',
    sizeLabel: '580 MB · INT4',
    recommendedBackend: 'CPU',
    note: '超轻量端侧模型，低功耗常驻自动摘要',
  },
];

export const DEFAULT_LITERT_CONFIG: LiteRTLMConfig = {
  preferredEngine: 'gemma',
  cloudModel: 'gemini-4-hydrogen',
  modelBundle: 'gemma-4-E2B-it.litertlm',
  backend: 'GPU',
  runtimeMode: 'android-bridge',
  daemonEndpoint: 'http://127.0.0.1:8088',
  maxTokens: 512,
  autoSummarize: true,
  allowCloudFallback: true,
};

/**
 * Optional Android WebView JavaScriptInterface bridge exposed by a host APK
 * embedding Google AI Edge LiteRT-LM (`com.google.ai.edge.litertlm:litertlm-android`).
 */
export interface AndroidLiteRTLMBridge {
  getRuntimeInfo?: () => string;
  isModelReady?: (modelBundle: string) => boolean;
  summarizeAsync?: (payloadJson: string) => Promise<string>;
  summarizeSync?: (payloadJson: string) => string;
}

declare global {
  interface Window {
    LiteRTLMBridge?: AndroidLiteRTLMBridge;
  }
}

export interface LiteRTProbeStatus {
  available: boolean;
  runtimeLabel: string;
  detectedBridge: boolean;
  models: string[];
  message: string;
}

export function detectAndroidLiteRTBridge(): AndroidLiteRTLMBridge | null {
  if (typeof window !== 'undefined' && window.LiteRTLMBridge) {
    return window.LiteRTLMBridge;
  }
  return null;
}

export async function probeLiteRTLMRuntime(config: LiteRTLMConfig): Promise<LiteRTProbeStatus> {
  const bridge = detectAndroidLiteRTBridge();

  if (config.runtimeMode === 'android-bridge') {
    if (bridge) {
      let infoText = `Android Native LiteRT-LM (${config.backend})`;
      try {
        if (bridge.getRuntimeInfo) {
          infoText = bridge.getRuntimeInfo();
        }
      } catch {
        // Keep default info label
      }
      const ready = bridge.isModelReady ? bridge.isModelReady(config.modelBundle) : true;
      return {
        available: ready,
        runtimeLabel: `LiteRT-LM · ${config.backend}`,
        detectedBridge: true,
        models: [config.modelBundle],
        message: ready
          ? `已连接 Android 原生 LiteRT-LM 引擎（${infoText}），模型 ${config.modelBundle} 就绪。`
          : `已检测到 LiteRT-LM 桥接，但设备尚未加载 ${config.modelBundle} 模型包。`,
      };
    }

    return {
      available: false,
      runtimeLabel: `LiteRT-LM (${config.backend})`,
      detectedBridge: false,
      models: [],
      message:
        '当前运行在标准 Web 浏览器环境，未检测到 Android WebView 原生 LiteRT-LM Bridge（window.LiteRTLMBridge）。可将运行模式切换为「本地 LiteRT-LM HTTP 守护进程」，或在已开启「云端回退」时自动由服务端 Gemini 接管摘要。',
    };
  }

  // Local LiteRT-LM HTTP Daemon mode (e.g. `litert-lm serve --port 8088` or Android Termux / desktop local runtime)
  const base = config.daemonEndpoint.replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/v1/models`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return {
        available: false,
        runtimeLabel: `LiteRT-LM Daemon (${config.backend})`,
        detectedBridge: false,
        models: [],
        message: `本地 LiteRT-LM 服务返回 HTTP ${res.status}，请确认已开启跨域并加载 .litertlm 模型包。`,
      };
    }
    const json = await res.json();
    const models: string[] = Array.isArray(json?.data)
      ? json.data.map((m: { id?: string }) => String(m.id ?? '')).filter(Boolean)
      : [config.modelBundle];
    return {
      available: true,
      runtimeLabel: `LiteRT-LM Daemon (${config.backend})`,
      detectedBridge: false,
      models,
      message: `已连接本地 LiteRT-LM 推理守护进程，检测到 ${models.length} 个端侧模型。`,
    };
  } catch {
    return {
      available: false,
      runtimeLabel: `LiteRT-LM Daemon (${config.backend})`,
      detectedBridge: false,
      models: [],
      message: `未检测到本地 LiteRT-LM 守护进程（${base}）。启动本地 LiteRT-LM 服务后即可纯离线运行 Gemma，当前${config.allowCloudFallback ? '将自动回退至云端 Gemini' : '已禁用云端回退'}。`,
    };
  }
}

function buildLiteRTSummaryPrompt(article: Article): string {
  return `你是 Android 端侧资深中文资讯编辑。请阅读以下文章并严格仅返回一个 JSON 对象（不要输出 Markdown 代码块）：
{
  "summary": "70-140字中文核心摘要",
  "keyPoints": ["核心要点1", "核心要点2", "核心要点3"],
  "category": "从 ${VALID_CATEGORIES.join(' / ')} 中选一个",
  "tags": ["标签1", "标签2", "标签3"],
  "qualityScore": 86,
  "sentiment": "客观深度"
}

标题：${article.title}
来源：${article.sourceName}
正文：${(article.content || article.excerpt).slice(0, 3800)}`;
}

function parseLiteRTJsonOutput(
  rawText: string,
  article: Article,
  config: LiteRTLMConfig,
): AISummaryResult {
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('LiteRT-LM 本地 Gemma 未返回有效 JSON 结构，请检查模型配置。');
  }
  const parsed = JSON.parse(jsonMatch[0]);
  return {
    summary: String(parsed.summary ?? '').trim() || rawText.slice(0, 180),
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 5).map(String) : [],
    category: VALID_CATEGORIES.includes(parsed.category) ? parsed.category : article.category,
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 5).map(String) : article.tags,
    qualityScore: Math.max(50, Math.min(99, Number(parsed.qualityScore) || 84)),
    sentiment: ['客观深度', '前瞻洞察', '实战工程', '行业评论'].includes(parsed.sentiment)
      ? parsed.sentiment
      : '客观深度',
    engineUsed: 'gemma',
    modelName: config.modelBundle,
    runtimeLabel: `LiteRT-LM (${config.backend})`,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Executes real local Gemma inference via Google AI Edge LiteRT-LM
 * (Android WebView JS Bridge or local LiteRT-LM OpenAI-compatible HTTP daemon).
 * Never fabricates fake local responses when the runtime is unavailable.
 */
export async function summarizeWithLiteRTLM(
  article: Article,
  config: LiteRTLMConfig,
): Promise<AISummaryResult> {
  const prompt = buildLiteRTSummaryPrompt(article);

  if (config.runtimeMode === 'android-bridge') {
    const bridge = detectAndroidLiteRTBridge();
    if (!bridge) {
      throw new Error(
        'LITERT_UNAVAILABLE: 未检测到 Android 原生 LiteRT-LM 推理桥接（window.LiteRTLMBridge）。',
      );
    }
    const payload = JSON.stringify({
      modelBundle: config.modelBundle,
      backend: config.backend,
      maxTokens: config.maxTokens,
      prompt,
    });
    const rawText = bridge.summarizeAsync
      ? await bridge.summarizeAsync(payload)
      : bridge.summarizeSync
        ? bridge.summarizeSync(payload)
        : '';
    if (!rawText) {
      throw new Error('Android LiteRT-LM 桥接未返回推理结果。');
    }
    return parseLiteRTJsonOutput(rawText, article, config);
  }

  const base = config.daemonEndpoint.replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model: config.modelBundle,
        max_tokens: config.maxTokens,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) {
      throw new Error(`本地 LiteRT-LM 服务返回 HTTP ${res.status}`);
    }
    const data = await res.json();
    const rawText = data?.choices?.[0]?.message?.content ?? data?.response ?? '';
    return parseLiteRTJsonOutput(String(rawText), article, config);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('HTTP') || msg.includes('JSON')) {
      throw new Error(msg);
    }
    throw new Error(
      `LITERT_UNAVAILABLE: 无法连接本地 LiteRT-LM 推理守护进程（${config.daemonEndpoint}）。`,
    );
  }
}

/**
 * Executes local Gemma paragraph-aligned translation via LiteRT-LM runtime.
 */
export async function translateWithLiteRTLM(
  article: Article,
  targetLang: TranslationTargetLang,
  config: LiteRTLMConfig,
): Promise<ArticleTranslation> {
  const paragraphs = (article.content || article.excerpt)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 20);

  const langLabel =
    targetLang === 'zh-CN' ? '简体中文' : targetLang === 'ja' ? '日本語' : 'English';
  const prompt = `你是 Android 端侧专业技术翻译助手。请将以下文章标题与每个段落逐段翻译为 ${langLabel}，仅返回 JSON 对象（不要输出 Markdown 代码块）：
{
  "translatedTitle": "翻译后的标题",
  "translatedParagraphs": ["第1段译文", "第2段译文"]
}

原标题：${article.title}
原文段落（共 ${paragraphs.length} 段）：
${paragraphs.map((p, i) => `[${i + 1}] ${p.slice(0, 800)}`).join('\n\n')}`;

  let rawText = '';
  if (config.runtimeMode === 'android-bridge') {
    const bridge = detectAndroidLiteRTBridge();
    if (!bridge) {
      throw new Error(
        'LITERT_UNAVAILABLE: 未检测到 Android 原生 LiteRT-LM 推理桥接（window.LiteRTLMBridge）。',
      );
    }
    const payload = JSON.stringify({
      modelBundle: config.modelBundle,
      backend: config.backend,
      maxTokens: Math.max(config.maxTokens, 1024),
      prompt,
    });
    rawText = bridge.summarizeAsync
      ? await bridge.summarizeAsync(payload)
      : bridge.summarizeSync
        ? bridge.summarizeSync(payload)
        : '';
  } else {
    const base = config.daemonEndpoint.replace(/\/+$/, '');
    try {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: config.modelBundle,
          max_tokens: Math.max(config.maxTokens, 1024),
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) {
        throw new Error(`本地 LiteRT-LM 服务返回 HTTP ${res.status}`);
      }
      const data = await res.json();
      rawText = String(data?.choices?.[0]?.message?.content ?? data?.response ?? '');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('HTTP')) throw new Error(msg);
      throw new Error(
        `LITERT_UNAVAILABLE: 无法连接本地 LiteRT-LM 推理守护进程（${config.daemonEndpoint}）。`,
      );
    }
  }

  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('LiteRT-LM 本地 Gemma 未返回有效翻译 JSON 结构。');
  }
  const parsed = JSON.parse(jsonMatch[0]);
  return {
    targetLang,
    translatedTitle: String(parsed.translatedTitle || article.title).trim(),
    translatedParagraphs: Array.isArray(parsed.translatedParagraphs)
      ? parsed.translatedParagraphs.map((s: unknown) => String(s ?? '').trim())
      : paragraphs,
    engineUsed: 'gemma',
    modelName: config.modelBundle,
    runtimeLabel: `LiteRT-LM (${config.backend})`,
    translatedAt: new Date().toISOString(),
  };
}

export const ANDROID_LITERT_KOTLIN_SNIPPET = `// build.gradle.kts (Android 客户端依赖)
implementation("com.google.ai.edge.litertlm:litertlm-android:0.9.0-alpha02")

// WebView JavascriptInterface 暴露 window.LiteRTLMBridge 给前端客户端
class LiteRTLMWebBridge(private val context: Context) {
  private val engine by lazy {
    Engine(
      EngineConfig(
        modelPath = File(context.filesDir, "gemma-4-E2B-it.litertlm").absolutePath,
        backend = Backend.GPU(), // 可切换 Backend.CPU() / NPU
        cacheDir = context.cacheDir.absolutePath
      )
    ).apply { initialize() }
  }

  @JavascriptInterface
  fun summarizeSync(payloadJson: String): String {
    val req = JSONObject(payloadJson)
    val conversation = engine.createConversation()
    val sb = StringBuilder()
    conversation.sendMessage(Message.of(req.getString("prompt"))).let { sb.append(it.toString()) }
    return sb.toString()
  }
}`;
