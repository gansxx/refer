import 'dotenv/config';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import {
  computeIncrementalNewItems,
  discoverFeedLinksInHtml,
  extractHtmlListingCandidates,
  extractReadableArticleContent,
  inferSourceType,
  isSafeExternalUrl,
  parseFeedXml,
  resolveSocialOrVideoFeedUrl,
} from './src/lib/feedParser.ts';
import { DEFAULT_ADMIN_USER_ID, paginateList, ServerAdminStore } from './server/adminStore.ts';
import { computeDelayUntilNextRunMs } from './server/schedulerPolicy.ts';
import {
  authenticateRequest,
  getCfAuthEnvFromProcess,
  isLocalTestKeyEnabled,
  verifyCfAuthAccessToken,
  verifyLocalTestKey,
  type VerifiedIdentity,
} from './server/cfAuth.ts';
import {
  DEFAULT_SURVEY_APP_ID,
  fetchActiveSurveysFromPostHog,
  forwardEventsToPostHog,
  getPostHogEnvFromProcess,
  normalizeAnalyticsBatch,
  normalizeSurveySubmission,
  submitSurveyResponseToPostHog,
} from './server/posthogClient.ts';
import { classifyApiTrafficCategory, ServerTrafficTracker } from './server/trafficTracker.ts';
import type { ManagedUser } from './src/types.ts';
import type {
  Article,
  ArticleTranslation,
  DynamicScraperRecipe,
  FetchMode,
  GeminiSummaryModel,
  InteractionType,
  SubscriptionSource,
  TranslationTargetLang,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_CHAT_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
]);
const ALLOWED_SUMMARY_MODELS = new Set<GeminiSummaryModel>([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-3.5-flash-lite',
]);
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ALLOWED_INTERACTIONS = new Set<InteractionType>([
  'view',
  'summarize',
  'bookmark',
  'like',
  'dismiss',
]);
const CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

const adminStore = new ServerAdminStore();
const trafficTracker = new ServerTrafficTracker();
let schedulerTimer: NodeJS.Timeout | null = null;
let isSchedulerRunning = false;
let lastClientRefreshAtMs = 0;
const rateLimitedModelUntil = new Map<string, number>();

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      '服务端未检测到有效的 GEMINI_API_KEY，请在 AI Studio Settings > Secrets 中配置 API Key。',
    );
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

async function fetchSafeExternalDocument(
  initialUrl: string,
  acceptHeader = 'application/rss+xml, application/atom+xml, application/xml, text/html, text/xml;q=0.9, */*;q=0.5',
): Promise<{ text: string; contentType: string; finalUrl: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 3; hop++) {
    const check = isSafeExternalUrl(currentUrl);
    if (!check.safe) {
      throw new Error(check.reason ?? '目标地址未通过安全校验。');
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
        'User-Agent': 'Mozilla/5.0 (compatible; FolioStream-Reader/2.5; +https://ai.studio)',
        Accept: acceptHeader,
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`目标地址返回重定向（${res.status}），但缺少跳转链接。`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`拉取目标页面失败（HTTP ${res.status}），站点可能存在反爬限制或需要登录。`);
    }

    const text = await res.text();
    const cappedText = text.length > 2_500_000 ? text.slice(0, 2_500_000) : text;
    const contentType = res.headers.get('content-type') || '';
    const isFeedDoc =
      acceptHeader.includes('rss') ||
      acceptHeader.includes('xml') ||
      contentType.includes('xml') ||
      contentType.includes('rss') ||
      contentType.includes('atom');
    trafficTracker.recordInbound({
      bytes: Buffer.byteLength(cappedText, 'utf8'),
      category: isFeedDoc ? 'feed-crawl' : 'fulltext-crawl',
      label: `${isFeedDoc ? '订阅抓取' : '正文拉取'}: ${parsed.hostname}`,
    });
    return {
      text: cappedText,
      contentType,
      finalUrl: currentUrl,
    };
  }

  throw new Error('目标地址重定向次数过多，已停止抓取。');
}

function isTransientGeminiError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('503') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('high demand') ||
    raw.includes('overloaded')
  );
}

async function generateWithSummaryFallback(
  ai: GoogleGenAI,
  primaryModel: GeminiSummaryModel,
  buildParams: (model: GeminiSummaryModel) => Parameters<GoogleGenAI['models']['generateContent']>[0],
): Promise<{
  response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
  usedModel: GeminiSummaryModel;
}> {
  const fallbackOrder: GeminiSummaryModel[] = [
    primaryModel,
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
    'gemini-4-neon',
  ].filter((m, idx, arr) => arr.indexOf(m) === idx) as GeminiSummaryModel[];

  let lastError: unknown;
  for (const candidate of fallbackOrder) {
    try {
      const response = await ai.models.generateContent(buildParams(candidate));
      return { response, usedModel: candidate };
    } catch (err) {
      lastError = err;
      if (!isTransientGeminiError(err)) {
        throw err;
      }
      console.warn(`[Gemini] Model ${candidate} temporarily busy (503), trying fallback...`);
    }
  }
  throw lastError;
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
      message: '当前 API 配额已达上限（429）。请在 Settings > Secrets 检查计费配额。',
    };
  }
  if (isTransientGeminiError(err)) {
    return {
      status: 503,
      message: '云端 Gemini 模型当前高负载拥堵（503），已尝试自动切换备用模型仍繁忙，请稍候几秒重试。',
    };
  }
  return { status: 500, message: raw || '服务请求失败，请稍后重试。' };
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

function extractRequestUserId(req: Request): string {
  const authed = (req as Request & { authMember?: ManagedUser }).authMember;
  if (authed) {
    // Allow admin/editor to inspect another user's profile explicitly when passed in query/body
    if (authed.role === 'admin' || authed.role === 'editor') {
      const fromQuery = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
      const fromBody = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
      if (fromQuery) return fromQuery;
      if (fromBody) return fromBody;
    }
    return authed.id;
  }
  const fromHeader = typeof req.headers['x-user-id'] === 'string' ? req.headers['x-user-id'] : '';
  const fromQuery = typeof req.query.userId === 'string' ? req.query.userId : '';
  const fromBody = typeof req.body?.userId === 'string' ? req.body.userId : '';
  return (fromHeader || fromQuery || fromBody || DEFAULT_ADMIN_USER_ID).trim();
}

type AuthenticatedRequest = Request & {
  authIdentity?: VerifiedIdentity;
  authMember?: ManagedUser;
};

async function resolveAuthenticatedMember(req: Request): Promise<
  | { ok: true; identity: VerifiedIdentity; member: ManagedUser }
  | { ok: false; status: 401 | 403; error: string }
> {
  const authEnv = getCfAuthEnvFromProcess();
  const localTestKey =
    typeof req.headers['x-local-test-key'] === 'string' ? req.headers['x-local-test-key'] : undefined;
  const authorization =
    typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;

  let identity: VerifiedIdentity | null = null;
  try {
    identity = await authenticateRequest({ authorization, localTestKey }, authEnv);
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: err instanceof Error ? err.message : '身份令牌校验失败，请重新登录。',
    };
  }

  if (!identity) {
    return {
      ok: false,
      status: 401,
      error: '请先使用已授权的 Cloudflare Auth 账号登录。',
    };
  }

  const member = adminStore.findActiveMemberByEmail(identity.email);
  if (!member) {
    return {
      ok: false,
      status: 403,
      error: `该账号（${identity.email}）尚未加入服务端可访问成员列表，请联系管理员添加。`,
    };
  }

  return { ok: true, identity, member };
}

function requireMemberAuth(req: Request, res: Response, next: NextFunction): void {
  void resolveAuthenticatedMember(req).then((result) => {
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    (req as AuthenticatedRequest).authIdentity = result.identity;
    (req as AuthenticatedRequest).authMember = result.member;
    next();
  });
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  void resolveAuthenticatedMember(req).then((result) => {
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (result.member.role !== 'admin' && result.member.role !== 'editor') {
      res.status(403).json({
        error: `当前账号（${result.member.email}）角色为 ${result.member.role}，无权访问服务端管理面板。`,
      });
      return;
    }
    (req as AuthenticatedRequest).authIdentity = result.identity;
    (req as AuthenticatedRequest).authMember = result.member;
    next();
  });
}

function requireOwnerAdminRole(req: Request, res: Response, next: NextFunction): void {
  const authed = (req as AuthenticatedRequest).authMember;
  if (!authed || authed.role !== 'admin') {
    res.status(403).json({ error: '仅系统管理员（admin）可执行此操作。' });
    return;
  }
  next();
}

function getAllowedOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS || '';
  const origins = raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origins.length === 0) {
    return new Set([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'https://appassets.androidplatform.net',
    ]);
  }
  return new Set(origins);
}

