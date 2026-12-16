import type { Article } from '../types.ts';

export interface TagCloudItem {
  id: string;
  label: string;
  kind: 'category' | 'tag';
  count: number;
  tier: 1 | 2 | 3;
}

export interface ActiveTagFilter {
  kind: 'category' | 'tag';
  label: string;
}

/**
 * Pure aggregator for the interactive Category & Tag Cloud component.
 * Deduplicates categories and tags per article, counts occurrences, and assigns
 * typographic weight tiers (1..3) proportional to frequency.
 */
export function buildTagCloudItems(
  articles: Article[],
  options?: { maxTags?: number },
): { categories: TagCloudItem[]; tags: TagCloudItem[]; combined: TagCloudItem[] } {
  const maxTags = options?.maxTags ?? 18;
  const catCounts = new Map<string, { label: string; count: number }>();
  const tagCounts = new Map<string, { label: string; count: number }>();

  for (const art of articles) {
    const cat = art.category?.trim();
    if (cat) {
      const key = cat.toLowerCase();
      const prev = catCounts.get(key);
      catCounts.set(key, { label: prev?.label ?? cat, count: (prev?.count ?? 0) + 1 });
    }

    const articleTags = new Set<string>();
    for (const raw of [...(art.tags ?? []), ...(art.aiSummary?.tags ?? [])]) {
      const t = raw.trim();
      if (!t || t.length > 24) continue;
      // Avoid duplicating the exact category string inside the tag list
      if (cat && t.toLowerCase() === cat.toLowerCase()) continue;
      articleTags.add(t);
    }

    const seenKeys = new Set<string>();
    for (const t of articleTags) {
      const key = t.toLowerCase();
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const prev = tagCounts.get(key);
      tagCounts.set(key, { label: prev?.label ?? t, count: (prev?.count ?? 0) + 1 });
    }
  }

  const assignTiers = (
    entries: Array<{ key: string; label: string; count: number }>,
    kind: 'category' | 'tag',
  ): TagCloudItem[] => {
    if (entries.length === 0) return [];
    const maxCount = Math.max(...entries.map((e) => e.count), 1);
    const minCount = Math.min(...entries.map((e) => e.count), 1);
    const span = Math.max(1, maxCount - minCount);

    return entries.map((e) => {
      const ratio = (e.count - minCount) / span;
      const tier: 1 | 2 | 3 =
        maxCount === minCount ? (e.count >= 2 ? 2 : 1) : ratio >= 0.66 ? 3 : ratio >= 0.3 ? 2 : 1;
      return {
        id: `${kind}:${e.key}`,
        label: e.label,
        kind,
        count: e.count,
        tier,
      };
    });
  };

  const sortedCats = Array.from(catCounts.entries())
    .map(([key, val]) => ({ key, ...val }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));

  const sortedTags = Array.from(tagCounts.entries())
    .map(([key, val]) => ({ key, ...val }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
    .slice(0, maxTags);

  const categories = assignTiers(sortedCats, 'category');
  const tags = assignTiers(sortedTags, 'tag');
  return {
    categories,
    tags,
    combined: [...categories, ...tags],
  };
}

export function matchesArticleTagFilter(
  article: Article,
  filter: ActiveTagFilter | null,
): boolean {
  if (!filter) return true;
  const target = filter.label.trim().toLowerCase();
  if (!target) return true;

  if (filter.kind === 'category') {
    return (article.category ?? '').trim().toLowerCase() === target;
  }

  const allTags = [...(article.tags ?? []), ...(article.aiSummary?.tags ?? [])];
  return allTags.some((t) => t.trim().toLowerCase() === target);
}
