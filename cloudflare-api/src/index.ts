/**
 * FolioStream Decoupled Backend API — Cloudflare Workers + D1
 * Auth: Local CF D1 Auth (cf-d1-auth HS256 JWT + live /auth/v1/user session check) + D1 Member Allowlist
 * Analytics: Server-side proxy to deployed analyze_posthog Cloud Run service
 * Local dev bypass: X-Local-Test-Key (strictly disabled in production)
 */
import {
  authenticateRequest,
  isLocalTestKeyEnabled,
  verifyCfAuthAccessToken,
  verifyLocalTestKey,
  type CfAuthEnv,
  type VerifiedIdentity,
} from '../../server/cfAuth.ts';
import {
  captureBackendEvent,
  DEFAULT_SURVEY_APP_ID,
  fetchActiveSurveysFromPostHog,
  forwardEventsToPostHog,
  normalizeAnalyticsBatch,
  normalizeSurveySubmission,
  submitSurveyResponseToPostHog,
  type PostHogEnv,
} from '../../server/posthogClient.ts';
import {
  computeIncrementalNewItems,
  discoverFeedLinksInHtml,
  extractHtmlListingCandidates,
  extractReadableArticleContent,
  inferSourceType,
  isSafeExternalUrl,
  parseFeedXml,
  resolveSocialOrVideoFeedUrl,
} from '../../src/lib/feedParser.ts';
import type {
  Article,
  ArticleTranslation,
  DynamicScraperRecipe,
  FetchMode,
  InteractionType,
  ManagedUser,
  SubscriptionSource,
  TrafficCategory,
  TranslationTargetLang,
} from '../../src/types.ts';
import {
  isScheduledRunDue,
  selectDueSubscriptionsBatch,
} from '../../server/schedulerPolicy.ts';
import { D1FolioStore, DEFAULT_ADMIN_USER_ID, paginateList } from './store.ts';
import {
  analyzeImageWithGeminiRest,
  chatWithGeminiRest,
  summarizeWithGeminiRest,
  translateWithGeminiRest,
} from './gemini.ts';

export interface WorkerEnv {
  DB: D1Database;
  CF_AUTH_SERVICE?: Fetcher;
  CF_AUTH_URL: string;
  CF_AUTH_JWT_ISSUER: string;
  CF_AUTH_JWT_SECRET?: string;
  POSTHOG_URL: string;
  POSTHOG_INGEST_API_KEY?: string;
  ADMIN_OWNER_EMAIL: string;
  ALLOW_LOCAL_TEST_KEY: string;
  LOCAL_DEV_TEST_KEY?: string;
  ALLOWED_ORIGINS: string;
  GEMINI_API_KEY?: string;
}

const CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];
const ALLOWED_INTERACTIONS = new Set<InteractionType>([
  'view',
  'summarize',
  'bookmark',
  'like',
  'dismiss',
]);
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function getAuthEnv(env: WorkerEnv): CfAuthEnv {
  return {
    cfAuthUrl: (env.CF_AUTH_URL || 'https://cf-d1-auth.tesssuunmao.workers.dev').trim(),
    cfAuthJwtIssuer: (env.CF_AUTH_JWT_ISSUER || 'cf-d1-auth').trim(),
    cfAuthJwtSecret: env.CF_AUTH_JWT_SECRET?.trim() || undefined,
    adminOwnerEmail: (env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com').trim().toLowerCase(),
    allowLocalTestKey: String(env.ALLOW_LOCAL_TEST_KEY || '').toLowerCase() === 'true',
    localDevTestKey: env.LOCAL_DEV_TEST_KEY || '',
    fetcher: env.CF_AUTH_SERVICE
      ? (input, init) => env.CF_AUTH_SERVICE!.fetch(input, init)
      : undefined,
  };
}

function getPostHogEnv(env: WorkerEnv): PostHogEnv {
  return {
    posthogUrl: (
      env.POSTHOG_URL || 'https://posthog-web-analytics-154630058653.us-central1.run.app'
    ).trim(),
    posthogIngestApiKey: env.POSTHOG_INGEST_API_KEY?.trim() || undefined,
    serviceEnv: 'production',
  };
}

function getCorsHeaders(request: Request, env: WorkerEnv): Record<string, string> {
  const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
  const allowed = new Set(
    (env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  };
  if (origin && allowed.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] =
      'Content-Type,Authorization,X-User-Id,X-Local-Test-Key,X-Project-Id';
  }
  return headers;
}

function jsonResponse(
  data: unknown,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

function classifyTraffic(pathname: string): TrafficCategory {
  if (pathname.startsWith('/api/admin/')) return 'admin-api';
  if (pathname.startsWith('/api/gemini/')) return 'ai-cloud';
  if (pathname.includes('/fetch-fulltext')) return 'fulltext-delivery';
  if (pathname.startsWith('/api/client/feed') || pathname.startsWith('/api/client/refresh')) {
    return 'feed-sync';
  }
  return 'other';
}

async function fetchSafeExternal(
  initialUrl: string,
  accept = 'application/rss+xml, application/atom+xml, application/xml, text/html, text/xml;q=0.9, */*;q=0.5',
): Promise<{ text: string; contentType: string; finalUrl: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 3; hop++) {
    const check = isSafeExternalUrl(currentUrl);
    if (!check.safe) {
      throw new Error(check.reason ?? '目标地址未通过安全校验。');
    }
    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FolioStream-Reader/2.5)',
        Accept: accept,
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`重定向 (${res.status}) 缺少目标地址。`);
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    if (!res.ok) throw new Error(`拉取目标页面失败 (HTTP ${res.status})`);
    const text = await res.text();
    return {
      text: text.length > 2_500_000 ? text.slice(0, 2_500_000) : text,
      contentType: res.headers.get('content-type') || '',
      finalUrl: currentUrl,
    };
  }
  throw new Error('目标地址重定向次数过多。');
}