async function runGeminiSummarization(input: {
  title: string;
  content: string;
  sourceName?: string;
  deepMode?: boolean;
  requestedModel?: string;
}) {
  const ai = getGeminiClient();
  const cloudCfg = adminStore.getCloudAIConfig();
  let modelName: GeminiSummaryModel = input.deepMode
    ? 'gemini-4-neon'
    : cloudCfg.defaultSummaryModel;
  if (
    input.requestedModel &&
    ALLOWED_SUMMARY_MODELS.has(input.requestedModel as GeminiSummaryModel)
  ) {
    modelName = input.requestedModel as GeminiSummaryModel;
  }

  const { response, usedModel } = await generateWithSummaryFallback(ai, modelName, (model) => ({
    model,
    contents: `请对以下文章进行中文专业摘要、核心要点提炼与自动分类。\n来源：${input.sourceName || '未知'}\n标题：${input.title}\n正文：${input.content}`,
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
          keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
          category: { type: Type.STRING },
          tags: { type: Type.ARRAY, items: { type: Type.STRING } },
          qualityScore: { type: Type.INTEGER },
          sentiment: { type: Type.STRING },
        },
        required: ['summary', 'keyPoints', 'category', 'tags', 'qualityScore', 'sentiment'],
      },
    },
  }));

  const parsed = JSON.parse((response.text ?? '{}').trim());
  return {
    summary: String(parsed.summary ?? ''),
    keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints.slice(0, 6).map(String) : [],
    category: CATEGORIES.includes(parsed.category) ? parsed.category : '行业观察',
    tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 6).map(String) : [],
    qualityScore: Math.max(50, Math.min(99, Number(parsed.qualityScore) || 82)),
    sentiment: (['客观深度', '前瞻洞察', '实战工程', '行业评论'].includes(parsed.sentiment)
      ? parsed.sentiment
      : '客观深度') as '客观深度' | '前瞻洞察' | '实战工程' | '行业评论',
    engineUsed: 'gemini' as const,
    modelName: usedModel,
    runtimeLabel: `Cloud Gemini (${usedModel})`,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Generates a SAFE declarative AI scraper recipe (NO eval / dynamic code execution!)
 * and filters listing links for webpages that do not publish RSS feeds.
 */
async function generateAiScraperRecipe(
  pageUrl: string,
  html: string,
  candidates: Array<{ title: string; url: string }>,
): Promise<{
  siteTitle: string;
  recipe: DynamicScraperRecipe;
  selectedUrls: string[];
}> {
  const pageTitleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const fallbackTitle = pageTitleMatch?.[1]?.replace(/\s+/g, ' ').trim() || new URL(pageUrl).hostname;

  try {
    const ai = getGeminiClient();
    const candidateLines = candidates
      .slice(0, 25)
      .map((c, idx) => `${idx + 1}. ${c.title} | ${c.url}`)
      .join('\n');

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `目标网页（无标准 RSS）：${pageUrl}\n页面标题：${fallbackTitle}\n候选链接列表：\n${candidateLines}`,
      config: {
        systemInstruction: `你是网页结构化采集架构师。请分析该无 RSS 网页的候选链接，返回安全的声明式增量抓取规则 JSON（禁止任何可执行代码注入）：
- siteTitle: 简洁站点名称
- strategy: 抓取策略简述（例如：先检查列表链接增量，仅对未收录的新文章抓取正文）
- listItemHint: 列表条目定位说明（如 "table a[href$='.html']" 或 "article h2 a"）
- titleRule: 标题提取规则说明
- linkPattern: 匹配正文文章 URL 的简化正则片段（仅字母数字斜杠点短横，如 "/202\\d/" 或 "\\.html$"，无特定规律可留空）
- contentSelectorHint: 正文容器提示（如 "article, main, p"）
- selectedIndices: 从候选链接中选出属于真正文章条目的编号数组（1-based，最多 8 条）`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            siteTitle: { type: Type.STRING },
            strategy: { type: Type.STRING },
            listItemHint: { type: Type.STRING },
            titleRule: { type: Type.STRING },
            linkPattern: { type: Type.STRING },
            contentSelectorHint: { type: Type.STRING },
            selectedIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          },
          required: [
            'siteTitle',
            'strategy',
            'listItemHint',
            'titleRule',
            'linkPattern',
            'contentSelectorHint',
            'selectedIndices',
          ],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim());
    const indices: number[] = Array.isArray(parsed.selectedIndices)
      ? parsed.selectedIndices.map(Number).filter((n: number) => n >= 1 && n <= candidates.length)
      : [];
    const selectedUrls =
      indices.length > 0
        ? indices.slice(0, 8).map((idx) => candidates[idx - 1].url)
        : candidates.slice(0, 6).map((c) => c.url);

    const linkPattern = String(parsed.linkPattern ?? '').slice(0, 80);
    const listItemHint = String(parsed.listItemHint ?? 'main a');
    const contentSelectorHint = String(parsed.contentSelectorHint ?? 'article, main, p');

    const recipe: DynamicScraperRecipe = {
      strategy: String(parsed.strategy ?? '先比对列表页链接增量，再仅爬取未收录的新文章正文'),
      listItemHint,
      titleRule: String(parsed.titleRule ?? '提取链接文本与页面 og:title'),
      linkPattern,
      contentSelectorHint,
      dedupeKey: 'url',
      generatedScriptPreview: `// Declarative Safe Incremental Scraper Recipe (No eval)\n// 1. Fetch listing HTML -> extract candidates matching: ${listItemHint}\n// 2. Filter URL pattern: /${linkPattern || '.*'}/i\n// 3. Diff against seenUrls[] -> if 0 new URLs, stop immediately\n// 4. For each NEW URL only -> fetch page & extract <${contentSelectorHint}>`,
      generatedAt: new Date().toISOString(),
    };

    return {
      siteTitle: String(parsed.siteTitle || fallbackTitle).slice(0, 80),
      recipe,
      selectedUrls,
    };
  } catch {
    // Deterministic safe fallback if Gemini API key is unavailable during scrape
    const recipe: DynamicScraperRecipe = {
      strategy: '启发式 HTML 列表增量检测：仅对未收录的新链接拉取完整正文',
      listItemHint: 'main a, article a',
      titleRule: '提取锚文本与页面 og:title',
      linkPattern: '',
      contentSelectorHint: 'article, main, p',
      dedupeKey: 'url',
      generatedScriptPreview: `// Safe Incremental Scraper Recipe (Heuristic Fallback)\n// 1. Fetch listing HTML -> extract same-origin article links\n// 2. Diff against seenUrls[] -> skip already indexed URLs\n// 3. Crawl full readable text ONLY for newly discovered URLs`,
      generatedAt: new Date().toISOString(),
    };
    return {
      siteTitle: fallbackTitle.slice(0, 80),
      recipe,
      selectedUrls: candidates.slice(0, 6).map((c) => c.url),
    };
  }
}

/**
 * Unified Multi-Mode Incremental Source Ingester:
 * - Supports 'rss', 'html-auto' (auto-discovers RSS or falls back to AI dynamic), and 'ai-dynamic'
 * - Always diffs against `seenUrls` FIRST before crawling full text for NEW items only
 * - Enriches short RSS teasers (< 600 chars) by fetching the article's full readable HTML body
 */
