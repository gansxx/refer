import type {
  Article,
  InteractionType,
  RankedArticle,
  ReadingEvent,
  RecommenderParams,
} from '../types.ts';

export const INTERACTION_WEIGHTS: Record<InteractionType, number> = {
  bookmark: 3.0,
  like: 2.5,
  summarize: 2.0,
  view: 1.0,
  dismiss: -2.5,
};

export const DEFAULT_READ_PENALTY = 0.75;

export const DEFAULT_RECOMMENDER_PARAMS: RecommenderParams = {
  mmrLambda: 0.72,
  timeDecayRate: 0.08,
  freshnessWeight: 0.32,
  readPenalty: DEFAULT_READ_PENALTY,
  explorationAlpha: 0.18,
  topicBoosts: {
    'AI 前沿': 0.8,
    '系统工程': 0.5,
    '芯片硬件': 0.3,
    '产品设计': 0.2,
    '能源科学': 0.1,
    '行业观察': 0.0,
  },
};

export interface AlgorithmReference {
  id: string;
  name: string;
  paperOrOrigin: string;
  roleInPipeline: string;
  formula: string;
  whySelected: string;
}

export const ALGORITHM_REFERENCES: AlgorithmReference[] = [
  {
    id: 'nrms-mind',
    name: 'NRMS / MIND 注意力用户画像建模',
    paperOrOrigin: 'Wu et al., EMNLP 2019 (Microsoft Research, MIND News Benchmark)',
    roleInPipeline: '阶段一：长短期阅读兴趣编码',
    formula: 'u = Σ softmax(α_t · w_event) · v_article',
    whySelected: '针对资讯流场景，区分收藏/点赞/精读/跳过等不同隐式反馈强度，并通过历史时间衰减捕捉短期热点漂移与长期兴趣偏好。',
  },
  {
    id: 'tfidf-cosine',
    name: '双语 TF-IDF + 余弦语义匹配',
    paperOrOrigin: 'Salton & Buckley (经典信息检索向量空间模型，支持中英双语 N-gram)',
    roleInPipeline: '阶段二：精准主题与关键词相关性计算',
    formula: 'Sim(u, d) = (u · d) / (‖u‖ · ‖d‖)',
    whySelected: '在浏览器与轻量服务端均可毫秒级实时计算，对中英文技术术语、专有名词和跨源文章具备极高的召回精度与可解释性。',
  },
  {
    id: 'time-decay',
    name: '指数时间衰减函数 (Exponential Time Decay)',
    paperOrOrigin: '新闻推荐与时效性排序标准模型',
    roleInPipeline: '阶段二：新闻时效性与新鲜度加权',
    formula: 'Freshness(d) = exp(-λ · Δt_days)',
    whySelected: 'RSS 与社交媒体资讯具有强时效性，指数衰减确保最新高价值动态优先浮现，同时允许深度长文通过质量先验保持长尾曝光。',
  },
  {
    id: 'linucb',
    name: 'LinUCB / UCB1 上下文老虎机探索机制',
    paperOrOrigin: 'Li et al., WWW 2010 (Yahoo! News Contextual Bandit)',
    roleInPipeline: '阶段二：探索与利用平衡（破除信息茧房）',
    formula: 'Bonus(c) = α · √(ln(N + 2) / (n_c + 1))',
    whySelected: '对用户较少接触但高质量的订阅领域给予可控的置信上界探索加分，避免冷启动失效与推荐结果陷入单一主题茧房。',
  },
  {
    id: 'mmr',
    name: '最大边际相关性重排 (MMR)',
    paperOrOrigin: 'Carbonell & Goldstein, SIGIR 1998',
    roleInPipeline: '阶段三：终排多样性去重优化',
    formula: 'MMR = argmax [ θ · Rel(d_i) - (1 - θ) · max_{d_j∈S} Sim(d_i, d_j) ]',
    whySelected: '在最终展示序列中动态惩罚与已选文章高度雷同的内容，确保首页推荐流兼具高相关性与跨主题、跨订阅源的阅读视野。',
  },
];

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'can', 'will',
  'about', 'into', 'more', 'than', 'when', 'what', 'how', 'why', 'who',
  '的', '了', '在', '是', '和', '与', '对', '中', '为', '将', '也', '以', '及',
  '到', '上', '下', '之', '不', '这', '那', '一个', '我们', '可以', '通过',
]);

