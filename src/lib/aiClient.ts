import type {
  AISummaryResult,
  Article,
  GeminiChatModel,
  GemmaConfig,
  SourceType,
} from '../types';

const VALID_CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

export interface FetchedFeedPayload {
  feedTitle: string;
  feedDescription: string;
  inferredSourceType: SourceType;
  items: Array<{
    title: string;
    url: string;
    author: string;
    publishedAt: string;
    excerpt: string;
    content: string;
    tags: string[];
  }>;
}

export async function fetchExternalFeed(url: string): Promise<FetchedFeedPayload> {
  const res = await fetch('/api/feeds/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || '拉取订阅源失败');
  }
  return data as FetchedFeedPayload;
}

export async function summarizeWithGemini(
  article: Article,
  deepMode = false,
): Promise<AISummaryResult> {
  const res = await fetch('/api/gemini/summarize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: article.title,
      content: article.content || article.excerpt,
      sourceName: article.sourceName,
      sourceType: article.sourceType,
      deepMode,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gemini 总结失败');
  }
  return data as AISummaryResult;
}

/**
 * Direct browser call to user's local Gemma server (Ollama or OpenAI-compatible LM Studio / llama.cpp).
 * Never fakes outputs when local server is offline—returns actionable connection error instead.
 */
export async function testLocalGemmaConnection(config: GemmaConfig): Promise<{
  ok: boolean;
  models: string[];
  message: string;
}> {
  const base = config.endpoint.replace(/\/+$/, '');
  try {
    const url = config.apiFormat === 'ollama' ? `${base}/api/tags` : `${base}/v1/models`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) {
      return {
        ok: false,
        models: [],
        message: `本地端点返回 HTTP ${res.status}，请确认服务已启动且允许跨域。`,
      };
    }
    const json = await res.json();
    const models: string[] =
      config.apiFormat === 'ollama'
        ? (json.models ?? []).map((m: { name?: string }) => String(m.name ?? '')).filter(Boolean)
        : (json.data ?? []).map((m: { id?: string }) => String(m.id ?? '')).filter(Boolean);
    return {
      ok: true,
      models,
      message: models.length > 0 ? `已连接本地服务，检测到 ${models.length} 个可用模型` : '已连接本地服务',
    };
  } catch {
    return {
      ok: false,
      models: [],
      message:
        '无法连接到本地 Gemma 服务。请在本地终端运行 OLLAMA_ORIGINS="*" ollama serve，并拉取 gemma3:4b（或切换至云端 Gemini 引擎）。',
    };
  }
}

export async function summarizeWithLocalGemma(
  article: Article,
  config: GemmaConfig,
): Promise<AISummaryResult> {
  const base = config.endpoint.replace(/\/+$/, '');
  const prompt = `你是资深中文资讯编辑。请阅读以下文章并严格仅返回一个 JSON 对象（不要包含 Markdown 代码块），字段如下：
{
  "summary": "80-150字中文核心摘要",
  "keyPoints": ["要点1", "要点2", "要点3"],
  "category": "从 ${VALID_CATEGORIES.join(' / ')} 中选一个",
  "tags": ["标签1", "标签2", "标签3"],
  "qualityScore": 85,
  "sentiment": "客观深度"
}

标题：${article.title}
来源：${article.sourceName}
正文：${(article.content || article.excerpt).slice(0, 4500)}`;

  let rawText = '';
  try {
    if (config.apiFormat === 'ollama') {
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: config.model,
          stream: false,
          format: 'json',
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`本地 Ollama 返回 HTTP ${res.status} ${errText.slice(0, 120)}`);
      }
      const data = await res.json();
      rawText = data?.message?.content ?? '';
    } else {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (!res.ok) {
        throw new Error(`本地 OpenAI 兼容服务返回 HTTP ${res.status}`);
      }
      const data = await res.json();
      rawText = data?.choices?.[0]?.message?.content ?? '';
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : '';
    if (detail.includes('HTTP')) {
      throw new Error(detail);
    }
    throw new Error(
      `无法连接本地 Gemma 服务（${config.endpoint}）。请确认已开启 OLLAMA_ORIGINS="*" ollama serve 且已安装 ${config.model}，或一键切换至云端 Gemini。`,
    );
  }

  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error('本地 Gemma 未返回有效 JSON 结构，请确认模型已加载或切换至 Gemini。');
  }
  const parsed = JSON.parse(jsonMatch[0]);
  return {
    summary: String(parsed.summary ?? '').trim() || rawText.slice(0, 200),
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 5).map(String) : [],
    category: VALID_CATEGORIES.includes(parsed.category) ? parsed.category : article.category,
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 5).map(String) : article.tags,
    qualityScore: Math.max(50, Math.min(99, Number(parsed.qualityScore) || 82)),
    sentiment: ['客观深度', '前瞻洞察', '实战工程', '行业评论'].includes(parsed.sentiment)
      ? parsed.sentiment
      : '客观深度',
    engineUsed: 'gemma',
    modelName: config.model,
    generatedAt: new Date().toISOString(),
  };
}

