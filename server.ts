import 'dotenv/config';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { inferSourceType, isSafeExternalUrl, parseFeedXml } from './src/lib/feedParser.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_CHAT_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
]);
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('服务端未检测到 GEMINI_API_KEY，请在 AI Studio Settings > Secrets 中配置 API Key。');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isPrivateIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower === '::' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      lower.startsWith('::ffff:169.254.')
    );
  }
  return true;
}

async function fetchSafeExternalFeed(initialUrl: string): Promise<string> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 3; hop++) {
    const check = isSafeExternalUrl(currentUrl);
    if (!check.safe) {
      throw new Error(check.reason ?? '订阅源地址未通过安全校验。');
    }

    const parsed = new URL(currentUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (!net.isIP(host)) {
      const resolved = await dns.lookup(host, { all: true });
      if (resolved.length === 0 || resolved.some((entry) => isPrivateIpAddress(entry.address))) {
        throw new Error('目标域名解析到了受限的内网或保留地址，已拒绝请求。');
      }
    } else if (isPrivateIpAddress(host)) {
      throw new Error('目标 IP 为私有或保留地址，已拒绝请求。');
    }

    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': 'FolioStream-Reader/1.0 (+https://ai.studio)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`订阅源返回重定向（${res.status}），但缺少目标地址。`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`拉取订阅源失败（HTTP ${res.status}）。请确认该地址提供有效的 RSS 或 Atom 订阅。`);
    }

    const text = await res.text();
    if (text.length > 2_500_000) {
      return text.slice(0, 2_500_000);
    }
    return text;
  }

  throw new Error('订阅源重定向次数过多，已停止抓取。');
}

function formatApiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API Key 无效或权限不足，请在 Settings > Secrets 面板检查您的 API Key。',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: '当前 API 配额已达上限（429）。如需使用高级模型，请在 Settings > Secrets 选择已启用计费的 API Key。',
    };
  }
  return { status: 500, message: raw || '服务请求失败，请稍后重试。' };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, geminiConfigured: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. Fetch & Parse RSS / Blog / Social feed
  app.post('/api/feeds/fetch', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: '请输入有效的订阅源 URL。' });
        return;
      }

      const xml = await fetchSafeExternalFeed(url);
      const parsed = parseFeedXml(xml, url);
      if (parsed.items.length === 0) {
        res.status(422).json({
          error: '未能从该地址解析出 RSS / Atom 文章条目。提示：博客或社交媒体请填入对应的 /feed、/rss.xml 或 Reddit 的 /.rss 地址。',
        });
        return;
      }

      res.json({
        feedTitle: parsed.feedTitle,
        feedDescription: parsed.feedDescription,
        inferredSourceType: inferSourceType(url),
        items: parsed.items,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '抓取订阅源时发生错误。';
      res.status(400).json({ error: msg });
    }
  });

  // 2. Summarize & Classify Article with Gemini
  app.post('/api/gemini/summarize', async (req, res) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 300) : '';
      const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 12000) : '';
      const sourceName = typeof req.body?.sourceName === 'string' ? req.body.sourceName.trim().slice(0, 100) : '';
      const deepMode = Boolean(req.body?.deepMode);

      if (!title || !content) {
        res.status(400).json({ error: '缺少文章标题或正文内容，无法生成总结。' });
        return;
      }

      const ai = getGeminiClient();
      const modelName = deepMode ? 'gemini-4-neon' : 'gemini-4-hydrogen';

      const response = await ai.models.generateContent({
        model: modelName,
        contents: `请对以下文章进行中文专业摘要、核心要点提炼与自动分类。\n来源：${sourceName || '未知'}\n标题：${title}\n正文：${content}`,
        config: {
          systemInstruction: `你是资深科技与商业资讯编辑。请严格输出结构化 JSON：
- summary: 80-160字的中文核心摘要，客观精准，直击核心结论。
- keyPoints: 3到4条精炼要点（每条不超过45字）。
- category: 从以下类别中选择最贴切的一个：${CATEGORIES.join('、')}。
- tags: 3到4个简短主题标签（2-8字）。
- qualityScore: 60到98之间的整数，评估文章信息密度与深度价值。
- sentiment: 从「客观深度」「前瞻洞察」「实战工程」「行业评论」中选一个。`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              keyPoints: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              category: { type: Type.STRING },
              tags: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              qualityScore: { type: Type.INTEGER },
              sentiment: { type: Type.STRING },
            },
            required: ['summary', 'keyPoints', 'category', 'tags', 'qualityScore', 'sentiment'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        summary: String(parsed.summary ?? ''),
        keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 6).map(String) : [],
        category: CATEGORIES.includes(parsed.category) ? parsed.category : '行业观察',
        tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6).map(String) : [],
        qualityScore: Math.max(50, Math.min(99, Number(parsed.qualityScore) || 82)),
        sentiment: ['客观深度', '前瞻洞察', '实战工程', '行业评论'].includes(parsed.sentiment)
          ? parsed.sentiment
          : '客观深度',
        engineUsed: 'gemini',
        modelName,
        generatedAt: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 3. Multi-Turn Gemini Chatbot
  app.post('/api/gemini/chat', async (req, res) => {
    try {
      const requestedModel = typeof req.body?.model === 'string' ? req.body.model : 'gemini-4-hydrogen';
      const model = ALLOWED_CHAT_MODELS.has(requestedModel) ? requestedModel : 'gemini-4-hydrogen';
      const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
      const articleContext = req.body?.articleContext;

      const validMessages = rawMessages
        .filter(
          (m: unknown): m is { role: 'user' | 'model'; content: string } =>
            typeof m === 'object' &&
            m !== null &&
            ((m as { role?: string }).role === 'user' || (m as { role?: string }).role === 'model') &&
            typeof (m as { content?: string }).content === 'string' &&
            (m as { content: string }).content.trim().length > 0,
        )
        .slice(-20);

      if (validMessages.length === 0 || validMessages[validMessages.length - 1].role !== 'user') {
        res.status(400).json({ error: '请输入对话内容。' });
        return;
      }

      const contextSection =
        articleContext && typeof articleContext.title === 'string'
          ? `\n\n【当前聚焦研读文章上下文】\n标题：${String(articleContext.title).slice(0, 200)}\n来源：${String(articleContext.sourceName ?? '').slice(0, 80)}\n分类：${String(articleContext.category ?? '').slice(0, 40)}\n摘要：${String(articleContext.summary ?? '').slice(0, 800)}\n正文节选：${String(articleContext.content ?? '').slice(0, 4000)}`
          : '';

      const systemInstruction =
        `你是「墨流 FolioStream」的专业资讯研读与知识分析助手。你的职责是帮助用户深度剖析订阅文章、交叉比对行业观点、解读技术架构与推荐算法原理，并用清晰、凝练、结构化的中文作答（如有需要可保留专业英文术语）。回答务必直接、客观，避免空泛寒暄。${contextSection}`;

      const ai = getGeminiClient();
      const history = validMessages.slice(0, -1).map((m: { role: 'user' | 'model'; content: string }) => ({
        role: m.role,
        parts: [{ text: m.content.slice(0, 4000) }],
      }));
      const latestMessage = validMessages[validMessages.length - 1].content.slice(0, 4000);

      const chat = ai.chats.create({
        model,
        history,
        config: {
          systemInstruction,
        },
      });

      const response = await chat.sendMessage({ message: latestMessage });
      res.json({
        reply: (response.text ?? '').trim() || '模型未返回文本内容，请重试。',
        model,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // 4. Image Analysis using gemini-4-neon (mandated model)
  app.post('/api/gemini/analyze-image', async (req, res) => {
    try {
      const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
      const prompt =
        typeof req.body?.prompt === 'string' && req.body.prompt.trim().length > 0
          ? req.body.prompt.trim().slice(0, 1000)
          : '请全面解析这张图片的核心信息、图表数据或文字内容，并给出结构化摘要与分类标签。';

      if (!imageBase64 || !ALLOWED_IMAGE_MIMES.has(mimeType)) {
        res.status(400).json({ error: '请上传有效的 PNG、JPEG、WebP 或 GIF 图片。' });
        return;
      }

      if (imageBase64.length > 10 * 1024 * 1024) {
        res.status(413).json({ error: '图片体积过大，请上传小于 7MB 的图片。' });
        return;
      }

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-neon',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: imageBase64,
              },
            },
            {
              text: prompt,
            },
          ],
        },
        config: {
          systemInstruction: `你是专业的多模态图文与数据情报分析师。请仔细观察用户上传的图片并严格按 JSON Schema 返回中文分析结果：
- title: 简明标题（10-28字）
- category: 从「${CATEGORIES.join('、')}」中选择最贴切的一个
- tags: 3到5个关键词标签
- summary: 80-150字的整体内容概述
- keyInsights: 3到5条关键观察、数据要点或识别出的核心文字信息
- detailedAnalysis: 200-500字的深度解读与上下文延伸分析`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              category: { type: Type.STRING },
              tags: { type: Type.ARRAY, items: { type: Type.STRING } },
              summary: { type: Type.STRING },
              keyInsights: { type: Type.ARRAY, items: { type: Type.STRING } },
              detailedAnalysis: { type: Type.STRING },
            },
            required: ['title', 'category', 'tags', 'summary', 'keyInsights', 'detailedAnalysis'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        title: String(parsed.title ?? '图文解析报告'),
        category: CATEGORIES.includes(parsed.category) ? parsed.category : '行业观察',
        tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6).map(String) : [],
        summary: String(parsed.summary ?? ''),
        keyInsights: Array.isArray(parsed.keyInsights) ? parsed.keyInsights.slice(0, 6).map(String) : [],
        detailedAnalysis: String(parsed.detailedAnalysis ?? ''),
        model: 'gemini-4-neon',
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FolioStream server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start FolioStream server:', err);
  process.exit(1);
});
