import type { Article, RankedArticle } from '../types.ts';

/**
 * Merges an incoming server article snapshot with the client's current article state,
 * guaranteeing that an older in-flight request (e.g. `view` event, auto-summarize closure,
 * or background refresh) can NEVER regress a freshly fetched full-text body back to an
 * earlier short RSS excerpt.
 */
export function mergeArticlePreservingFullText(
  existing: Article | undefined,
  incoming: Article,
): Article {
  if (!existing) return incoming;

  const existingLen = (existing.content || '').length;
  const incomingLen = (incoming.content || '').length;

  const shouldPreserveExistingBody =
    Boolean(existing.fullTextFetched) &&
    (!incoming.fullTextFetched || existingLen > incomingLen + 80);

  return {
    ...incoming,
    content: shouldPreserveExistingBody ? existing.content : incoming.content,
    excerpt: shouldPreserveExistingBody && existing.excerpt ? existing.excerpt : incoming.excerpt,
    fullTextFetched: Boolean(existing.fullTextFetched || incoming.fullTextFetched),
    readMinutes: shouldPreserveExistingBody ? existing.readMinutes : incoming.readMinutes,
    coverImage: incoming.coverImage || existing.coverImage,
    aiSummary: incoming.aiSummary ?? existing.aiSummary,
    translation: incoming.translation ?? existing.translation,
    videoMeta: incoming.videoMeta ?? existing.videoMeta,
    socialMeta: incoming.socialMeta ?? existing.socialMeta,
  };
}

/**
 * Adopts the server's newly ranked order while preserving any locally completed
 * full-text fetches, summaries, or translations that raced with the ranking request.
 */
export function mergeRankedArticlesSafely(
  prev: RankedArticle[],
  next: RankedArticle[],
): RankedArticle[] {
  if (prev.length === 0) return next;
  const prevMap = new Map<string, Article>();
  for (const item of prev) {
    prevMap.set(item.article.id, item.article);
  }
  return next.map((item) => ({
    ...item,
    article: mergeArticlePreservingFullText(prevMap.get(item.article.id), item.article),
  }));
}

/**
 * Applies a state patch against the LATEST article record in `prev` rather than
 * spreading a potentially stale closure captured before an async full-text fetch.
 */
export function patchArticleInRankedList(
  prev: RankedArticle[],
  articleId: string,
  patcher: (current: Article) => Article,
): RankedArticle[] {
  return prev.map((item) =>
    item.article.id === articleId
      ? { ...item, article: patcher(item.article) }
      : item,
  );
}