async function ingestSource(params: {
  url: string;
  fetchMode: FetchMode;
  fetchFullContent: boolean;
  maxFullTextPerSource?: number;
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
  const doc = await fetchSafeExternal(resolvedSource.feedUrl);
  const looksLikeXml =
    /<(rss|feed|rdf:rdf)\b/i.test(doc.text.slice(0, 1200)) ||
    doc.contentType.includes('xml') ||
    doc.contentType.includes('rss') ||
    doc.contentType.includes('atom');

  let effectiveMode: FetchMode = params.fetchMode;
  let feedXml: string | null = looksLikeXml ? doc.text : null;

  if (!feedXml && params.fetchMode === 'html-auto') {
    const discovered = discoverFeedLinksInHtml(doc.text, doc.finalUrl);
    if (discovered.length > 0) {
      try {
        const feedDoc = await fetchSafeExternal(discovered[0]);
        if (/<(rss|feed|rdf:rdf)\b/i.test(feedDoc.text.slice(0, 1200))) {
          feedXml = feedDoc.text;
          effectiveMode = 'rss';
        }
      } catch {
        // Fallback to HTML listing extraction
      }
    }
    if (!feedXml) effectiveMode = 'ai-dynamic';
  }

  let fullTextFetchedCount = 0;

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

    const subName = params.sourceName || parsed.feedTitle;
    const baseSourceType = resolvedSource.sourceType || inferSourceType(resolvedSource.feedUrl);
    const enriched: Article[] = [];
    for (let i = 0; i < Math.min(12, newItems.length); i++) {
      const item = newItems[i];
      const isVideoItem = Boolean(item.videoMeta) || baseSourceType === 'video';
      let content = item.content;
      let excerpt = item.excerpt;
      let coverImage = item.coverImage;
      let fullTextFetched = !isVideoItem && content.length >= 600;
      if (isVideoItem) {
        content = content.slice(0, 600);
        fullTextFetched = false;
      } else if (
        params.fetchFullContent &&
        content.length < 600 &&
        fullTextFetchedCount < (params.maxFullTextPerSource ?? 6) &&
        item.url !== doc.finalUrl
      ) {
        try {
          const page = await fetchSafeExternal(item.url, 'text/html,*/*;q=0.8');
          const extracted = extractReadableArticleContent(page.text, page.finalUrl);
          if (!extracted.isLikelyListingPage && extracted.content.length > content.length + 120) {
            content = extracted.content;
            excerpt = extracted.excerpt || excerpt;
            fullTextFetched = true;
            fullTextFetchedCount++;
          }
          if (!coverImage && extracted.coverImage) coverImage = extracted.coverImage;
        } catch {
          // Keep RSS excerpt
        }
      }
      enriched.push({
        id: `art-${params.sourceId}-${Date.now()}-${i}`,
        sourceId: params.sourceId,
        sourceName: subName,
        sourceType: isVideoItem ? 'video' : item.socialMeta ? 'social' : baseSourceType,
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
        readMinutes: Math.max(2, Math.min(25, Math.round(content.length / 320))),
        published: true,
        read: false,
      });
    }
    return {
      resolvedTitle: subName,
      resolvedDescription: parsed.feedDescription || 'RSS 订阅源',
      effectiveMode: 'rss',
      newArticles: enriched,
      skippedDuplicates: skippedCount,
      fullTextFetchedCount,
      statusMessage: `RSS 抓取完成：新增 ${enriched.length} 篇（全文补全 ${fullTextFetchedCount} 篇，跳过重复 ${skippedCount} 篇）`,
    };
  }

  const candidates = extractHtmlListingCandidates(
    doc.text,
    doc.finalUrl,
    params.existingRecipe?.linkPattern,
  );
  if (candidates.length === 0) {
    throw new Error('未能从该网页提取到有效文章链接。');
  }
  const pageTitleMatch = doc.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const siteTitle =
    params.sourceName ||
    pageTitleMatch?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 80) ||
    new URL(doc.finalUrl).hostname;
  const recipe: DynamicScraperRecipe = params.existingRecipe ?? {
    strategy: '启发式 HTML 列表增量检测：仅对未收录的新链接拉取正文',
    listItemHint: 'main a, article a',
    titleRule: '提取锚文本与页面 og:title',
    linkPattern: '',
    contentSelectorHint: 'article, main, p',
    dedupeKey: 'url',
    generatedScriptPreview: '// Safe Incremental Scraper Recipe (No eval)',
    generatedAt: new Date().toISOString(),
  };

  const { newItems, skippedCount } = computeIncrementalNewItems(
    candidates.slice(0, 8),
    params.existingSeenUrls,
  );
  const crawled: Article[] = [];
  for (let i = 0; i < Math.min(5, newItems.length); i++) {
    const item = newItems[i];
    try {
      const page = await fetchSafeExternal(item.url, 'text/html,*/*;q=0.8');
      const extracted = extractReadableArticleContent(page.text, page.finalUrl);
      const finalContent = extracted.content || item.snippet;
      fullTextFetchedCount++;
      crawled.push({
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
        tags: [params.category, '网页增量抓取'],
        readMinutes: Math.max(2, Math.min(25, Math.round(finalContent.length / 320))),
        published: true,
        read: false,
      });
    } catch {
      // Skip single failed URL
    }
  }
  return {
    resolvedTitle: siteTitle,
    resolvedDescription: recipe.strategy,
    effectiveMode: 'ai-dynamic',
    recipe,
    newArticles: crawled,
    skippedDuplicates: skippedCount,
    fullTextFetchedCount,
    statusMessage: `网页增量抓取完成：新增 ${crawled.length} 篇，跳过 ${skippedCount} 篇旧文`,
  };
}

function getEffectiveUserId(
  member: ManagedUser,
  url: URL,
  body?: Record<string, unknown>,
): string {
  if (member.role === 'admin' || member.role === 'editor') {
    const fromQuery = (url.searchParams.get('userId') || '').trim();
    const fromBody = typeof body?.userId === 'string' ? body.userId.trim() : '';
    if (fromQuery) return fromQuery;
    if (fromBody) return fromBody;
  }
  return member.id;
}

async function resolveAuth(
  request: Request,
  env: WorkerEnv,
  store: D1FolioStore,
): Promise<
  | { ok: true; identity: VerifiedIdentity; member: ManagedUser }
  | { ok: false; status: 401 | 403; error: string }