export async function sendGeminiChatMessage(params: {
  messages: Array<{ role: 'user' | 'model'; content: string }>;
  model?: GeminiChatModel;
  userId?: string;
  articleContext?: Article | null;
}): Promise<{ reply: string; model: GeminiChatModel; timestamp: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.userId) {
    headers['X-User-Id'] = params.userId;
  }
  const res = await fetch('/api/gemini/chat', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      messages: params.messages,
      ...(params.model ? { model: params.model } : {}),
      ...(params.userId ? { userId: params.userId } : {}),
      articleContext: params.articleContext
        ? {
            title: params.articleContext.title,
            sourceName: params.articleContext.sourceName,
            category: params.articleContext.category,
            summary: params.articleContext.aiSummary?.summary ?? params.articleContext.excerpt,
            content: params.articleContext.content,
          }
        : undefined,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gemini 对话请求失败');
  }
  return data;
}

export async function streamGeminiChatMessage(params: {
  messages: Array<{ role: 'user' | 'model'; content: string }>;
  model?: GeminiChatModel;
  userId?: string;
  articleContext?: Article | null;
  signal?: AbortSignal;
  onMeta?: (meta: { model: GeminiChatModel }) => void;
  onDelta: (chunk: string) => void;
  onDone?: (payload: { reply: string; model: GeminiChatModel; timestamp: string }) => void;
}): Promise<{ reply: string; model: GeminiChatModel; timestamp: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (params.userId) {
    headers['X-User-Id'] = params.userId;
  }

  const res = await fetch('/api/gemini/chat/stream', {
    method: 'POST',
    headers,
    signal: params.signal,
    body: JSON.stringify({
      messages: params.messages,
      ...(params.model ? { model: params.model } : {}),
      ...(params.userId ? { userId: params.userId } : {}),
      articleContext: params.articleContext
        ? {
            title: params.articleContext.title,
            sourceName: params.articleContext.sourceName,
            category: params.articleContext.category,
            summary: params.articleContext.aiSummary?.summary ?? params.articleContext.excerpt,
            content: params.articleContext.content,
          }
        : undefined,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: string }).error || `Gemini 流式对话请求失败 (HTTP ${res.status})`,
    );
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error('当前浏览器不支持流式响应读取。');
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let accumulated = '';
  let resolvedModel: GeminiChatModel = params.model ?? 'gemini-4-hydrogen';
  let resolvedTimestamp = new Date().toISOString();

  const handleSseBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payloadStr = dataLines.join('\n').trim();
    if (!payloadStr || payloadStr === '[DONE]') return;

    let parsed: {
      type?: string;
      model?: GeminiChatModel;
      text?: string;
      reply?: string;
      timestamp?: string;
      error?: string;
    };
    try {
      parsed = JSON.parse(payloadStr);
    } catch {
      return;
    }

    if (parsed.type === 'meta' && parsed.model) {
      resolvedModel = parsed.model;
      params.onMeta?.({ model: parsed.model });
    } else if (parsed.type === 'delta' && typeof parsed.text === 'string') {
      accumulated += parsed.text;
      params.onDelta(parsed.text);
    } else if (parsed.type === 'done') {
      if (parsed.model) resolvedModel = parsed.model;
      if (parsed.timestamp) resolvedTimestamp = parsed.timestamp;
      if (typeof parsed.reply === 'string' && parsed.reply.length > accumulated.length) {
        const missing = parsed.reply.slice(accumulated.length);
        accumulated = parsed.reply;
        if (missing) params.onDelta(missing);
      }
      params.onDone?.({
        reply: accumulated,
        model: resolvedModel,
        timestamp: resolvedTimestamp,
      });
    } else if (parsed.type === 'error') {
      throw new Error(parsed.error || '流式对话生成中断，请稍后重试。');
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        if (block.trim()) {
          handleSseBlock(block);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      handleSseBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }

  return {
    reply: accumulated,
    model: resolvedModel,
    timestamp: resolvedTimestamp,
  };
}

export async function analyzeImageWithGemini(params: {
  imageBase64: string;
  mimeType: string;
  prompt: string;
}): Promise<{
  title: string;
  category: string;
  tags: string[];
  summary: string;
  keyInsights: string[];
  detailedAnalysis: string;
  model: string;
  createdAt: string;
}> {
  const res = await fetch('/api/gemini/analyze-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || '图片解析失败');
  }
  return data;
}