/**
 * Bilingual tokenizer supporting English words (len >= 2) and Chinese 2-char bigrams + key unigrams.
 */
export function tokenizeText(text: string): string[] {
  if (!text) return [];
  const normalized = text.toLowerCase();
  const tokens: string[] = [];

  // English / alphanumeric terms
  const latinMatches = normalized.match(/[a-z0-9][a-z0-9+#.-]{1,}/g) ?? [];
  for (const word of latinMatches) {
    if (!STOP_WORDS.has(word) && word.length >= 2) {
      tokens.push(word);
    }
  }

  // Chinese sequences -> bigrams for crisp phrase discrimination
  const cjkSegments = normalized.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const seg of cjkSegments) {
    if (seg.length === 1) {
      if (!STOP_WORDS.has(seg)) tokens.push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        const bigram = seg.slice(i, i + 2);
        if (!STOP_WORDS.has(bigram)) {
          tokens.push(bigram);
        }
      }
    }
  }

  return tokens;
}

export type SparseVector = Map<string, number>;

function getArticleFeatureText(article: Article): string {
  const tagText = article.tags.join(' ');
  const summaryText = article.aiSummary?.summary ?? '';
  // Title & category weighted higher by repetition
  return `${article.title} ${article.title} ${article.category} ${tagText} ${tagText} ${article.excerpt} ${summaryText}`;
}

export function buildTfIdfVectors(articles: Article[]): Map<string, SparseVector> {
  const docCount = Math.max(articles.length, 1);
  const docFreq = new Map<string, number>();
  const termCountsByDoc = new Map<string, Map<string, number>>();

  for (const article of articles) {
    const tokens = tokenizeText(getArticleFeatureText(article));
    const counts = new Map<string, number>();
    const seen = new Set<string>();
    for (const token of tokens) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
      if (!seen.has(token)) {
        seen.add(token);
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
      }
    }
    termCountsByDoc.set(article.id, counts);
  }

  const vectors = new Map<string, SparseVector>();
  for (const article of articles) {
    const counts = termCountsByDoc.get(article.id) ?? new Map<string, number>();
    const totalTerms = Array.from(counts.values()).reduce((acc, v) => acc + v, 0) || 1;
    const vec: SparseVector = new Map();
    for (const [term, count] of counts.entries()) {
      const tf = count / totalTerms;
      const df = docFreq.get(term) ?? 1;
      const idf = Math.log((docCount + 1) / (df + 1)) + 1;
      vec.set(term, tf * idf);
    }
    vectors.set(article.id, vec);
  }

  return vectors;
}