async function ingestSourceMultiMode(params: {
  url: string;
  fetchMode: FetchMode;
  fetchFullContent: boolean;
  existingSeenUrls: string[];
  existingRecipe?: DynamicScraperRecipe;
  sourceId: string;
  sourceName?: string;
  category: string;
}): Promise<{
  resolvedTitle: string;
  resolvedDescription: string;
  effectiveMode: FetchMode;
  recipe?: DynamicScraperRecipe;
  newArticles: Article[];
  skippedDuplicates: number;
  fullTextFetchedCount: number;
  statusMessage: string;
}> {
  const resolvedSource = resolveSocialOrVideoFeedUrl(params.url);
  const effectiveUrl = resolvedSource.feedUrl;
  const doc = await fetchSafeExternalDocument(effectiveUrl);
  const looksLikeXml =
    /<(rss|feed|rdf:rdf)\b/i.test(doc.text.slice(0, 1200)) ||
    doc.contentType.includes('xml') ||
    doc.contentType.includes('rss') ||
    doc.contentType.includes('atom');

  let effectiveMode: FetchMode = params.fetchMode;
  let feedXml: string | null = looksLikeXml ? doc.text : null;

  // Mode: html-auto -> discover <link rel="alternate" type="application/rss+xml">
  if (!feedXml && params.fetchMode === 'html-auto') {
    const discovered = discoverFeedLinksInHtml(doc.text, doc.finalUrl);
    if (discovered.length > 0) {
      try {
        const feedDoc = await fetchSafeExternalDocument(discovered[0]);
        if (/<(rss|feed|rdf:rdf)\b/i.test(feedDoc.text.slice(0, 1200))) {
          feedXml = feedDoc.text;
          effectiveMode = 'rss';
        }
      } catch {
        // Fall through to AI dynamic scraping
      }
    }
    if (!feedXml) {
      effectiveMode = 'ai-dynamic';
    }
  }

  let fullTextFetchedCount = 0;

  // Path A: RSS / Atom XML + Social / Video Metadata-Only + Incremental Diff + Full-Text Enrichment
  if (feedXml && effectiveMode !== 'ai-dynamic') {
    const parsed = parseFeedXml(feedXml, doc.finalUrl);
    if (parsed.items.length === 0) {
      throw new Error('未能从该 RSS/Atom 地址解析出文章条目。');
    }

    const { newItems, skippedCount } = computeIncrementalNewItems(
      parsed.items,
      params.existingSeenUrls,
    );

    if (newItems.length === 0) {
      return {
        resolvedTitle: params.sourceName || parsed.feedTitle,
        resolvedDescription: parsed.feedDescription || 'RSS 订阅源',
        effectiveMode: 'rss',
        newArticles: [],
        skippedDuplicates: skippedCount,
        fullTextFetchedCount: 0,
        statusMessage: `RSS 增量检查完成：无新文章（跳过 ${skippedCount} 篇已收录）`,
      };
    }

    const enriched: Article[] = [];
    const subName = params.sourceName || parsed.feedTitle;
    const baseSourceType = resolvedSource.sourceType || inferSourceType(effectiveUrl);
    let videoMetadataOnlyCount = 0;

    // Fetch full text ONLY for newly discovered short non-video RSS items (max 10 per cycle)
    for (let i = 0; i < newItems.length; i++) {
      const item = newItems[i];
      const isVideoItem = Boolean(item.videoMeta) || baseSourceType === 'video';
      const itemSourceType = isVideoItem
        ? 'video'
        : item.socialMeta
          ? 'social'
          : baseSourceType;

      let content = item.content;
      let excerpt = item.excerpt;
      let coverImage = item.coverImage;
      let fullTextFetched = !isVideoItem && content.length >= 600;

      if (isVideoItem) {
        // Strict metadata-only storage policy for large video files
        videoMetadataOnlyCount++;
        content = content.slice(0, 600);
        fullTextFetched = false;
      } else if (
        params.fetchFullContent &&
        content.length < 600 &&
        i < 10 &&
        item.url !== effectiveUrl &&
        item.url !== params.url
      ) {
        try {
          const page = await fetchSafeExternalDocument(item.url, 'text/html,*/*;q=0.8');
          const extracted = extractReadableArticleContent(page.text, page.finalUrl);
          if (!extracted.isLikelyListingPage && extracted.content.length > content.length + 120) {
            content = extracted.content;
            excerpt = extracted.excerpt || excerpt;
            fullTextFetched = true;
            fullTextFetchedCount++;
          }
          if (!coverImage && extracted.coverImage) {
            coverImage = extracted.coverImage;
          }
        } catch {
          // Keep RSS excerpt cleanly if target page blocks scraping
        }
      }

      enriched.push({
        id: `art-${params.sourceId}-${Date.now()}-${i}`,
        sourceId: params.sourceId,
        sourceName: subName,
        sourceType: itemSourceType,
        title: item.title,
        url: item.url,
        author: item.author,
        publishedAt: item.publishedAt,
        excerpt,
        content,
        fullTextFetched,
        coverImage,
        videoMeta: item.videoMeta,
        socialMeta: item.socialMeta,
        category: params.category,
        tags: item.tags.length > 0 ? item.tags : [params.category],
        readMinutes: isVideoItem
          ? Math.max(1, Math.round((item.videoMeta?.durationSeconds ?? 300) / 60))
          : Math.max(2, Math.min(25, Math.round(content.length / 320))),
        published: true,
        read: false,
      });
    }

    return {
      resolvedTitle: subName,
      resolvedDescription:
        videoMetadataOnlyCount > 0
          ? `${parsed.feedDescription || '视频频道订阅'}（仅保留视频元信息）`
          : parsed.feedDescription || 'RSS 订阅源',
      effectiveMode: 'rss',
      newArticles: enriched,
      skippedDuplicates: skippedCount,
      fullTextFetchedCount,
      statusMessage:
        videoMetadataOnlyCount > 0
          ? `视频订阅抓取完成：新增 ${enriched.length} 条元信息（仅存元数据，跳过 ${skippedCount} 条重复）`
          : `RSS 抓取完成：新增 ${enriched.length} 篇（全文补全 ${fullTextFetchedCount} 篇，跳过重复 ${skippedCount} 篇）`,
    };
  }

  // Path B: AI Dynamic Incremental Webpage Scraper (No RSS!)
  const candidates = extractHtmlListingCandidates(
    doc.text,
    doc.finalUrl,
    params.existingRecipe?.linkPattern,
  );
  if (candidates.length === 0) {
    throw new Error('未能从该网页提取到有效文章链接，请确认该页面为公开可访问的文章列表页。');
  }

  let recipe = params.existingRecipe;
  let siteTitle = params.sourceName || new URL(doc.finalUrl).hostname;
  let selectedCandidates = candidates;

  if (!recipe) {
    const aiPlan = await generateAiScraperRecipe(doc.finalUrl, doc.text, candidates);
    recipe = aiPlan.recipe;
    siteTitle = params.sourceName || aiPlan.siteTitle;
    const selectedSet = new Set(aiPlan.selectedUrls);
    selectedCandidates = candidates.filter((c) => selectedSet.has(c.url));
  }

  // Step 1: Check for new content FIRST (incremental diff against seenUrls)
  const { newItems, skippedCount } = computeIncrementalNewItems(
    selectedCandidates,
    params.existingSeenUrls,
  );

  if (newItems.length === 0) {
    return {
      resolvedTitle: siteTitle,
      resolvedDescription: recipe.strategy,
      effectiveMode: 'ai-dynamic',
      recipe,
      newArticles: [],
      skippedDuplicates: skippedCount,
      fullTextFetchedCount: 0,
      statusMessage: `AI 增量检查：无新内容（已跳过 ${skippedCount} 篇已收录，未发起正文抓取）`,
    };
  }

  // Step 2: Crawl full text ONLY for the newly discovered links (up to 5 per cycle)
  const crawledArticles: Article[] = [];
  for (let i = 0; i < Math.min(5, newItems.length); i++) {
    const item = newItems[i];
    try {
      const page = await fetchSafeExternalDocument(item.url, 'text/html,*/*;q=0.8');
      const extracted = extractReadableArticleContent(page.text, page.finalUrl);
      const finalContent = extracted.content || item.snippet;
      fullTextFetchedCount++;
      crawledArticles.push({
        id: `art-${params.sourceId}-${Date.now()}-${i}`,
        sourceId: params.sourceId,
        sourceName: siteTitle,
        sourceType: inferSourceType(params.url),
        title: extracted.title || item.title,
        url: item.url,
        author: siteTitle,
        publishedAt: new Date().toISOString(),
        excerpt: extracted.excerpt || item.snippet,
        content: finalContent,
        fullTextFetched: finalContent.length >= 350,
        coverImage: extracted.coverImage,
        category: params.category,
        tags: [params.category, 'AI动态抓取'],
        readMinutes: Math.max(2, Math.min(25, Math.round(finalContent.length / 320))),
        published: true,
        read: false,
      });
    } catch {
      // Skip individual unreachable link without failing the whole batch
    }
  }

  return {
    resolvedTitle: siteTitle,
    resolvedDescription: recipe.strategy,
    effectiveMode: 'ai-dynamic',
    recipe,
    newArticles: crawledArticles,
    skippedDuplicates: skippedCount,
    fullTextFetchedCount,
    statusMessage: `AI 增量抓取完成：发现 ${newItems.length} 篇新文章，成功抓取 ${crawledArticles.length} 篇正文，跳过 ${skippedCount} 篇旧文`,
  };
}

async function runScheduledFetchCycle(trigger: 'scheduled' | 'manual') {
  if (isSchedulerRunning) {
    return adminStore.getSchedulerConfig();
  }
  isSchedulerRunning = true;
  const cfg = adminStore.getSchedulerConfig();
  const enabledSubs = adminStore.getSubscriptions().filter((s) => s.enabled);

  let newArticlesAdded = 0;
  let skippedDuplicates = 0;
  let fullTextFetched = 0;
  const errors: string[] = [];

  try {
    for (const sub of enabledSubs) {
      try {
        const res = await ingestSourceMultiMode({
          url: sub.url,
          fetchMode: sub.fetchMode ?? 'rss',
          fetchFullContent: sub.fetchFullContent ?? cfg.fetchFullContent,
          existingSeenUrls: sub.seenUrls ?? [],
          existingRecipe: sub.scraperRecipe,
          sourceId: sub.id,
          sourceName: sub.name,
          category: sub.category,
        });

        const appended = adminStore.appendArticlesToSubscription(
          sub.id,
          res.newArticles,
          res.statusMessage,
          res.recipe,
        );
        newArticlesAdded += appended.addedCount;
        skippedDuplicates += res.skippedDuplicates + appended.skippedCount;
        fullTextFetched += res.fullTextFetchedCount;

        if (cfg.autoSummarizeNew && res.newArticles.length > 0) {
          for (const art of res.newArticles.slice(0, 2)) {
            try {
              const summary = await runGeminiSummarization({
                title: art.title,
                content: art.content,
                sourceName: art.sourceName,
              });
              adminStore.updateArticle(art.id, {
                aiSummary: summary,
                category: summary.category,
                tags: summary.tags,
              });
            } catch {
              // Non-fatal auto-summarize failure
            }
          }
        }
      } catch (err) {
        const msg = `${sub.name}: ${err instanceof Error ? err.message : '抓取失败'}`;
        errors.push(msg);
        adminStore.updateSubscription(sub.id, {
          lastFetchStatus: `上次抓取失败：${err instanceof Error ? err.message.slice(0, 80) : '网络错误'}`,
        });
      }
    }

    if (adminStore.getLifecycleConfig().autoCleanupEnabled) {
      adminStore.runLifecycleAndCompression();
    }

    return adminStore.recordFetchRunLog({
      id: `run-${Date.now()}`,
      timestamp: new Date().toISOString(),
      trigger,
      sourcesChecked: enabledSubs.length,
      newArticlesAdded,
      skippedDuplicates,
      fullTextFetched,
      errors: errors.slice(0, 8),
    });
  } finally {
    isSchedulerRunning = false;
  }
}