> {
  const authEnv = getAuthEnv(env);
  const authorization = request.headers.get('Authorization') || undefined;
  const localTestKey = request.headers.get('X-Local-Test-Key') || undefined;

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
    return { ok: false, status: 401, error: '请先使用已授权的 Cloudflare Auth 账号登录。' };
  }
  const member = await store.findActiveMemberByEmail(identity.email);
  if (!member) {
    return {
      ok: false,
      status: 403,
      error: `该账号（${identity.email}）尚未加入服务端可访问成员列表，请联系管理员添加。`,
    };
  }
  return { ok: true, identity, member };
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function runScheduledFetchCycle(
  env: WorkerEnv,
  store: D1FolioStore,
  trigger: 'scheduled' | 'manual',
  nowMs: number = Date.now(),
): Promise<{
  skipped: boolean;
  schedulerConfig: Awaited<ReturnType<D1FolioStore['getSchedulerConfig']>>;
}> {
  await store.ensureSeeded();
  const cfg = await store.getSchedulerConfig();
  if (trigger === 'scheduled' && !isScheduledRunDue(cfg, nowMs)) {
    return { skipped: true, schedulerConfig: cfg };
  }

  const lockOwner = `${trigger}-${nowMs}-${Math.random().toString(36).slice(2, 7)}`;
  const locked = await store.acquireSchedulerLock(lockOwner);
  if (!locked) {
    return { skipped: true, schedulerConfig: cfg };
  }

  try {
    const dueSubs = selectDueSubscriptionsBatch(await store.getSubscriptions(), 8);
    let newArticlesAdded = 0;
    let skippedDuplicates = 0;
    let fullTextFetched = 0;
    let autoSummarizedCount = 0;
    const errors: string[] = [];

    for (const sub of dueSubs) {
      try {
        const shouldFetchFull =
          sub.sourceType === 'video' ? false : (sub.fetchFullContent ?? cfg.fetchFullContent);
        const res = await ingestSource({
          url: sub.url,
          fetchMode: sub.fetchMode ?? 'rss',
          fetchFullContent: shouldFetchFull,
          maxFullTextPerSource: 2,
          existingSeenUrls: sub.seenUrls ?? [],
          existingRecipe: sub.scraperRecipe,
          sourceId: sub.id,
          sourceName: sub.name,
          category: sub.category,
        });
        const appended = await store.appendArticlesToSubscription(
          sub.id,
          res.newArticles,
          res.statusMessage,
          res.recipe,
        );
        newArticlesAdded += appended.addedCount;
        skippedDuplicates += res.skippedDuplicates + appended.skippedCount;
        fullTextFetched += res.fullTextFetchedCount;

        if (cfg.autoSummarizeNew && env.GEMINI_API_KEY && autoSummarizedCount < 2) {
          for (const art of res.newArticles) {
            if (autoSummarizedCount >= 2) break;
            try {
              const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
              const summary = await summarizeWithGeminiRest(env.GEMINI_API_KEY, {
                title: art.title,
                content: art.content,
                sourceName: art.sourceName,
                model: cloudCfg.defaultSummaryModel,
              });
              await store.updateArticle(art.id, {
                aiSummary: summary,
                category: summary.category,
                tags: summary.tags,
              });
              autoSummarizedCount += 1;
            } catch {
              // Non-fatal auto-summarize failure
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '抓取失败';
        errors.push(`${sub.name}: ${msg}`);
        await store.updateSubscription(sub.id, {
          lastFetchedAt: new Date(nowMs).toISOString(),
          lastFetchStatus: `上次抓取失败：${msg.slice(0, 80)}`,
        });
      }
    }

    if ((await store.getLifecycleConfig()).autoCleanupEnabled) {
      await store.runLifecycleAndCompression();
    }

    const schedulerConfig = await store.recordFetchRunLog({
      id: `run-${Date.now()}`,
      timestamp: new Date(nowMs).toISOString(),
      trigger,
      sourcesChecked: dueSubs.length,
      newArticlesAdded,
      skippedDuplicates,
      fullTextFetched,
      errors: errors.slice(0, 8),
    });
    return { skipped: false, schedulerConfig };
  } finally {
    await store.releaseSchedulerLock(lockOwner);
  }
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    const store = new D1FolioStore(env.DB, env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com');
    ctx.waitUntil(
      runScheduledFetchCycle(env, store, 'scheduled', controller.scheduledTime).then(
        () => undefined,
      ),
    );
  },

  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const cors = getCorsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const store = new D1FolioStore(env.DB, env.ADMIN_OWNER_EMAIL || 'gansxxzhgo@gmail.com');
    const authEnv = getAuthEnv(env);
    const posthogEnv = getPostHogEnv(env);

    try {
      await store.ensureSeeded();

      // ---------- Public Health, Analytics Proxy & Auth Endpoints ----------
      if (pathname === '/api/health' && method === 'GET') {
        const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
        const scheduler = await store.getSchedulerConfig();
        return jsonResponse(
          {
            ok: true,
            runtime: 'cloudflare-workers-d1',
            architecture: 'client-server-decoupled',
            authMode: 'cf-d1-auth-allowlist',
            cfAuthUrl: authEnv.cfAuthUrl,
            posthogUrl: posthogEnv.posthogUrl,
            posthogConfigured: Boolean(posthogEnv.posthogIngestApiKey),
            localTestKeyEnabled: isLocalTestKeyEnabled(authEnv),
            geminiConfigured: cloudCfg.apiKeyConfigured,
            schedulerEnabled: scheduler.enabled,
          },
          200,
          cors,
        );
      }

      if (pathname === '/api/analytics/capture' && method === 'POST') {
        const body = await readJsonBody(request);
        let authedEmail: string | undefined;
        const authRes = await resolveAuth(request, env, store);
        if (authRes.ok) {
          authedEmail = authRes.member.email;
        }
        const events = normalizeAnalyticsBatch(body, {
          authenticatedEmail: authedEmail,
          serviceEnv: 'production',
          origin: request.headers.get('Origin') || undefined,
        });
        const forwarded = await forwardEventsToPostHog(events, posthogEnv);
        return jsonResponse(
          {
            ok: forwarded.ok,
            received: events.length,
            forwarded: forwarded.forwarded,
            posthogStatus: forwarded.status,
            ...(forwarded.error ? { error: forwarded.error } : {}),
          },
          forwarded.ok ? 200 : 502,
          cors,
        );
      }

      if (pathname === '/api/analytics/surveys/active' && method === 'GET') {
        const appId = (url.searchParams.get('app_id') || DEFAULT_SURVEY_APP_ID).trim();
        const result = await fetchActiveSurveysFromPostHog(posthogEnv, appId);
        return jsonResponse(
          {
            ok: true,
            appId: appId || DEFAULT_SURVEY_APP_ID,
            source: result.source,
            surveys: result.surveys,
          },
          200,
          cors,
        );
      }

      if (pathname === '/api/analytics/surveys/responses' && method === 'POST') {
        const body = await readJsonBody(request);
        let authedEmail: string | undefined;
        const authRes = await resolveAuth(request, env, store);
        if (authRes.ok) {
          authedEmail = authRes.member.email;
        }
        const submission = normalizeSurveySubmission(body, {
          authenticatedEmail: authedEmail,
          serviceEnv: posthogEnv.serviceEnv,
          origin: request.headers.get('Origin') || undefined,
        });
        if (!submission) {
          return jsonResponse({ ok: false, error: '请填写需求标题或具体建议内容。' }, 400, cors);
        }
        const projectId = request.headers.get('X-Project-Id')?.trim() || undefined;
        const forwarded = await submitSurveyResponseToPostHog(
          submission,
          posthogEnv,
          undefined,
          projectId,
        );
        return jsonResponse(
          {
            ok: forwarded.ok,
            demand: forwarded.demand ?? null,
            survey: forwarded.survey ?? null,
            posthogStatus: forwarded.status,
            ...(forwarded.error ? { error: forwarded.error } : {}),
          },
          forwarded.ok ? 200 : 502,
          cors,
        );
      }

      if (pathname === '/api/admin/auth/status' && method === 'GET') {
        const authRes = await resolveAuth(request, env, store);
        const isAdmin =
          authRes.ok && (authRes.member.role === 'admin' || authRes.member.role === 'editor');
        return jsonResponse(
          {
            authMode: 'cf-d1-auth-allowlist',
            cfAuthUrl: authEnv.cfAuthUrl,
            posthogConfigured: Boolean(posthogEnv.posthogIngestApiKey),
            localTestKeyEnabled: isLocalTestKeyEnabled(authEnv),
            configured: true,
            needsSetup: false,
            source: 'cf-d1-auth',
            authenticated: isAdmin,
            user: authRes.ok
              ? {
                  id: authRes.member.id,
                  email: authRes.member.email,
                  displayName: authRes.member.displayName,
                  role: authRes.member.role,
                  authMethod: authRes.identity.authMethod,
                }
              : undefined,
          },
          200,
          cors,
        );
      }

      if (pathname === '/api/admin/auth/verify' && method === 'POST') {
        const body = await readJsonBody(request);
        const authHeader = request.headers.get('Authorization') || '';
        const accessToken =
          typeof body.accessToken === 'string' && body.accessToken.trim()
            ? body.accessToken.trim()
            : typeof body.idToken === 'string' && body.idToken.trim()
              ? body.idToken.trim()
              : authHeader.toLowerCase().startsWith('bearer ')
                ? authHeader.slice(7).trim()
                : '';
        const localTestKey =
          typeof body.localTestKey === 'string' && body.localTestKey.trim()
            ? body.localTestKey.trim()
            : request.headers.get('X-Local-Test-Key')?.trim() || '';

        let identity: VerifiedIdentity | null = null;
        try {
          if (localTestKey) {
            identity = verifyLocalTestKey(localTestKey, authEnv);
            if (!identity && !accessToken) {
              return jsonResponse(
                {
                  error: isLocalTestKeyEnabled(authEnv)
                    ? '本地测试通信密钥不正确。'
                    : '生产环境未启用本地测试通信密钥，请使用已授权的 Cloudflare Auth 账号登录。',
                },
                401,
                cors,
              );
            }
          }
          if (!identity && accessToken) {
            identity = await verifyCfAuthAccessToken(accessToken, authEnv);
          }
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'CF Auth 身份验证失败。' },
            401,
            cors,
          );
        }
        if (!identity) {
          return jsonResponse({ error: '请提供有效的 Cloudflare Auth 登录凭证。' }, 401, cors);
        }
        const member = await store.findActiveMemberByEmail(identity.email);
        if (!member) {
          ctx.waitUntil(
            captureBackendEvent(posthogEnv, {
              event: 'auth_denied_not_allowlisted',
              distinctId: identity.email,
              properties: { surface: 'admin-panel', auth_method: identity.authMethod },
            }).catch(() => undefined),
          );
          return jsonResponse(
            {
              error: `该账号（${identity.email}）尚未加入服务端可访问成员列表，请联系管理员添加。`,
            },
            403,
            cors,
          );
        }
        if (member.role !== 'admin' && member.role !== 'editor') {
          return jsonResponse(
            { error: `当前账号（${member.email}）角色为 ${member.role}，无权访问管理面板。` },
            403,
            cors,
          );
        }
        await store.syncAuthenticatedMember({
          email: identity.email,
          displayName: identity.displayName || member.displayName,
        });
        ctx.waitUntil(
          captureBackendEvent(posthogEnv, {
            event: 'admin_auth_verified',
            distinctId: member.email,
            properties: { role: member.role, auth_method: identity.authMethod },
          }).catch(() => undefined),
        );
        return jsonResponse(
          {
            authenticated: true,
            user: {
              id: member.id,
              email: member.email,
              displayName: member.displayName,
              role: member.role,
              authMethod: identity.authMethod,
            },
          },
          200,
          cors,
        );
      }

      if (pathname === '/api/admin/auth/logout' && method === 'POST') {
        return jsonResponse({ ok: true }, 200, cors);
      }

      // ---------- All remaining /api/* routes require CF Auth Allowlist ----------
      if (!pathname.startsWith('/api/')) {
        return jsonResponse({ error: 'Not Found' }, 404, cors);
      }

      const authRes = await resolveAuth(request, env, store);
      if (!authRes.ok) {
        return jsonResponse({ error: authRes.error }, authRes.status, cors);
      }
      const { member, identity } = authRes;
      const isAdminRoute = pathname.startsWith('/api/admin/');
      if (isAdminRoute && member.role !== 'admin' && member.role !== 'editor') {
        return jsonResponse(
          { error: `当前账号（${member.email}）无权访问管理台接口。` },
          403,
          cors,
        );
      }

      const body = method === 'POST' || method === 'PUT' || method === 'PATCH'
        ? await readJsonBody(request)
        : {};
      const userId = getEffectiveUserId(member, url, body);

      const respondAndTrack = (payload: unknown, status = 200) => {
        const res = jsonResponse(payload, status, cors);
        if (!pathname.startsWith('/api/admin/traffic')) {
          const bytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
          ctx.waitUntil(
            store
              .recordTraffic({
                direction: 'outbound',
                category: classifyTraffic(pathname),
                bytes,
                userId: isAdminRoute ? 'admin-console' : userId,
                label: `${method} ${pathname}`,
              })
              .catch(() => undefined),
          );
        }
        return res;
      };

      // ---------- Client APIs ----------
      if (pathname === '/api/client/user/sync' && method === 'POST') {
        const synced = await store.syncAuthenticatedMember({
          email: identity.email,
          displayName:
            typeof body.displayName === 'string' && body.displayName.trim()
              ? body.displayName.trim()
              : identity.displayName || member.displayName,
        });
        if (!synced) {
          return jsonResponse({ error: '账号不在可访问成员列表中。' }, 403, cors);
        }
        return respondAndTrack({ user: synced });
      }

      if (pathname === '/api/client/feed' && method === 'GET') {
        const [rankedArticles, subscriptions, cloudCfg] = await Promise.all([
          store.getRankedFeed(false, userId),
          store.getSubscriptions(),
          store.getCloudAIConfig(env.GEMINI_API_KEY),
        ]);
        ctx.waitUntil(
          captureBackendEvent(posthogEnv, {
            event: 'feed_loaded',
            distinctId: member.email,
            properties: { articles_count: rankedArticles.length, subscriptions_count: subscriptions.length },
          }).catch(() => undefined),
        );
        return respondAndTrack({
          userId,
          rankedArticles,
          subscriptions,
          cloudPolicy: {
            enableCloudFallback: cloudCfg.enableCloudFallback,
            defaultSummaryModel: cloudCfg.defaultSummaryModel,
            defaultChatModel: cloudCfg.defaultChatModel,
            apiKeyConfigured: cloudCfg.apiKeyConfigured,
          },
        });
      }

      if (pathname === '/api/client/recommended-sources' && method === 'GET') {
        return respondAndTrack({
          userId,
          recommendedSources: await store.getRecommendedSources(userId),
        });
      }

      if (pathname === '/api/client/refresh' && method === 'POST') {
        const refreshSeed = await store.resetUserRecommendationRefresh(userId);
        const force = Boolean(body.force);
        const sourceIdFilter =
          typeof body.sourceId === 'string' && body.sourceId.trim() ? body.sourceId.trim() : undefined;
        let checkedSources = 0;
        const newArticleIds: string[] = [];

        if (force) {
          const enabledSubs = (await store.getSubscriptions()).filter(
            (s) => s.enabled && (!sourceIdFilter || s.id === sourceIdFilter),
          );
          for (const sub of enabledSubs.slice(0, 4)) {
            checkedSources += 1;
            try {
              const res = await ingestSource({
                url: sub.url,
                fetchMode: sub.fetchMode ?? 'rss',
                fetchFullContent: false,
                existingSeenUrls: sub.seenUrls ?? [],
                existingRecipe: sub.scraperRecipe,
                sourceId: sub.id,
                sourceName: sub.name,
                category: sub.category,
              });
              const appended = await store.appendArticlesToSubscription(
                sub.id,
                res.newArticles,
                res.statusMessage,
                res.recipe,
              );
              for (const art of res.newArticles.slice(0, appended.addedCount)) {
                newArticleIds.push(art.id);
              }
            } catch {
              // Non-fatal single source failure
            }
          }
        }

        const [rankedArticles, subs] = await Promise.all([
          store.getRankedFeed(false, userId),
          store.getSubscriptions(),
        ]);
        return respondAndTrack({
          checkedSources,
          newArticlesCount: newArticleIds.length,
          newArticleIds,
          checkedAt: new Date().toISOString(),
          throttled: !force,
          recommendationsReset: true,
          refreshSeed,
          message:
            newArticleIds.length > 0
              ? `已重置推荐并检查 ${checkedSources} 个订阅源，发现 ${newArticleIds.length} 篇新文章`
              : `已重置推荐并按最新时效重排`,
          rankedArticles,
          subscriptions: subs.filter((s) => s.enabled),
        });
      }

      if (pathname === '/api/client/events' && method === 'POST') {
        const articleId = typeof body.articleId === 'string' ? body.articleId.trim() : '';
        const eventType = body.eventType as InteractionType;
        if (!articleId || !ALLOWED_INTERACTIONS.has(eventType)) {
          return jsonResponse({ error: '无效的阅读行为事件参数。' }, 400, cors);
        }
        const event = await store.recordReadingEvent({ userId, articleId, eventType });
        if (!event) return jsonResponse({ error: '未找到对应文章。' }, 404, cors);
        ctx.waitUntil(
          captureBackendEvent(posthogEnv, {
            event: `article_${eventType}`,
            distinctId: member.email,
            properties: { article_id: articleId, category: event.category },
          }).catch(() => undefined),
        );
        return respondAndTrack({
          userId,
          event,
          rankedArticles: await store.getRankedFeed(false, userId),
        });
      }

      const readMatch = pathname.match(/^\/api\/client\/articles\/([^/]+)\/read$/);
      if (readMatch && method === 'POST') {
        const articleId = decodeURIComponent(readMatch[1]);
        const read = typeof body.read === 'boolean' ? body.read : true;
        const updated = await store.setUserArticleRead(articleId, read, userId);
        if (!updated) return jsonResponse({ error: '文章不存在。' }, 404, cors);
        return respondAndTrack({ article: updated });
      }

      if (pathname === '/api/client/articles/mark-all-read' && method === 'POST') {
        const sourceId = typeof body.sourceId === 'string' ? body.sourceId : undefined;
        const markedCount = await store.markAllRead(sourceId, userId);
        return respondAndTrack({
          markedCount,
          rankedArticles: await store.getRankedFeed(false, userId),
        });
      }

      const fullTextMatch = pathname.match(/^\/api\/client\/articles\/([^/]+)\/fetch-fulltext$/);
      if (fullTextMatch && method === 'POST') {
        const articleId = decodeURIComponent(fullTextMatch[1]);
        const art = await store.getArticleById(articleId);
        if (!art) return jsonResponse({ error: '文章不存在。' }, 404, cors);
        if (art.sourceType === 'video' || art.videoMeta?.metadataOnly) {
          return jsonResponse({ error: '视频订阅仅保留元信息，不抓取视频文件。' }, 400, cors);
        }
        if (!art.url) return jsonResponse({ error: '缺少原文链接。' }, 400, cors);
        const page = await fetchSafeExternal(art.url, 'text/html,*/*;q=0.8');
        const extracted = extractReadableArticleContent(page.text, page.finalUrl);
        if (extracted.isLikelyListingPage) {
          return jsonResponse(
            { error: '当前链接为站点首页或列表页，无法提取单篇文章正文。' },
            422,
            cors,
          );
        }
        if (!extracted.content || extracted.content.length < 100) {
          return jsonResponse({ error: '未能提取到有效正文。' }, 422, cors);
        }
        await store.updateArticle(art.id, {
          content: extracted.content,
          excerpt: extracted.excerpt || art.excerpt,
          coverImage: art.coverImage || extracted.coverImage,
          fullTextFetched: true,
          readMinutes: Math.max(2, Math.min(25, Math.round(extracted.content.length / 320))),
        });
        return respondAndTrack({
          article: await store.getUserArticleById(art.id, userId),
          paragraphsCount: extracted.paragraphsCount,
        });
      }

      const summaryMatch = pathname.match(/^\/api\/client\/articles\/([^/]+)\/summary$/);
      if (summaryMatch && method === 'POST') {
        const articleId = decodeURIComponent(summaryMatch[1]);
        const aiSummary = body.aiSummary as Article['aiSummary'];
        if (!aiSummary || typeof aiSummary.summary !== 'string') {
          return jsonResponse({ error: '无效的摘要数据结构。' }, 400, cors);
        }
        const updated = await store.updateArticle(articleId, {
          category: typeof aiSummary.category === 'string' ? aiSummary.category : undefined,
          tags: Array.isArray(aiSummary.tags) ? aiSummary.tags.map(String) : undefined,
          aiSummary,
        });
        if (!updated) return jsonResponse({ error: '文章不存在。' }, 404, cors);
        await store.recordReadingEvent({ userId, articleId, eventType: 'summarize' });
        return respondAndTrack({ article: updated });
      }

      const transMatch = pathname.match(/^\/api\/client\/articles\/([^/]+)\/translation$/);
      if (transMatch && method === 'POST') {
        const articleId = decodeURIComponent(transMatch[1]);
        const translation = body.translation as ArticleTranslation | undefined;
        if (!translation || typeof translation.translatedTitle !== 'string') {
          return jsonResponse({ error: '无效的译文数据结构。' }, 400, cors);
        }
        const updated = await store.updateArticle(articleId, { translation });
        if (!updated) return jsonResponse({ error: '文章不存在。' }, 404, cors);
        return respondAndTrack({ article: updated });
      }

      if (pathname === '/api/client/articles/vision-archive' && method === 'POST') {
        const art = body.article as Article | undefined;
        if (!art || typeof art.title !== 'string' || !art.title.trim()) {
          return jsonResponse({ error: '缺少归档文章标题。' }, 400, cors);
        }
        const saved = await store.addArticle({
          ...art,
          id: `art-vision-${Date.now()}`,
          sourceId: 'vision-archive',
          sourceName: '图文识图归档',
          sourceType: 'blog',
          published: true,
          fullTextFetched: true,
        });
        await store.recordReadingEvent({ userId, articleId: saved.id, eventType: 'bookmark' });
        return respondAndTrack({
          article: saved,
          rankedArticles: await store.getRankedFeed(false, userId),
        });
      }

      if (pathname === '/api/feeds/fetch' && method === 'POST') {
        const targetUrl = typeof body.url === 'string' ? body.url.trim() : '';
        if (!targetUrl) return jsonResponse({ error: '请输入有效的订阅源或网页 URL。' }, 400, cors);
        const requestedMode = body.fetchMode as FetchMode | undefined;
        const fetchMode: FetchMode =
          requestedMode === 'rss' || requestedMode === 'html-auto' || requestedMode === 'ai-dynamic'
            ? requestedMode
            : 'html-auto';
        const fetchFullContent = typeof body.fetchFullContent === 'boolean' ? body.fetchFullContent : true;
        const category = CATEGORIES.includes(String(body.category)) ? String(body.category) : '行业观察';
        const subId = `sub-${Date.now()}`;
        const result = await ingestSource({
          url: targetUrl,
          fetchMode,
          fetchFullContent,
          existingSeenUrls: [],
          sourceId: subId,
          sourceName: typeof body.name === 'string' ? body.name.trim() : undefined,
          category,
        });
        if (body.saveToServer) {
          const resolvedUrlInfo = resolveSocialOrVideoFeedUrl(targetUrl);
          const sourceType =
            body.sourceType === 'rss' ||
            body.sourceType === 'blog' ||
            body.sourceType === 'social' ||
            body.sourceType === 'video'
              ? body.sourceType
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
          const addedCount = await store.addSubscription(newSub, result.newArticles);
          return respondAndTrack({
            subscription: newSub,
            addedArticlesCount: addedCount,
            fullTextFetchedCount: result.fullTextFetchedCount,
            effectiveMode: result.effectiveMode,
            recipe: result.recipe,
            statusMessage: result.statusMessage,
            rankedArticles: await store.getRankedFeed(false, userId),
            subscriptions: await store.getSubscriptions(),
            recommendedSources: await store.getRecommendedSources(userId),
          });
        }
        return respondAndTrack({
          feedTitle: result.resolvedTitle,
          feedDescription: result.resolvedDescription,
          inferredSourceType: inferSourceType(targetUrl),
          effectiveMode: result.effectiveMode,
          recipe: result.recipe,
          items: result.newArticles,
        });
      }

      // ---------- Gemini Cloud AI Routes ----------
      if (pathname === '/api/gemini/summarize' && method === 'POST') {
        const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
        const title = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : '';
        const content = typeof body.content === 'string' ? body.content.trim().slice(0, 12000) : '';
        if (!title || !content) return jsonResponse({ error: '缺少标题或正文内容。' }, 400, cors);
        const result = await summarizeWithGeminiRest(env.GEMINI_API_KEY, {
          title,
          content,
          sourceName: typeof body.sourceName === 'string' ? body.sourceName : '',
          model: (body.deepMode ? 'gemini-4-neon' : cloudCfg.defaultSummaryModel) as typeof cloudCfg.defaultSummaryModel,
        });
        if (typeof body.articleId === 'string' && body.articleId.trim()) {
          await store.updateArticle(body.articleId.trim(), {
            category: result.category,
            tags: result.tags,
            aiSummary: result,
          });
          await store.recordReadingEvent({
            userId,
            articleId: body.articleId.trim(),
            eventType: 'summarize',
          });
        }
        return respondAndTrack(result);
      }

      if (pathname === '/api/gemini/translate' && method === 'POST') {
        const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const paragraphs = Array.isArray(body.paragraphs)
          ? body.paragraphs.map((p) => String(p ?? '').trim()).filter(Boolean).slice(0, 32)
          : [];
        const targetLang: TranslationTargetLang =
          body.targetLang === 'en' || body.targetLang === 'ja' ? body.targetLang : 'zh-CN';
        if (!title || paragraphs.length === 0) {
          return jsonResponse({ error: '缺少待翻译内容。' }, 400, cors);
        }
        const translation = await translateWithGeminiRest(env.GEMINI_API_KEY, {
          title,
          paragraphs,
          targetLang,
          model: cloudCfg.defaultSummaryModel,
        });
        if (typeof body.articleId === 'string' && body.articleId.trim()) {
          await store.updateArticle(body.articleId.trim(), { translation });
        }
        return respondAndTrack(translation);
      }

      if (pathname === '/api/gemini/chat' && method === 'POST') {
        const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
        const rawMessages = Array.isArray(body.messages) ? body.messages : [];
        const valid = rawMessages
          .filter(
            (m): m is { role: 'user' | 'model'; content: string } =>
              Boolean(m && (m.role === 'user' || m.role === 'model') && typeof m.content === 'string'),
          )
          .slice(-20);
        if (valid.length === 0) return jsonResponse({ error: '请输入对话内容。' }, 400, cors);
        const model = typeof body.model === 'string' ? body.model : cloudCfg.defaultChatModel;
        const reply = await chatWithGeminiRest(env.GEMINI_API_KEY, {
          messages: valid,
          model,
          systemInstruction: '你是「墨流 FolioStream」的专业资讯研读助手，请用结构化中文清晰回答。',
        });
        return respondAndTrack(reply);
      }

      if (pathname === '/api/gemini/chat/stream' && method === 'POST') {
        const cloudCfg = await store.getCloudAIConfig(env.GEMINI_API_KEY);
        const rawMessages = Array.isArray(body.messages) ? body.messages : [];
        const valid = rawMessages
          .filter(
            (m): m is { role: 'user' | 'model'; content: string } =>
              Boolean(m && (m.role === 'user' || m.role === 'model') && typeof m.content === 'string'),
          )
          .slice(-20);
        if (valid.length === 0) return jsonResponse({ error: '请输入对话内容。' }, 400, cors);
        const model = typeof body.model === 'string' ? body.model : cloudCfg.defaultChatModel;
        const reply = await chatWithGeminiRest(env.GEMINI_API_KEY, {
          messages: valid,
          model,
          systemInstruction: '你是「墨流 FolioStream」的专业资讯研读助手，请用结构化 Markdown 中文清晰回答。',
        });
        const sse = [
          `data: ${JSON.stringify({ type: 'meta', model: reply.model })}`,
          `data: ${JSON.stringify({ type: 'delta', text: reply.reply })}`,
          `data: ${JSON.stringify({ type: 'done', model: reply.model, timestamp: reply.timestamp })}`,
          '',
        ].join('\n\n');
        return new Response(sse, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            ...cors,
          },
        });
      }

      if (pathname === '/api/gemini/analyze-image' && method === 'POST') {
        const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
        const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';
        if (!imageBase64 || !ALLOWED_IMAGE_MIMES.has(mimeType)) {
          return jsonResponse({ error: '请上传有效的图片文件。' }, 400, cors);
        }
        const prompt =
          typeof body.prompt === 'string' && body.prompt.trim()
            ? body.prompt.trim().slice(0, 1000)
            : '请全面解析这张图片的核心信息并给出结构化摘要。';
        const analysis = await analyzeImageWithGeminiRest(env.GEMINI_API_KEY, {
          imageBase64,
          mimeType,
          prompt,
        });
        return respondAndTrack(analysis);
      }

      // ---------- Admin APIs ----------
      if (pathname === '/api/admin/overview' && method === 'GET') {
        const targetUserId = (url.searchParams.get('userId') || DEFAULT_ADMIN_USER_ID).trim();
        const [
          recommenderParams,
          allRanked,
          firstArticles,
          articleCounts,
          allSubs,
          recommendedSources,
          readingEvents,
          users,
          cloudConfig,
          schedulerConfig,
          lifecycleConfig,
          storageStats,
          trafficOverview,
        ] = await Promise.all([
          store.getRecommenderParams(targetUserId),
          store.getRankedFeed(true, targetUserId),
          store.getPaginatedArticles({ page: 1, pageSize: 10 }),
          store.getArticleCountsSummary(),
          store.getSubscriptions(),
          store.getRecommendedSources(targetUserId),
          store.getReadingEvents(targetUserId),
          store.getUsers(),
          store.getCloudAIConfig(env.GEMINI_API_KEY),
          store.getSchedulerConfig(),
          store.getLifecycleConfig(),
          store.getStorageStats(),
          store.getTrafficOverview(),
        ]);
        return respondAndTrack({
          targetUserId,
          recommenderParams,
          rankedArticles: allRanked.slice(0, 10),
          rankedTotal: allRanked.length,
          articles: firstArticles.items,
          articleCounts,
          subscriptions: allSubs.slice(0, 8),
          subscriptionsTotal: allSubs.length,
          recommendedSources,
          readingEvents: readingEvents.slice(0, 20),
          users,
          usersTotal: users.length,
          cloudConfig,
          schedulerConfig: { ...schedulerConfig, logs: schedulerConfig.logs.slice(0, 8) },
          lifecycleConfig,
          storageStats,
          trafficOverview: { ...trafficOverview, recentLogs: trafficOverview.recentLogs.slice(0, 10) },
        });
      }

      if (pathname === '/api/admin/articles' && method === 'GET') {
        return respondAndTrack(
          await store.getPaginatedArticles({
            page: Number(url.searchParams.get('page')) || 1,
            pageSize: Number(url.searchParams.get('pageSize')) || 10,
            search: url.searchParams.get('search') || '',
            filter: url.searchParams.get('filter') || 'all',
          }),
        );
      }

      if (pathname === '/api/admin/recommender/ranked' && method === 'GET') {
        const targetUserId = (url.searchParams.get('userId') || DEFAULT_ADMIN_USER_ID).trim();
        const ranked = await store.getRankedFeed(true, targetUserId);
        return respondAndTrack(
          paginateList(
            ranked,
            Number(url.searchParams.get('page')) || 1,
            Number(url.searchParams.get('pageSize')) || 10,
          ),
        );
      }

      if (pathname === '/api/admin/recommender/config' && method === 'PUT') {
        const targetUserId =
          typeof body.userId === 'string' && body.userId.trim()
            ? body.userId.trim()
            : DEFAULT_ADMIN_USER_ID;
        const paramsObj =
          body.params && typeof body.params === 'object'
            ? (body.params as Record<string, unknown>)
            : body;
        const updated = await store.updateRecommenderParams(paramsObj, targetUserId);
        return respondAndTrack({
          targetUserId,
          recommenderParams: updated,
          rankedArticles: await store.getRankedFeed(true, targetUserId),
        });
      }

      if (pathname === '/api/admin/recommender/events' && method === 'DELETE') {
        const targetUserId = (url.searchParams.get('userId') || DEFAULT_ADMIN_USER_ID).trim();
        await store.clearReadingEvents(targetUserId);
        return respondAndTrack({
          targetUserId,
          readingEvents: [],
          rankedArticles: await store.getRankedFeed(true, targetUserId),
        });
      }

      if (pathname === '/api/admin/subscriptions' && method === 'GET') {
        const subs = await store.getSubscriptions();
        return respondAndTrack(
          paginateList(
            subs,
            Number(url.searchParams.get('page')) || 1,
            Number(url.searchParams.get('pageSize')) || 8,
          ),
        );
      }

      if (pathname === '/api/admin/users' && method === 'GET') {
        const users = await store.getUsers();
        return respondAndTrack(
          paginateList(
            users,
            Number(url.searchParams.get('page')) || 1,
            Number(url.searchParams.get('pageSize')) || 10,
          ),
        );
      }

      if (pathname === '/api/admin/users' && method === 'POST') {
        if (member.role !== 'admin') {
          return jsonResponse({ error: '仅系统管理员（admin）可新增可访问成员。' }, 403, cors);
        }
        const user = await store.addUser({
          displayName: String(body.displayName ?? ''),
          email: String(body.email ?? ''),
          role: body.role === 'admin' || body.role === 'editor' ? body.role : 'reader',
        });
        ctx.waitUntil(
          captureBackendEvent(posthogEnv, {
            event: 'admin_member_added',
            distinctId: member.email,
            properties: { target_email: user.email, role: user.role },
          }).catch(() => undefined),
        );
        return respondAndTrack({ user, users: await store.getUsers() });
      }

      const userMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (userMatch && method === 'PATCH') {
        if (member.role !== 'admin') {
          return jsonResponse({ error: '仅系统管理员（admin）可修改成员权限。' }, 403, cors);
        }
        const updated = await store.updateUser(decodeURIComponent(userMatch[1]), body);
        if (!updated) return jsonResponse({ error: '用户不存在。' }, 404, cors);
        return respondAndTrack({ user: updated, users: await store.getUsers() });
      }
      if (userMatch && method === 'DELETE') {
        if (member.role !== 'admin') {
          return jsonResponse({ error: '仅系统管理员（admin）可移除成员。' }, 403, cors);
        }
        const targetId = decodeURIComponent(userMatch[1]);
        const ok = await store.deleteUser(targetId);
        if (!ok) return jsonResponse({ error: '用户不存在。' }, 404, cors);
        ctx.waitUntil(
          captureBackendEvent(posthogEnv, {
            event: 'admin_member_removed',
            distinctId: member.email,
            properties: { target_id: targetId },
          }).catch(() => undefined),
        );
        return respondAndTrack({ ok: true, users: await store.getUsers() });
      }

      if (pathname === '/api/admin/scheduler/config' && method === 'PUT') {
        return respondAndTrack({ schedulerConfig: await store.updateSchedulerConfig(body) });
      }

      if (pathname === '/api/admin/scheduler/logs' && method === 'GET') {
        const cfg = await store.getSchedulerConfig();
        return respondAndTrack(
          paginateList(
            cfg.logs,
            Number(url.searchParams.get('page')) || 1,
            Number(url.searchParams.get('pageSize')) || 8,
          ),
        );
      }

      if (pathname === '/api/admin/scheduler/run-now' && method === 'POST') {
        const { schedulerConfig } = await runScheduledFetchCycle(env, store, 'manual');
        return respondAndTrack({
          schedulerConfig,
          articles: await store.getAllArticles(true),
          subscriptions: await store.getSubscriptions(),
        });
      }

      const artMatch = pathname.match(/^\/api\/admin\/content\/articles\/([^/]+)$/);
      if (artMatch && method === 'PATCH') {
        const updated = await store.updateArticle(decodeURIComponent(artMatch[1]), body);
        if (!updated) return jsonResponse({ error: '未找到对应文章。' }, 404, cors);
        return respondAndTrack({
          article: updated,
          rankedArticles: await store.getRankedFeed(true, DEFAULT_ADMIN_USER_ID),
        });
      }
      if (artMatch && method === 'DELETE') {
        const ok = await store.deleteArticle(decodeURIComponent(artMatch[1]));
        if (!ok) return jsonResponse({ error: '文章不存在。' }, 404, cors);
        return respondAndTrack({ ok: true, articles: await store.getAllArticles(true) });
      }

      const subRefreshMatch = pathname.match(/^\/api\/admin\/content\/subscriptions\/([^/]+)\/refresh$/);
      if (subRefreshMatch && method === 'POST') {
        const subId = decodeURIComponent(subRefreshMatch[1]);
        const sub = await store.getSubscriptionById(subId);
        if (!sub) return jsonResponse({ error: '订阅源不存在。' }, 404, cors);
        const result = await ingestSource({
          url: sub.url,
          fetchMode: sub.fetchMode ?? 'rss',
          fetchFullContent: sub.fetchFullContent ?? true,
          existingSeenUrls: sub.seenUrls ?? [],
          existingRecipe: body.regenerateRecipe ? undefined : sub.scraperRecipe,
          sourceId: sub.id,
          sourceName: sub.name,
          category: sub.category,
        });
        const appended = await store.appendArticlesToSubscription(
          sub.id,
          result.newArticles,
          result.statusMessage,
          result.recipe,
        );
        return respondAndTrack({
          subscription: await store.getSubscriptionById(sub.id),
          addedArticlesCount: appended.addedCount,
          skippedDuplicates: result.skippedDuplicates + appended.skippedCount,
          fullTextFetchedCount: result.fullTextFetchedCount,
          statusMessage: result.statusMessage,
          articles: await store.getAllArticles(true),
        });
      }

      const subMatch = pathname.match(/^\/api\/admin\/content\/subscriptions\/([^/]+)$/);
      if (subMatch && method === 'PATCH') {
        const updated = await store.updateSubscription(decodeURIComponent(subMatch[1]), body);
        if (!updated) return jsonResponse({ error: '订阅源不存在。' }, 404, cors);
        return respondAndTrack({ subscription: updated });
      }
      if (subMatch && method === 'DELETE') {
        const ok = await store.deleteSubscription(decodeURIComponent(subMatch[1]));
        if (!ok) return jsonResponse({ error: '订阅源不存在。' }, 404, cors);
        return respondAndTrack({ ok: true, subscriptions: await store.getSubscriptions() });
      }

      if (pathname === '/api/admin/lifecycle/config' && method === 'PUT') {
        return respondAndTrack({
          lifecycleConfig: await store.updateLifecycleConfig(body),
          storageStats: await store.getStorageStats(),
        });
      }

      if (pathname === '/api/admin/lifecycle/run' && method === 'POST') {
        const result = await store.runLifecycleAndCompression();
        return respondAndTrack({ ...result, articles: await store.getAllArticles(true) });
      }

      if (pathname === '/api/admin/traffic' && method === 'GET') {
        return respondAndTrack({ trafficOverview: await store.getTrafficOverview() });
      }

      if (pathname === '/api/admin/traffic/logs' && method === 'GET') {
        const overview = await store.getTrafficOverview();
        return respondAndTrack(
          paginateList(
            overview.recentLogs,
            Number(url.searchParams.get('page')) || 1,
            Number(url.searchParams.get('pageSize')) || 10,
          ),
        );
      }

      if (pathname === '/api/admin/traffic/reset' && method === 'POST') {
        return respondAndTrack({ trafficOverview: await store.resetTraffic() });
      }

      if (pathname === '/api/admin/cloud-config' && method === 'PUT') {
        if (member.role !== 'admin') {
          return jsonResponse({ error: '仅系统管理员（admin）可修改云端模型路由。' }, 403, cors);
        }
        return respondAndTrack({
          cloudConfig: await store.updateCloudAIConfig(body, env.GEMINI_API_KEY),
        });
      }

      return jsonResponse({ error: `未找到接口：${method} ${pathname}` }, 404, cors);
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : '服务端处理请求失败。' },
        500,
        cors,
      );
    }
  },
} satisfies ExportedHandler<WorkerEnv>;
