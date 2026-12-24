/**
 * Cloud Gemini REST client for Cloudflare Workers (no Node SDK dependency).
 */
import type { ArticleTranslation, GeminiSummaryModel, TranslationTargetLang } from '../../src/types.ts';

const CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

function requireApiKey(apiKey?: string): string {
  const key = (apiKey || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error('服务端未配置 GEMINI_API_KEY，请在 Cloudflare Worker Secret 中配置后重试。');
  }
  return key;
}

async function callGeminiGenerateContent(
  apiKey: string,
  model: string,
  body: Record<string, unknown>,
): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(json.error?.message || `Gemini API 请求失败 (HTTP ${res.status})`);
  }
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  return text.trim();
}

export async function summarizeWithGeminiRest(
  apiKey: string | undefined,
  input: {
    title: string;
    content: string;
    sourceName?: string;
    model: GeminiSummaryModel;
  },
) {
  const key = requireApiKey(apiKey);
  const candidates: GeminiSummaryModel[] = [
    input.model,
    'gemini-2.5-flash' as GeminiSummaryModel,
    'gemini-2.0-flash' as GeminiSummaryModel,
  ].filter((m, idx, arr) => arr.indexOf(m) === idx);

  let raw = '';
  let usedModel: string = input.model;
  let lastErr: unknown;
  for (const candidate of candidates) {
    try {
      raw = await callGeminiGenerateContent(key, candidate, {
        systemInstruction: {
          parts: [
            {
              text: `你是资深科技与商业资讯编辑。请严格输出 JSON 对象：
- summary: 80-160字中文核心摘要
- keyPoints: 3-4条精炼要点数组
- category: 从「${CATEGORIES.join('、')}」中选择一个
- tags: 3-4个简短主题标签数组
- qualityScore: 60-98整数
- sentiment: 从「客观深度」「前瞻洞察」「实战工程」「行业评论」中选一个`,
            },
          ],
        },
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `来源：${input.sourceName || '未知'}\n标题：${input.title}\n正文：${input.content.slice(0, 12000)}`,
              },
            ],
          },
        ],
        generationConfig: { responseMimeType: 'application/json' },
      });
      usedModel = candidate;
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;

  const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
  return {
    summary: String(parsed.summary ?? ''),
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 6).map(String) : [],
    category: CATEGORIES.includes(String(parsed.category)) ? String(parsed.category) : '行业观察',
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6).map(String) : [],
    qualityScore: Math.max(50, Math.min(99, Number(parsed.qualityScore) || 82)),
    sentiment: (['客观深度', '前瞻洞察', '实战工程', '行业评论'].includes(String(parsed.sentiment))
      ? String(parsed.sentiment)
      : '客观深度') as '客观深度' | '前瞻洞察' | '实战工程' | '行业评论',
    engineUsed: 'gemini' as const,
    modelName: usedModel,
    runtimeLabel: `Cloud Gemini (${usedModel})`,
    generatedAt: new Date().toISOString(),
  };
}

export async function translateWithGeminiRest(
  apiKey: string | undefined,
  input: {
    title: string;
    paragraphs: string[];
    targetLang: TranslationTargetLang;
    model: GeminiSummaryModel;
  },
): Promise<ArticleTranslation> {
  const key = requireApiKey(apiKey);
  const langNames: Record<TranslationTargetLang, string> = {
    'zh-CN': '简体中文',
    en: 'English',
    ja: '日本語',
  };
  const numbered = input.paragraphs.map((p, i) => `[${i + 1}] ${p}`).join('\n\n');
  const raw = await callGeminiGenerateContent(key, input.model, {
    systemInstruction: {
      parts: [
        {
          text: `请将标题与编号段落翻译为${langNames[input.targetLang]}，严格返回 JSON：{ "translatedTitle": string, "translatedParagraphs": string[] }（数组长度等于 ${input.paragraphs.length}，去掉编号前缀）。`,
        },
      ],
    },
    contents: [{ role: 'user', parts: [{ text: `原标题：${input.title}\n\n${numbered}` }] }],
    generationConfig: { responseMimeType: 'application/json' },
  });
  const parsed = JSON.parse(raw || '{}') as {
    translatedTitle?: string;
    translatedParagraphs?: string[];
  };
  return {
    targetLang: input.targetLang,
    translatedTitle: String(parsed.translatedTitle || input.title).trim(),
    translatedParagraphs: Array.isArray(parsed.translatedParagraphs)
      ? parsed.translatedParagraphs.map((s) => String(s ?? '').trim())
      : [String(parsed.translatedTitle || '')],
    engineUsed: 'gemini',
    modelName: input.model,
    runtimeLabel: `Cloud Gemini (${input.model})`,
    translatedAt: new Date().toISOString(),
  };
}

export async function chatWithGeminiRest(
  apiKey: string | undefined,
  input: {
    messages: Array<{ role: 'user' | 'model'; content: string }>;
    model: string;
    systemInstruction: string;
  },
): Promise<{ reply: string; model: string; timestamp: string }> {
  const key = requireApiKey(apiKey);
  const raw = await callGeminiGenerateContent(key, input.model, {
    systemInstruction: { parts: [{ text: input.systemInstruction }] },
    contents: input.messages.map((m) => ({
      role: m.role,
      parts: [{ text: m.content.slice(0, 4000) }],
    })),
  });
  return {
    reply: raw || '模型未返回文本内容，请重试。',
    model: input.model,
    timestamp: new Date().toISOString(),
  };
}

export async function analyzeImageWithGeminiRest(
  apiKey: string | undefined,
  input: {
    imageBase64: string;
    mimeType: string;
    prompt: string;
  },
) {
  const key = requireApiKey(apiKey);
  const model = 'gemini-4-neon';
  const raw = await callGeminiGenerateContent(key, model, {
    systemInstruction: {
      parts: [
        {
          text: `你是专业多模态图文分析师，请严格按 JSON 返回：title, category(从 ${CATEGORIES.join('、')} 选一), tags(数组), summary, keyInsights(数组), detailedAnalysis。`,
        },
      ],
    },
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: input.mimeType, data: input.imageBase64 } },
          { text: input.prompt },
        ],
      },
    ],
    generationConfig: { responseMimeType: 'application/json' },
  });
  const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
  return {
    title: String(parsed.title ?? '图文解析报告'),
    category: CATEGORIES.includes(String(parsed.category)) ? String(parsed.category) : '行业观察',
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6).map(String) : [],
    summary: String(parsed.summary ?? ''),
    keyInsights: Array.isArray(parsed.keyInsights) ? parsed.keyInsights.slice(0, 6).map(String) : [],
    detailedAnalysis: String(parsed.detailedAnalysis ?? ''),
    model,
    createdAt: new Date().toISOString(),
  };
}