function syncSchedulerTimer(): void {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
  const cfg = adminStore.getSchedulerConfig();
  const delayMs = computeDelayUntilNextRunMs(cfg, Date.now());
  if (delayMs === null) {
    return;
  }
  schedulerTimer = setTimeout(() => {
    schedulerTimer = null;
    void runScheduledFetchCycle('scheduled').finally(() => {
      syncSchedulerTimer();
    });
  }, delayMs);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '12mb' }));

  // Explicit CORS allowlist + Security headers
  const allowedOrigins = getAllowedOrigins();
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,X-User-Id,X-Local-Test-Key,X-Project-Id',
      );
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Require CF Auth Allowlist (or local test key) for all protected /api routes
  app.use('/api', (req, res, next) => {
    const pathname = req.originalUrl.split('?')[0];
    if (
      pathname === '/api/health' ||
      pathname === '/api/analytics/capture' ||
      pathname === '/api/analytics/surveys/active' ||
      pathname === '/api/analytics/surveys/responses' ||
      pathname === '/api/admin/auth/status' ||
      pathname === '/api/admin/auth/verify' ||
      pathname === '/api/admin/auth/logout'
    ) {
      next();
      return;
    }
    if (pathname.startsWith('/api/admin/')) {
      next();
      return;
    }
    requireMemberAuth(req, res, next);
  });

  // Real Inbound / Per-User Outbound API Traffic Accounting Middleware
  app.use('/api', (req, res, next) => {
    const pathname = req.originalUrl.split('?')[0];
    if (pathname === '/api/health' || pathname.startsWith('/api/admin/traffic')) {
      next();
      return;
    }

    const category = classifyApiTrafficCategory(pathname);
    const isAdminRoute = pathname.startsWith('/api/admin/');
    const attributedUser = isAdminRoute ? 'admin-console' : extractRequestUserId(req);

    // Measure inbound request body bytes from clients
    const reqContentLength = Number(req.headers['content-length'] || 0);
    if (!isAdminRoute && reqContentLength > 0) {
      trafficTracker.recordInbound({
        bytes: reqContentLength,
        category: 'client-upload',
        userId: attributedUser,
        label: `${req.method} ${pathname}`,
        countRequest: false,
      });
    }

    let outboundBytes = 0;
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
      if (chunk) {
        outboundBytes += Buffer.isBuffer(chunk)
          ? chunk.byteLength
          : Buffer.byteLength(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      }
      return origWrite(chunk as never, encoding as never, cb as never);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
      if (chunk) {
        outboundBytes += Buffer.isBuffer(chunk)
          ? chunk.byteLength
          : Buffer.byteLength(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      }
      if (outboundBytes > 0) {
        trafficTracker.recordOutbound({
          bytes: outboundBytes,
          category,
          userId: attributedUser,
          label: `${req.method} ${pathname}`,
        });
      }
      return origEnd(chunk as never, encoding as never, cb as never);
    }) as typeof res.end;

    next();
  });

  app.get('/api/health', (_req, res) => {
    const cloudCfg = adminStore.getCloudAIConfig();
    const scheduler = adminStore.getSchedulerConfig();
    const authEnv = getCfAuthEnvFromProcess();
    const posthogEnv = getPostHogEnvFromProcess();
    res.json({
      ok: true,
      architecture: 'client-server-decoupled',
      authMode: 'cf-d1-auth-allowlist',
      cfAuthUrl: authEnv.cfAuthUrl,
      posthogUrl: posthogEnv.posthogUrl,
      posthogConfigured: Boolean(posthogEnv.posthogIngestApiKey),
      localTestKeyEnabled: isLocalTestKeyEnabled(authEnv),
      geminiConfigured: cloudCfg.apiKeyConfigured,
      schedulerEnabled: scheduler.enabled,
    });
  });

  app.post('/api/analytics/capture', async (req, res) => {
    const posthogEnv = getPostHogEnvFromProcess();
    let authedEmail: string | undefined;
    const authRes = await resolveAuthenticatedMember(req);
    if (authRes.ok) authedEmail = authRes.member.email;
    const events = normalizeAnalyticsBatch(req.body, {
      authenticatedEmail: authedEmail,
      serviceEnv: posthogEnv.serviceEnv,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    });
    const forwarded = await forwardEventsToPostHog(events, posthogEnv);
    res.status(forwarded.ok ? 200 : 502).json({
      ok: forwarded.ok,
      received: events.length,
      forwarded: forwarded.forwarded,
      posthogStatus: forwarded.status,
      ...(forwarded.error ? { error: forwarded.error } : {}),
    });
  });

  app.get('/api/analytics/surveys/active', async (req, res) => {
    const posthogEnv = getPostHogEnvFromProcess();
    const rawAppId = typeof req.query.app_id === 'string' ? req.query.app_id.trim() : '';
    const appId = rawAppId || DEFAULT_SURVEY_APP_ID;
    const result = await fetchActiveSurveysFromPostHog(posthogEnv, appId);
    res.json({
      ok: true,
      appId,
      source: result.source,
      surveys: result.surveys,
    });
  });

  app.post('/api/analytics/surveys/responses', async (req, res) => {
    const posthogEnv = getPostHogEnvFromProcess();
    let authedEmail: string | undefined;
    const authRes = await resolveAuthenticatedMember(req);
    if (authRes.ok) authedEmail = authRes.member.email;
    const submission = normalizeSurveySubmission(req.body, {
      authenticatedEmail: authedEmail,
      serviceEnv: posthogEnv.serviceEnv,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
    });
    if (!submission) {
      res.status(400).json({ ok: false, error: '请填写需求标题或具体建议内容。' });
      return;
    }
    const projectId =
      typeof req.headers['x-project-id'] === 'string'
        ? req.headers['x-project-id'].trim() || undefined
        : undefined;
    const forwarded = await submitSurveyResponseToPostHog(
      submission,
      posthogEnv,
      undefined,
      projectId,
    );
    res.status(forwarded.ok ? 200 : 502).json({
      ok: forwarded.ok,
      demand: forwarded.demand ?? null,
      survey: forwarded.survey ?? null,
      posthogStatus: forwarded.status,
      ...(forwarded.error ? { error: forwarded.error } : {}),
    });
  });

  // =========================================================================
  // CLIENT APIs (Per-User Personalized Feed, Pull-to-Refresh & Actions)
  // =========================================================================

  // Active Subscription Update Check (Pull-to-Refresh & Client Launch)
  // Always resets & recomputes per-user time-aware recommendations on every refresh.
  app.post('/api/client/refresh', async (req, res) => {
    const userId = extractRequestUserId(req);
    const force = Boolean(req.body?.force);
    const sourceIdFilter =
      typeof req.body?.sourceId === 'string' && req.body.sourceId.trim()
        ? req.body.sourceId.trim()
        : undefined;
    const nowMs = Date.now();

    // Always reset recommendation ranking exploration seed on every client refresh
    const refreshSeed = adminStore.resetUserRecommendationRefresh(userId);

    // Respect short 25s cooldown for automatic launch RSS polling unless manually forced
    if (!force && nowMs - lastClientRefreshAtMs < 25_000) {
      res.json({
        checkedSources: 0,
        newArticlesCount: 0,
        newArticleIds: [],
        checkedAt: new Date(nowMs).toISOString(),
        throttled: true,
        recommendationsReset: true,
        refreshSeed,
        message: '已重置并按最新时效重排推荐流（订阅源刚刚已检查过更新）。',
        rankedArticles: adminStore.getRankedFeed(false, userId),
        subscriptions: adminStore.getSubscriptions().filter((s) => s.enabled),
      });
      return;
    }

    lastClientRefreshAtMs = nowMs;
    const enabledSubs = adminStore
      .getSubscriptions()
      .filter((s) => s.enabled && (!sourceIdFilter || s.id === sourceIdFilter));
    const toCheck = enabledSubs.slice(0, 6);
    const newArticleIds: string[] = [];
    let checkedSources = 0;

    await Promise.allSettled(
      toCheck.map(async (sub) => {
        checkedSources += 1;
        try {
          const result = await ingestSourceMultiMode({
            url: sub.url,
            fetchMode: sub.fetchMode ?? 'rss',
            fetchFullContent: false,
            existingSeenUrls: sub.seenUrls ?? [],
            existingRecipe: sub.scraperRecipe,
            sourceId: sub.id,
            sourceName: sub.name,
            category: sub.category,
          });
          const appended = adminStore.appendArticlesToSubscription(
            sub.id,
            result.newArticles,
            result.statusMessage,
            result.recipe,
          );
          if (appended.addedCount > 0) {
            for (const art of result.newArticles.slice(0, appended.addedCount)) {
              newArticleIds.push(art.id);
            }
          }
        } catch {
          // Non-fatal per-source network timeout during client refresh
        }
      }),
    );

    if (adminStore.getLifecycleConfig().autoCleanupEnabled) {
      adminStore.runLifecycleAndCompression();
    }

    const checkedAt = new Date().toISOString();
    res.json({
      checkedSources,
      newArticlesCount: newArticleIds.length,
      newArticleIds,
      checkedAt,
      throttled: false,
      recommendationsReset: true,
      refreshSeed,
      message:
        newArticleIds.length > 0
          ? `已重置推荐并检查 ${checkedSources} 个订阅源，发现 ${newArticleIds.length} 篇新文章`
          : `已重置推荐并按最新时效重排（已检查 ${checkedSources} 个订阅源）`,
      rankedArticles: adminStore.getRankedFeed(false, userId),
      subscriptions: adminStore.getSubscriptions().filter((s) => s.enabled),
    });
  });

  app.post('/api/client/user/sync', (req, res) => {
    const authed = (req as AuthenticatedRequest).authIdentity;
    const member = (req as AuthenticatedRequest).authMember;
    if (!authed || !member) {
      res.status(401).json({ error: '未验证身份。' });
      return;
    }
    const displayName =
      typeof req.body?.displayName === 'string' && req.body.displayName.trim()
        ? req.body.displayName.trim()
        : authed.displayName || member.displayName;
    const synced = adminStore.syncAuthenticatedFirebaseUser({
      uid: authed.uid,
      displayName,
      email: authed.email,
    });
    if (!synced) {
      res.status(403).json({
        error: `该 Firebase 账号（${authed.email}）尚未加入服务端可访问成员列表。`,
      });
      return;
    }
    res.json({ user: synced });
  });

  app.get('/api/client/feed', (req, res) => {
    const userId = extractRequestUserId(req);
    const ranked = adminStore.getRankedFeed(false, userId);
    const subscriptions = adminStore.getSubscriptions();
    const cloudCfg = adminStore.getCloudAIConfig();
    res.json({
      userId,
      rankedArticles: ranked,
      subscriptions,
      cloudPolicy: {
        enableCloudFallback: cloudCfg.enableCloudFallback,
        defaultSummaryModel: cloudCfg.defaultSummaryModel,
        defaultChatModel: cloudCfg.defaultChatModel,
        apiKeyConfigured: cloudCfg.apiKeyConfigured,
      },
    });
  });

  app.get('/api/client/recommended-sources', (req, res) => {
    const userId = extractRequestUserId(req);
    res.json({
      userId,
      recommendedSources: adminStore.getRecommendedSources(userId),
    });
  });

  app.post('/api/client/events', (req, res) => {
    const userId = extractRequestUserId(req);
    const articleId = typeof req.body?.articleId === 'string' ? req.body.articleId.trim() : '';
    const eventType = req.body?.eventType as InteractionType;
    if (!articleId || !ALLOWED_INTERACTIONS.has(eventType)) {
      res.status(400).json({ error: '无效的阅读行为事件参数。' });
      return;
    }
    const event = adminStore.recordReadingEvent({ userId, articleId, eventType });
    if (!event) {
      res.status(404).json({ error: '未找到对应文章。' });
      return;
    }
    res.json({
      userId,
      event,
      rankedArticles: adminStore.getRankedFeed(false, userId),
    });
  });

  app.post('/api/client/articles/:id/read', (req, res) => {
    const userId = extractRequestUserId(req);
    const read = typeof req.body?.read === 'boolean' ? req.body.read : true;
    const updated = adminStore.setUserArticleRead(req.params.id, read, userId);
    if (!updated) {
      res.status(404).json({ error: '文章不存在。' });
      return;
    }
    res.json({ article: updated });
  });

  app.post('/api/client/articles/mark-all-read', (req, res) => {
    const userId = extractRequestUserId(req);
    const sourceId = typeof req.body?.sourceId === 'string' ? req.body.sourceId : undefined;
    const count = adminStore.markAllRead(sourceId, userId);
    res.json({ markedCount: count, rankedArticles: adminStore.getRankedFeed(false, userId) });
  });

  // On-demand full-text HTML crawler for articles whose RSS only provided a short snippet
  app.post('/api/client/articles/:id/fetch-fulltext', async (req, res) => {
    const userId = extractRequestUserId(req);
    const art = adminStore.getArticleById(req.params.id);
    if (!art) {
      res.status(404).json({ error: '文章不存在。' });
      return;
    }
    if (art.sourceType === 'video' || art.videoMeta?.metadataOnly) {
      res.status(400).json({ error: '视频订阅按节省存储策略仅保留元信息，不抓取大体积视频文件。' });
      return;
    }
    if (!art.url) {
      res.status(400).json({ error: '该文章没有外部原文链接，无法抓取全文。' });
      return;
    }
    try {
      const page = await fetchSafeExternalDocument(art.url, 'text/html,*/*;q=0.8');
      const extracted = extractReadableArticleContent(page.text, page.finalUrl);
      if (extracted.isLikelyListingPage) {
        res.status(422).json({
          error:
            '当前链接指向的是站点首页或文章列表页（仅包含单段导语卡片），并非单篇文章详情页，已保留原有正文。建议通过「发现 / 订阅」添加该站点的 RSS 或列表页来抓取具体单篇文章链接。',
        });
        return;
      }
      if (!extracted.content || extracted.content.length < 100) {
        res.status(422).json({
          error: '目标网页未提取到有效正文（可能是前端动态渲染 SPA 或付费墙拦截）。',
        });
        return;
      }
      adminStore.updateArticle(art.id, {
        content: extracted.content,
        excerpt: extracted.excerpt || art.excerpt,
        coverImage: art.coverImage || extracted.coverImage,
        fullTextFetched: true,
        readMinutes: Math.max(2, Math.min(25, Math.round(extracted.content.length / 320))),
      });
      const updatedWithUserState = adminStore.getUserArticleById(art.id, userId);
      res.json({
        article: updatedWithUserState,
        paragraphsCount: extracted.paragraphsCount,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '抓取原文正文失败。',
      });
    }
  });

  // Save client-side LiteRT-LM Gemma summary back to article catalog
  app.post('/api/client/articles/:id/summary', (req, res) => {
    const userId = extractRequestUserId(req);
    const summary = req.body?.aiSummary;
    if (!summary || typeof summary.summary !== 'string') {
      res.status(400).json({ error: '无效的摘要数据结构。' });
      return;
    }
    const updated = adminStore.updateArticle(req.params.id, {
      category: typeof summary.category === 'string' ? summary.category : undefined,
      tags: Array.isArray(summary.tags) ? summary.tags.map(String) : undefined,
      aiSummary: summary,
    });
    if (!updated) {
      res.status(404).json({ error: '文章不存在。' });
      return;
    }
    adminStore.recordReadingEvent({ userId, articleId: req.params.id, eventType: 'summarize' });
    res.json({ article: updated });
  });

  // Save client-side LiteRT-LM Gemma translation back to article catalog
  app.post('/api/client/articles/:id/translation', (req, res) => {
    const translation = req.body?.translation as ArticleTranslation | undefined;
    if (
      !translation ||
      typeof translation.translatedTitle !== 'string' ||
      !Array.isArray(translation.translatedParagraphs)
    ) {
      res.status(400).json({ error: '无效的译文数据结构。' });
      return;
    }
    const updated = adminStore.updateArticle(req.params.id, { translation });
    if (!updated) {
      res.status(404).json({ error: '文章不存在。' });
      return;
    }
    res.json({ article: updated });
  });

  app.post('/api/client/articles/vision-archive', (req, res) => {
    const userId = extractRequestUserId(req);
    const art = req.body?.article as Article | undefined;
    if (!art || typeof art.title !== 'string' || !art.title.trim()) {
      res.status(400).json({ error: '缺少归档文章标题。' });
      return;
    }
    const saved = adminStore.addArticle({
      ...art,
      id: `art-vision-${Date.now()}`,
      sourceId: 'vision-archive',
      sourceName: '图文识图归档',
      sourceType: 'blog',
      published: true,
      fullTextFetched: true,
    });
    adminStore.recordReadingEvent({ userId, articleId: saved.id, eventType: 'bookmark' });
    res.json({ article: saved, rankedArticles: adminStore.getRankedFeed(false, userId) });
  });

  // Multi-Mode Feed & AI Dynamic Webpage Scraper (SSRF-hardened)
  app.post('/api/feeds/fetch', async (req, res) => {
    try {
      const userId = extractRequestUserId(req);
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: '请输入有效的订阅源或网页 URL。' });
        return;
      }

      const requestedMode = req.body?.fetchMode as FetchMode | undefined;
      const fetchMode: FetchMode =
        requestedMode === 'rss' || requestedMode === 'html-auto' || requestedMode === 'ai-dynamic'
          ? requestedMode
          : 'html-auto';
      const fetchFullContent =
        typeof req.body?.fetchFullContent === 'boolean' ? req.body.fetchFullContent : true;
      const category = CATEGORIES.includes(req.body?.category) ? req.body.category : '行业观察';
      const subId = `sub-${Date.now()}`;

      const result = await ingestSourceMultiMode({
        url,
        fetchMode,
        fetchFullContent,
        existingSeenUrls: [],
        sourceId: subId,
        sourceName: typeof req.body?.name === 'string' ? req.body.name.trim() : undefined,
        category,
      });

      const autoSave = Boolean(req.body?.saveToServer);
      if (autoSave) {
        const resolvedUrlInfo = resolveSocialOrVideoFeedUrl(url);
        const sourceType =
          req.body?.sourceType === 'rss' ||
          req.body?.sourceType === 'blog' ||
          req.body?.sourceType === 'social' ||
          req.body?.sourceType === 'video'
            ? req.body.sourceType
            : resolvedUrlInfo.sourceType;

        const newSub: SubscriptionSource = {
          id: subId,
          name: result.resolvedTitle,
          url: resolvedUrlInfo.feedUrl,
          sourceType,
          fetchMode: result.effectiveMode,
          fetchFullContent: sourceType === 'video' ? false : fetchFullContent,
          scraperRecipe: result.recipe,
          category,
          description: result.resolvedDescription || '已同步订阅源',
          enabled: true,
          lastFetchedAt: new Date().toISOString(),
          lastFetchStatus: result.statusMessage,
          seenUrls: result.newArticles.map((a) => a.url),
        };

        const addedCount = adminStore.addSubscription(newSub, result.newArticles);
        res.json({
          subscription: newSub,
          addedArticlesCount: addedCount,
          fullTextFetchedCount: result.fullTextFetchedCount,
          effectiveMode: result.effectiveMode,
          recipe: result.recipe,
          statusMessage: result.statusMessage,
          rankedArticles: adminStore.getRankedFeed(false, userId),
          subscriptions: adminStore.getSubscriptions(),
          recommendedSources: adminStore.getRecommendedSources(userId),
        });
        return;
      }

      res.json({
        feedTitle: result.resolvedTitle,
        feedDescription: result.resolvedDescription,
        inferredSourceType: inferSourceType(url),
        effectiveMode: result.effectiveMode,
        recipe: result.recipe,
        items: result.newArticles,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '抓取订阅源时发生错误。';
      res.status(400).json({ error: msg });
    }
  });

  // =========================================================================
  // SERVER-SIDE GEMINI APIs (Cloud Key Never Leaves Server)
  // =========================================================================

  app.post('/api/gemini/summarize', async (req, res) => {
    try {
      const userId = extractRequestUserId(req);
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 300) : '';
      const content =
        typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 12000) : '';
      const sourceName =
        typeof req.body?.sourceName === 'string' ? req.body.sourceName.trim().slice(0, 100) : '';
      const articleId = typeof req.body?.articleId === 'string' ? req.body.articleId.trim() : '';
      const deepMode = Boolean(req.body?.deepMode);
      const requestedModel = typeof req.body?.model === 'string' ? req.body.model.trim() : undefined;

      if (!title || !content) {
        res.status(400).json({ error: '缺少文章标题或正文内容，无法生成总结。' });
        return;
      }

      const result = await runGeminiSummarization({
        title,
        content,
        sourceName,
        deepMode,
        requestedModel,
      });
      if (articleId) {
        adminStore.updateArticle(articleId, {
          category: result.category,
          tags: result.tags,
          aiSummary: result,
        });
        adminStore.recordReadingEvent({ userId, articleId, eventType: 'summarize' });
      }
      res.json(result);
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/gemini/chat', async (req, res) => {
    try {
      const cloudCfg = adminStore.getCloudAIConfig();
      const requestedModel =
        typeof req.body?.model === 'string' ? req.body.model : cloudCfg.defaultChatModel;
      const model = ALLOWED_CHAT_MODELS.has(requestedModel)
        ? requestedModel
        : cloudCfg.defaultChatModel;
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

      const systemInstruction = `你是「墨流 FolioStream」的专业资讯研读与知识分析助手。你的职责是帮助用户深度剖析订阅文章、交叉比对行业观点、解读技术架构与推荐算法原理，并用清晰、凝练、结构化的中文作答。回答务必直接、客观，避免空泛寒暄。${contextSection}`;

      const ai = getGeminiClient();
      const history = validMessages.slice(0, -1).map((m: { role: 'user' | 'model'; content: string }) => ({
        role: m.role,
        parts: [{ text: m.content.slice(0, 4000) }],
      }));
      const latestMessage = validMessages[validMessages.length - 1].content.slice(0, 4000);

      const chat = ai.chats.create({
        model,
        history,
        config: { systemInstruction },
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

  // Streaming Multi-Turn Chat API via @google/genai Interactions API (SSE)
  app.post('/api/gemini/chat/stream', async (req, res) => {
    const cloudCfg = adminStore.getCloudAIConfig();
    const requestedModel =
      typeof req.body?.model === 'string' ? req.body.model : cloudCfg.defaultChatModel;
    const primaryModel = ALLOWED_CHAT_MODELS.has(requestedModel)
      ? requestedModel
      : cloudCfg.defaultChatModel;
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

    const systemInstruction = `你是「墨流 FolioStream」的专业资讯研读与知识分析助手。你的职责是帮助用户深度剖析订阅文章、交叉比对行业观点、解读技术架构与推荐算法原理，并用清晰、凝练、结构化的 Markdown 格式中文作答（善用小标题、有序/无序列表、加粗关键词、表格与代码块）。回答务必直接、客观，避免空泛寒暄。${contextSection}`;

    // Build stateless multi-turn input steps for Interactions API
    const interactionInput =
      validMessages.length === 1
        ? validMessages[0].content.slice(0, 4000)
        : validMessages.map((m: { role: 'user' | 'model'; content: string }) =>
            m.role === 'user'
              ? {
                  type: 'user_input' as const,
                  content: [{ type: 'text' as const, text: m.content.slice(0, 4000) }],
                }
              : {
                  type: 'model_output' as const,
                  content: [{ type: 'text' as const, text: m.content.slice(0, 4000) }],
                },
          );

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    const writeSse = (payload: Record<string, unknown>) => {
      if (!closed && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    // Send immediate SSE heartbeat comment so browsers flush response headers right away
    if (!closed && !res.writableEnded) {
      res.write(': connected\n\n');
    }

    try {
      const ai = getGeminiClient();
      const now = Date.now();
      const baseCandidates = [
        primaryModel,
        'gemini-3.5-flash-lite',
        'gemini-4-hydrogen',
      ].filter((m, idx, arr) => arr.indexOf(m) === idx);

      // Prefer models not currently in 429 cooldown so fallback is instant
      const fallbackModels = [
        ...baseCandidates.filter((m) => (rateLimitedModelUntil.get(m) ?? 0) <= now),
        ...baseCandidates.filter((m) => (rateLimitedModelUntil.get(m) ?? 0) > now),
      ];

      let emittedAny = false;
      let usedModel = fallbackModels[0] ?? primaryModel;
      let lastErr: unknown = null;

      for (let idx = 0; idx < fallbackModels.length; idx++) {
        const candidateModel = fallbackModels[idx];
        const hasFallbackRemaining = idx < fallbackModels.length - 1;
        try {
          usedModel = candidateModel;
          const createPromise = ai.interactions.create({
            model: candidateModel,
            input: interactionInput as never,
            system_instruction: systemInstruction,
            ...(candidateModel === 'gemini-4-hydrogen' || candidateModel === 'gemini-4-neon'
              ? { generation_config: { thinking_level: 'low' as const } }
              : {}),
            stream: true,
            store: false,
          });

          // If another fallback model exists, cap initial stream handshake wait so SDK 429 backoff never stalls UX
          const stream = hasFallbackRemaining
            ? await Promise.race([
                createPromise,
                new Promise<never>((_, reject) =>
                  setTimeout(
                    () => reject(new Error(`429 handshake timeout on ${candidateModel}`)),
                    8000,
                  ),
                ),
              ])
            : await createPromise;

          writeSse({ type: 'meta', model: usedModel });

          for await (const event of stream) {
            if (closed) break;
            if (
              event.event_type === 'step.delta' &&
              event.delta &&
              event.delta.type === 'text' &&
              event.delta.text
            ) {
              emittedAny = true;
              writeSse({ type: 'delta', text: event.delta.text });
            }
          }

          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          const errStr = String(err instanceof Error ? err.message : err);
          if (/429|rate limit|quota|resource_exhausted|handshake timeout/i.test(errStr)) {
            rateLimitedModelUntil.set(candidateModel, Date.now() + 5 * 60_000);
          }
          if (emittedAny || (!isTransientGeminiError(err) && !/handshake timeout/i.test(errStr))) {
            throw err;
          }
          console.warn(`[Gemini Stream] Model ${candidateModel} busy/rate-limited, falling back...`);
        }
      }

      if (lastErr) throw lastErr;

      writeSse({
        type: 'done',
        model: usedModel,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      const { message } = formatApiError(err);
      writeSse({ type: 'error', error: message });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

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
            { inlineData: { mimeType, data: imageBase64 } },
            { text: prompt },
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

  // Cloud Gemini Paragraph-Aligned Article Translation
  app.post('/api/gemini/translate', async (req, res) => {
    try {
      const articleId = typeof req.body?.articleId === 'string' ? req.body.articleId : undefined;
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const rawParagraphs = Array.isArray(req.body?.paragraphs)
        ? req.body.paragraphs.map((p: unknown) => String(p ?? '').trim()).filter(Boolean)
        : typeof req.body?.content === 'string'
          ? req.body.content
              .split(/\n+/)
              .map((p: string) => p.trim())
              .filter(Boolean)
          : [];
      const rawLang = typeof req.body?.targetLang === 'string' ? req.body.targetLang : 'zh-CN';
      const targetLang: TranslationTargetLang =
        rawLang === 'en' || rawLang === 'ja' ? rawLang : 'zh-CN';
      const requestedModel = typeof req.body?.model === 'string' ? req.body.model : undefined;

      if (!title || rawParagraphs.length === 0) {
        res.status(400).json({ error: '缺少待翻译的文章标题或正文段落。' });
        return;
      }

      const paragraphs = rawParagraphs.slice(0, 32).map((p: string) => p.slice(0, 1200));
      const langNames: Record<TranslationTargetLang, string> = {
        'zh-CN': '简体中文（自然流畅的专业科技媒体中文，保留必要英文专有名词）',
        en: 'English (clear, idiomatic technical publication English)',
        ja: '日本語（自然で読みやすい技術記事の日本語）',
      };

      const ai = getGeminiClient();
      const cloudCfg = adminStore.getCloudAIConfig();
      let modelName: GeminiSummaryModel = cloudCfg.defaultSummaryModel;
      if (requestedModel && ALLOWED_SUMMARY_MODELS.has(requestedModel as GeminiSummaryModel)) {
        modelName = requestedModel as GeminiSummaryModel;
      }

      const numberedBody = paragraphs.map((p: string, i: number) => `[${i + 1}] ${p}`).join('\n\n');
      const { response, usedModel } = await generateWithSummaryFallback(ai, modelName, (model) => ({
        model,
        contents: `目标语言：${langNames[targetLang]}\n\n原标题：${title}\n\n原文段落（共 ${paragraphs.length} 段）：\n${numberedBody}`,
        config: {
          systemInstruction: `你是资深科技与商业出版物翻译专家。请将标题和每个编号段落准确、忠实、自然地翻译为目标语言，严格返回 JSON：
- translatedTitle: 翻译后的标题
- translatedParagraphs: 与原文段落一一对应的字符串数组（长度必须严格等于 ${paragraphs.length}，不要合并或遗漏段落，不要在译文中保留 [1] 编号前缀）`,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              translatedTitle: { type: Type.STRING },
              translatedParagraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['translatedTitle', 'translatedParagraphs'],
          },
        },
      }));

      const parsed = JSON.parse((response.text ?? '{}').trim());
      const translatedParagraphs: string[] = Array.isArray(parsed.translatedParagraphs)
        ? parsed.translatedParagraphs.map((s: unknown) => String(s ?? '').trim())
        : [];

      const translation: ArticleTranslation = {
        targetLang,
        translatedTitle: String(parsed.translatedTitle || title).trim(),
        translatedParagraphs:
          translatedParagraphs.length > 0 ? translatedParagraphs : [String(parsed.translatedTitle || '')],
        engineUsed: 'gemini',
        modelName: usedModel,
        runtimeLabel: `Cloud Gemini (${usedModel})`,
        translatedAt: new Date().toISOString(),
      };

      if (articleId) {
        adminStore.updateArticle(articleId, { translation });
      }

      res.json(translation);
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // =========================================================================
  // DECOUPLED SERVER WEB ADMIN PANEL APIs (Protected by CF D1 Auth Allowlist)
  // =========================================================================

  app.get('/api/admin/auth/status', async (req, res) => {
    const authEnv = getCfAuthEnvFromProcess();
    const posthogEnv = getPostHogEnvFromProcess();
    const result = await resolveAuthenticatedMember(req);
    const hasAdminRole = result.ok && (result.member.role === 'admin' || result.member.role === 'editor');
    res.json({
      authMode: 'cf-d1-auth-allowlist',
      cfAuthUrl: authEnv.cfAuthUrl,
      posthogConfigured: Boolean(posthogEnv.posthogIngestApiKey),
      localTestKeyEnabled: isLocalTestKeyEnabled(authEnv),
      configured: true,
      needsSetup: false,
      source: 'cf-d1-auth',
      authenticated: hasAdminRole,
      user: result.ok
        ? {
            id: result.member.id,
            email: result.member.email,
            displayName: result.member.displayName,
            role: result.member.role,
            authMethod: result.identity.authMethod,
          }
        : undefined,
    });
  });

  app.post('/api/admin/auth/verify', async (req, res) => {
    const authEnv = getCfAuthEnvFromProcess();
    const accessToken =
      typeof req.body?.accessToken === 'string' && req.body.accessToken.trim()
        ? req.body.accessToken.trim()
        : typeof req.body?.idToken === 'string' && req.body.idToken.trim()
          ? req.body.idToken.trim()
          : extractBearerToken(req);
    const localTestKey =
      typeof req.body?.localTestKey === 'string' && req.body.localTestKey.trim()
        ? req.body.localTestKey.trim()
        : typeof req.headers['x-local-test-key'] === 'string'
          ? req.headers['x-local-test-key'].trim()
          : undefined;

    let identity: VerifiedIdentity | null = null;
    try {
      if (localTestKey) {
        identity = verifyLocalTestKey(localTestKey, authEnv);
        if (!identity && !accessToken) {
          res.status(401).json({
            error: isLocalTestKeyEnabled(authEnv)
              ? '本地测试通信密钥不正确。'
              : '服务端未启用本地测试通信密钥，请使用已授权的 Cloudflare Auth 账号登录。',
          });
          return;
        }
      }
      if (!identity && accessToken) {
        identity = await verifyCfAuthAccessToken(accessToken, authEnv);
      }
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'CF Auth 身份验证失败。',
      });
      return;
    }

    if (!identity) {
      res.status(401).json({ error: '请提供有效的 Cloudflare Auth 登录凭证。' });
      return;
    }

    const member = adminStore.findActiveMemberByEmail(identity.email);
    if (!member) {
      res.status(403).json({
        error: `该账号（${identity.email}）尚未加入服务端可访问成员列表，请联系管理员添加。`,
      });
      return;
    }
    if (member.role !== 'admin' && member.role !== 'editor') {
      res.status(403).json({
        error: `当前账号（${member.email}）角色为 ${member.role}，无权访问服务端管理面板。`,
      });
      return;
    }

    adminStore.syncAuthenticatedFirebaseUser({
      uid: identity.uid,
      email: identity.email,
      displayName: identity.displayName || member.displayName,
    });

    res.json({
      authenticated: true,
      user: {
        id: member.id,
        email: member.email,
        displayName: member.displayName,
        role: member.role,
        authMethod: identity.authMethod,
      },
    });
  });

  app.post('/api/admin/auth/logout', (_req, res) => {
    res.json({ ok: true });
  });

  // Lightweight Admin Overview (KPI summaries + first-page metadata only; long lists lazy-load via paginated endpoints)
  app.get('/api/admin/overview', requireAdminAuth, (req, res) => {
    const targetUserId =
      typeof req.query.userId === 'string' && req.query.userId.trim()
        ? req.query.userId.trim()
        : DEFAULT_ADMIN_USER_ID;
    const firstRanked = adminStore.getPaginatedRankedFeed(true, targetUserId, 1, 10);
    const firstArticles = adminStore.getPaginatedArticles({ page: 1, pageSize: 10 });
    const firstSubs = adminStore.getPaginatedSubscriptions(1, 8);
    const allUsers = adminStore.getUsers();
    const scheduler = adminStore.getSchedulerConfig();
    const traffic = trafficTracker.getOverview(allUsers);
    res.json({
      targetUserId,
      recommenderParams: adminStore.getRecommenderParams(targetUserId),
      rankedArticles: firstRanked.items,
      rankedTotal: firstRanked.total,
      articles: firstArticles.items,
      articleCounts: adminStore.getArticleCountsSummary(),
      subscriptions: firstSubs.items,
      subscriptionsTotal: firstSubs.total,
      recommendedSources: adminStore.getRecommendedSources(targetUserId),
      readingEvents: adminStore.getReadingEvents(targetUserId).slice(0, 20),
      users: allUsers,
      usersTotal: allUsers.length,
      cloudConfig: adminStore.getCloudAIConfig(),
      schedulerConfig: {
        ...scheduler,
        logs: scheduler.logs.slice(0, 8),
      },
      lifecycleConfig: adminStore.getLifecycleConfig(),
      storageStats: adminStore.getStorageStats(),
      trafficOverview: {
        ...traffic,
        recentLogs: traffic.recentLogs.slice(0, 10),
      },
    });
  });

  // Paginated & Lazy-Loaded Admin Lists
  app.get('/api/admin/articles', requireAdminAuth, (req, res) => {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 10;
    const search = typeof req.query.search === 'string' ? req.query.search : '';
    const filter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    res.json(adminStore.getPaginatedArticles({ page, pageSize, search, filter }));
  });

  app.get('/api/admin/recommender/ranked', requireAdminAuth, (req, res) => {
    const targetUserId =
      typeof req.query.userId === 'string' && req.query.userId.trim()
        ? req.query.userId.trim()
        : DEFAULT_ADMIN_USER_ID;
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 10;
    res.json(adminStore.getPaginatedRankedFeed(true, targetUserId, page, pageSize));
  });

  app.get('/api/admin/subscriptions', requireAdminAuth, (req, res) => {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 8;
    res.json(adminStore.getPaginatedSubscriptions(page, pageSize));
  });

  app.get('/api/admin/users', requireAdminAuth, (req, res) => {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 10;
    res.json(adminStore.getPaginatedUsers(page, pageSize));
  });

  app.get('/api/admin/scheduler/logs', requireAdminAuth, (req, res) => {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 8;
    res.json(adminStore.getPaginatedSchedulerLogs(page, pageSize));
  });

  app.get('/api/admin/traffic/logs', requireAdminAuth, (req, res) => {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 10;
    const overview = trafficTracker.getOverview(adminStore.getUsers());
    res.json(paginateList(overview.recentLogs, page, pageSize));
  });

  // Article Lifecycle & Compression Storage Control
  app.put('/api/admin/lifecycle/config', requireAdminAuth, (req, res) => {
    const lifecycleConfig = adminStore.updateLifecycleConfig(req.body ?? {});
    res.json({
      lifecycleConfig,
      storageStats: adminStore.getStorageStats(),
    });
  });

  app.post('/api/admin/lifecycle/run', requireAdminAuth, (_req, res) => {
    const result = adminStore.runLifecycleAndCompression();
    res.json({
      ...result,
      articles: adminStore.getAllArticles(),
    });
  });

  // Server Inbound/Outbound Traffic Management (Per-User Outbound Attribution)
  app.get('/api/admin/traffic', requireAdminAuth, (_req, res) => {
    res.json({
      trafficOverview: trafficTracker.getOverview(adminStore.getUsers()),
    });
  });

  app.post('/api/admin/traffic/reset', requireAdminAuth, (_req, res) => {
    trafficTracker.reset();
    res.json({
      trafficOverview: trafficTracker.getOverview(adminStore.getUsers()),
    });
  });

  app.put('/api/admin/recommender/config', requireAdminAuth, (req, res) => {
    const targetUserId =
      typeof req.body?.userId === 'string' && req.body.userId.trim()
        ? req.body.userId.trim()
        : DEFAULT_ADMIN_USER_ID;
    const updated = adminStore.updateRecommenderParams(req.body?.params ?? req.body ?? {}, targetUserId);
    res.json({
      targetUserId,
      recommenderParams: updated,
      rankedArticles: adminStore.getRankedFeed(true, targetUserId),
    });
  });

  app.delete('/api/admin/recommender/events', requireAdminAuth, (req, res) => {
    const targetUserId =
      typeof req.query.userId === 'string' && req.query.userId.trim()
        ? req.query.userId.trim()
        : DEFAULT_ADMIN_USER_ID;
    adminStore.clearReadingEvents(targetUserId);
    res.json({
      targetUserId,
      readingEvents: [],
      rankedArticles: adminStore.getRankedFeed(true, targetUserId),
    });
  });

  // Scheduler & Incremental Fetching Control
  app.put('/api/admin/scheduler/config', requireAdminAuth, (req, res) => {
    const updated = adminStore.updateSchedulerConfig(req.body ?? {});
    syncSchedulerTimer();
    res.json({ schedulerConfig: updated });
  });

  app.post('/api/admin/scheduler/run-now', requireAdminAuth, async (_req, res) => {
    const schedulerConfig = await runScheduledFetchCycle('manual');
    res.json({
      schedulerConfig,
      articles: adminStore.getAllArticles(),
      subscriptions: adminStore.getSubscriptions(),
    });
  });

  // Content Management
  app.patch('/api/admin/content/articles/:id', requireAdminAuth, (req, res) => {
    const updated = adminStore.updateArticle(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: '未找到对应文章。' });
      return;
    }
    res.json({ article: updated, rankedArticles: adminStore.getRankedFeed(true) });
  });

  app.delete('/api/admin/content/articles/:id', requireAdminAuth, (req, res) => {
    const ok = adminStore.deleteArticle(req.params.id);
    if (!ok) {
      res.status(404).json({ error: '文章不存在。' });
      return;
    }
    res.json({ ok: true, articles: adminStore.getAllArticles() });
  });

  app.patch('/api/admin/content/subscriptions/:id', requireAdminAuth, (req, res) => {
    const updated = adminStore.updateSubscription(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: '订阅源不存在。' });
      return;
    }
    res.json({ subscription: updated });
  });

  app.post('/api/admin/content/subscriptions/:id/refresh', requireAdminAuth, async (req, res) => {
    const sub = adminStore.getSubscriptionById(req.params.id);
    if (!sub) {
      res.status(404).json({ error: '订阅源不存在。' });
      return;
    }
    try {
      const cfg = adminStore.getSchedulerConfig();
      const result = await ingestSourceMultiMode({
        url: sub.url,
        fetchMode: sub.fetchMode ?? 'rss',
        fetchFullContent: sub.fetchFullContent ?? cfg.fetchFullContent,
        existingSeenUrls: sub.seenUrls ?? [],
        existingRecipe: req.body?.regenerateRecipe ? undefined : sub.scraperRecipe,
        sourceId: sub.id,
        sourceName: sub.name,
        category: sub.category,
      });
      const appended = adminStore.appendArticlesToSubscription(
        sub.id,
        result.newArticles,
        result.statusMessage,
        result.recipe,
      );
      res.json({
        subscription: adminStore.getSubscriptionById(sub.id),
        addedArticlesCount: appended.addedCount,
        skippedDuplicates: result.skippedDuplicates + appended.skippedCount,
        fullTextFetchedCount: result.fullTextFetchedCount,
        statusMessage: result.statusMessage,
        articles: adminStore.getAllArticles(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '增量刷新失败。' });
    }
  });

  app.delete('/api/admin/content/subscriptions/:id', requireAdminAuth, (req, res) => {
    const ok = adminStore.deleteSubscription(req.params.id);
    if (!ok) {
      res.status(404).json({ error: '订阅源不存在。' });
      return;
    }
    res.json({ ok: true, subscriptions: adminStore.getSubscriptions() });
  });

  // User Management (admin role only)
  app.post('/api/admin/users', requireAdminAuth, requireOwnerAdminRole, (req, res) => {
    try {
      const user = adminStore.addUser({
        displayName: String(req.body?.displayName ?? ''),
        email: String(req.body?.email ?? ''),
        role: req.body?.role ?? 'reader',
      });
      res.json({ user, users: adminStore.getUsers() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '创建用户失败。' });
    }
  });

  app.patch('/api/admin/users/:id', requireAdminAuth, requireOwnerAdminRole, (req, res) => {
    try {
      const updated = adminStore.updateUser(req.params.id, req.body ?? {});
      if (!updated) {
        res.status(404).json({ error: '用户不存在。' });
        return;
      }
      res.json({ user: updated, users: adminStore.getUsers() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新用户失败。' });
    }
  });

  app.delete('/api/admin/users/:id', requireAdminAuth, requireOwnerAdminRole, (req, res) => {
    try {
      const ok = adminStore.deleteUser(req.params.id);
      if (!ok) {
        res.status(404).json({ error: '用户不存在。' });
        return;
      }
      res.json({ ok: true, users: adminStore.getUsers() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '删除用户失败。' });
    }
  });

  // Cloud AI & API Key Routing Config (admin role only)
  app.put('/api/admin/cloud-config', requireAdminAuth, requireOwnerAdminRole, (req, res) => {
    const updated = adminStore.updateCloudAIConfig(req.body ?? {});
    res.json({ cloudConfig: updated });
  });

  // Vite Dev / Prod Static Serving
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
    syncSchedulerTimer();
  });
}

startServer().catch((err) => {
  console.error('Failed to start FolioStream server:', err);
  process.exit(1);
});