export function cosineSimilarity(a: SparseVector, b: SparseVector): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (const val of a.values()) normA += val * val;
  for (const val of b.values()) normB += val * val;

  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const [key, val] of smaller.entries()) {
    const other = larger.get(key);
    if (other !== undefined) {
      dot += val * other;
    }
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function computeFreshnessScore(
  publishedAtIso: string,
  nowMs: number,
  decayRate: number,
): number {
  const pubMs = Date.parse(publishedAtIso);
  if (Number.isNaN(pubMs)) return 0.5;
  const ageDays = Math.max(0, (nowMs - pubMs) / (1000 * 60 * 60 * 24));
  return Math.exp(-Math.max(0, decayRate) * ageDays);
}

export function computeExplorationBonus(
  categoryInteractionCount: number,
  totalInteractions: number,
  alpha: number,
): number {
  if (alpha <= 0) return 0;
  const numerator = Math.log(Math.max(totalInteractions, 0) + 2);
  const raw = alpha * Math.sqrt(numerator / (Math.max(categoryInteractionCount, 0) + 1));
  return Math.min(0.45, raw);
}

function computeQualityPrior(article: Article): number {
  if (article.aiSummary?.qualityScore !== undefined) {
    return Math.max(0.2, Math.min(1, article.aiSummary.qualityScore / 100));
  }
  // Editorial depth heuristic: concise tweets vs thoughtful 4-12 min essays
  const mins = Math.max(1, article.readMinutes);
  if (mins >= 4 && mins <= 15) return 0.82;
  if (mins >= 2) return 0.72;
  return 0.62;
}

function buildUserAttentionVector(
  articlesById: Map<string, Article>,
  vectors: Map<string, SparseVector>,
  events: ReadingEvent[],
  nowMs: number,
): {
  userVector: SparseVector;
  categoryAffinity: Map<string, number>;
  tagAffinity: Map<string, number>;
  categoryExposure: Map<string, number>;
  dismissedIds: Set<string>;
} {
  const userVector: SparseVector = new Map();
  const categoryAffinity = new Map<string, number>();
  const tagAffinity = new Map<string, number>();
  const categoryExposure = new Map<string, number>();
  const dismissedIds = new Set<string>();

  for (const event of events) {
    const evMs = Date.parse(event.timestamp);
    const ageDays = Number.isNaN(evMs) ? 0 : Math.max(0, (nowMs - evMs) / (1000 * 60 * 60 * 24));
    // Short-term interest attention decays gently over 14 days
    const recencyAttention = Math.exp(-0.08 * ageDays);
    const effectiveWeight = event.weight * recencyAttention;

    categoryExposure.set(event.category, (categoryExposure.get(event.category) ?? 0) + 1);
    categoryAffinity.set(
      event.category,
      (categoryAffinity.get(event.category) ?? 0) + effectiveWeight,
    );

    for (const tag of event.tags) {
      const key = tag.toLowerCase();
      tagAffinity.set(key, (tagAffinity.get(key) ?? 0) + effectiveWeight);
    }

    if (event.eventType === 'dismiss') {
      dismissedIds.add(event.articleId);
    }

    const articleVec = vectors.get(event.articleId);
    if (articleVec) {
      for (const [term, val] of articleVec.entries()) {
        userVector.set(term, (userVector.get(term) ?? 0) + val * effectiveWeight);
      }
    } else if (articlesById.has(event.articleId)) {
      const tokens = tokenizeText(event.articleTitle);
      for (const token of tokens) {
        userVector.set(token, (userVector.get(token) ?? 0) + 0.2 * effectiveWeight);
      }
    }
  }

  return { userVector, categoryAffinity, tagAffinity, categoryExposure, dismissedIds };
}

function buildRecommendationReason(
  article: Article,
  contentRelevance: number,
  freshness: number,
  explorationBonus: number,
  mmrPenalty: number,
  readPenalty: number,
): string {
  if (article.read && readPenalty > 0) {
    return '已读高权重降权 · 优先为你呈现未读新内容';
  }
  if (contentRelevance >= 0.72) {
    return `深度契合你在「${article.category}」的近期研读偏好`;
  }
  if (explorationBonus >= 0.16 && contentRelevance >= 0.35) {
    return `LinUCB 跨界探索推荐 · 拓展「${article.category}」视野`;
  }
  if (freshness >= 0.88) {
    return `高时效精选 · 来自 ${article.sourceName}`;
  }
  if (mmrPenalty < 0.05) {
    return `MMR 多样性优选 · 补充不同视角的深度内容`;
  }
  return `综合质量与兴趣匹配推荐 · ${article.category}`;
}

function deterministicRefreshJitter(articleId: string, refreshSeed: number): number {
  let h = (refreshSeed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < articleId.length; i++) {
    h = Math.imul(h ^ articleId.charCodeAt(i), 2654435761) >>> 0;
  }
  h = ((h ^ (h >>> 16)) * 2246822507) >>> 0;
  // Map to [-1, +1]
  return ((h % 10000) / 5000) - 1;
}

/**
 * Multi-Stage Hybrid Recommender:
 * 1. TF-IDF + NRMS-style attention profile relevance
 * 2. Exponential time decay freshness with explicit configurable `freshnessWeight`
 * 3. LinUCB exploration bonus
 * 4. Editorial quality prior + unread recency preference
 * 5. MMR iterative diversity re-ranking + per-refresh exploration reset seed
 */
export function rankArticles(
  articles: Article[],
  events: ReadingEvent[],
  params: RecommenderParams = DEFAULT_RECOMMENDER_PARAMS,
  nowMs: number = Date.now(),
  options?: { refreshSeed?: number },
): RankedArticle[] {
  if (articles.length === 0) return [];

  const articlesById = new Map(articles.map((a) => [a.id, a]));
  const vectors = buildTfIdfVectors(articles);
  const { userVector, categoryAffinity, tagAffinity, categoryExposure, dismissedIds } =
    buildUserAttentionVector(articlesById, vectors, events, nowMs);

  const totalInteractions = events.length;
  const maxCatAffinity = Math.max(
    1,
    ...Array.from(categoryAffinity.values()).map((v) => Math.abs(v)),
  );
  const maxTagAffinity = Math.max(
    1,
    ...Array.from(tagAffinity.values()).map((v) => Math.abs(v)),
  );

  // Explicit recency weight (time factor) blended with relevance, quality, and exploration
  const wFreshness = Math.max(
    0.1,
    Math.min(0.6, typeof params.freshnessWeight === 'number' ? params.freshnessWeight : 0.32),
  );
  const remainingWeight = 1 - wFreshness;
  const wRelevance = remainingWeight * 0.58;
  const wQuality = remainingWeight * 0.24;
  const wExplore = remainingWeight * 0.18;
  const readPenaltyCoeff = Math.max(
    0,
    Math.min(
      0.95,
      typeof params.readPenalty === 'number' && !Number.isNaN(params.readPenalty)
        ? params.readPenalty
        : DEFAULT_READ_PENALTY,
    ),
  );
  const refreshSeed = options?.refreshSeed && options.refreshSeed > 0 ? options.refreshSeed : 0;

  // Stage 1-2: Base utility score per candidate
  const candidates = articles
    .filter((a) => !a.dismissed && !dismissedIds.has(a.id))
    .map((article) => {
      const vec = vectors.get(article.id) ?? new Map<string, number>();
      const cosSim = Math.max(0, cosineSimilarity(userVector, vec));

      const catScoreRaw = categoryAffinity.get(article.category) ?? 0;
      const catNorm = Math.max(-0.5, Math.min(1, catScoreRaw / maxCatAffinity));

      const tagScoreSum = article.tags.reduce((sum, tag) => {
        return sum + (tagAffinity.get(tag.toLowerCase()) ?? 0);
      }, 0);
      const tagNorm =
        article.tags.length > 0
          ? Math.max(-0.5, Math.min(1, tagScoreSum / (article.tags.length * maxTagAffinity)))
          : 0;

      const explicitBoost = Math.max(
        -0.5,
        Math.min(1, (params.topicBoosts[article.category] ?? 0) * 0.5),
      );

      // Blend semantic TF-IDF overlap with NRMS-style category/tag affinity + explicit boost
      const hasHistory = totalInteractions > 0;
      const contentRelevance = hasHistory
        ? Math.max(
            0.05,
            Math.min(
              1,
              0.42 * cosSim +
                0.28 * ((catNorm + 1) / 2) +
                0.15 * ((tagNorm + 1) / 2) +
                0.15 * ((explicitBoost + 0.5) / 1.5),
            ),
          )
        : Math.max(0.15, Math.min(1, 0.45 + 0.45 * explicitBoost));

      const freshness = computeFreshnessScore(article.publishedAt, nowMs, params.timeDecayRate);
      const catCount = categoryExposure.get(article.category) ?? 0;
      const explorationBonus = computeExplorationBonus(
        catCount,
        totalInteractions,
        params.explorationAlpha,
      );
      const qualityPrior = computeQualityPrior(article);

      // Per-refresh recommendation reset jitter (scaled down for read items so they cannot overtake unread items)
      const jitterScale = article.read ? 1 - readPenaltyCoeff : 1;
      const refreshDelta =
        refreshSeed > 0
          ? deterministicRefreshJitter(article.id, refreshSeed) * 0.065 * jitterScale
          : 0;

      const rawUtility = Math.max(
        0.05,
        wRelevance * contentRelevance +
          wFreshness * freshness +
          wQuality * qualityPrior +
          wExplore * Math.min(1, explorationBonus * 2.2) +
          refreshDelta,
      );

      let baseUtility = rawUtility;
      let appliedReadPenalty = 0;
      if (article.read && readPenaltyCoeff > 0) {
        baseUtility = Math.max(0.01, rawUtility * (1 - readPenaltyCoeff));
        appliedReadPenalty = Math.max(0, rawUtility - baseUtility);
      }

      return {
        article,
        vec,
        baseUtility,
        contentRelevance,
        freshness,
        explorationBonus,
        qualityPrior,
        readPenalty: appliedReadPenalty,
      };
    });

  // Stage 3: MMR (Maximal Marginal Relevance) greedy diversity re-ranking
  const lambda = Math.max(0.1, Math.min(1, params.mmrLambda));
  const remaining = [...candidates];
  const selected: RankedArticle[] = [];

  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestMmrScore = -Infinity;
    let bestPenalty = 0;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let maxSim = 0;
      for (const picked of selected) {
        const pickedVec = vectors.get(picked.article.id) ?? new Map<string, number>();
        const textSim = cosineSimilarity(cand.vec, pickedVec);
        const sameCategoryBonus = cand.article.category === picked.article.category ? 0.35 : 0;
        const sameSourceBonus = cand.article.sourceId === picked.article.sourceId ? 0.2 : 0;
        const pairSim = Math.min(1, textSim * 0.65 + sameCategoryBonus + sameSourceBonus);
        if (pairSim > maxSim) maxSim = pairSim;
      }

      const readMmrDemotion = cand.article.read ? readPenaltyCoeff * 0.45 : 0;
      const mmrScore = lambda * cand.baseUtility - (1 - lambda) * maxSim - readMmrDemotion;
      if (mmrScore > bestMmrScore) {
        bestMmrScore = mmrScore;
        bestIndex = i;
        bestPenalty = (1 - lambda) * maxSim;
      }
    }

    const [chosen] = remaining.splice(bestIndex, 1);
    const normalizedDisplayScore = Math.max(
      0.05,
      Math.min(0.99, chosen.baseUtility - bestPenalty * 0.35),
    );

    selected.push({
      article: chosen.article,
      finalScore: Number(normalizedDisplayScore.toFixed(3)),
      breakdown: {
        contentRelevance: Number(chosen.contentRelevance.toFixed(3)),
        freshness: Number(chosen.freshness.toFixed(3)),
        explorationBonus: Number(chosen.explorationBonus.toFixed(3)),
        qualityPrior: Number(chosen.qualityPrior.toFixed(3)),
        readPenalty: Number(chosen.readPenalty.toFixed(3)),
        mmrPenalty: Number(bestPenalty.toFixed(3)),
      },
      reason: buildRecommendationReason(
        chosen.article,
        chosen.contentRelevance,
        chosen.freshness,
        chosen.explorationBonus,
        bestPenalty,
        chosen.readPenalty,
      ),
    });
  }

  return selected;
}

/**
 * Computes summarized user interest profile across categories for visualization.
 */
export function computeInterestProfile(
  events: ReadingEvent[],
  topicBoosts: Record<string, number>,
): Array<{ category: string; score: number; interactions: number }> {
  const categories = new Set<string>([
    ...Object.keys(topicBoosts),
    ...events.map((e) => e.category),
  ]);

  const result = Array.from(categories).map((category) => {
    const catEvents = events.filter((e) => e.category === category);
    const eventScore = catEvents.reduce((sum, ev) => sum + ev.weight, 0);
    const explicit = topicBoosts[category] ?? 0;
    const raw = Math.max(0, Math.min(100, Math.round(45 + eventScore * 7 + explicit * 22)));
    return {
      category,
      score: raw,
      interactions: catEvents.length,
    };
  });

  return result.sort((a, b) => b.score - a.score);
}
