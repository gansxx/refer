import React, { useState } from 'react';
import { Bookmark, RefreshCw, Search, Sparkles } from 'lucide-react';
import type { Article, RankedArticle, SourceType } from '../types';

interface Props {
  rankedArticles: RankedArticle[];
  allArticlesCount: number;
  selectedSourceFilter: 'all' | SourceType;
  onSourceFilterChange: (filter: 'all' | SourceType) => void;
  selectedCategory: string;
  onCategoryChange: (cat: string) => void;
  sortMode: 'recommended' | 'latest' | 'bookmarked';
  onSortModeChange: (mode: 'recommended' | 'latest' | 'bookmarked') => void;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  categories: string[];
  summarizingId: string | null;
  onOpenArticle: (article: Article) => void;
  onQuickSummarize: (article: Article) => void;
  onToggleBookmark: (article: Article) => void;
  onOpenAddSubscription: () => void;
}

const SOURCE_LABELS: Record<SourceType, string> = {
  rss: 'RSS',
  blog: '博客',
  social: '社交媒体',
  video: '视频',
};

function formatRelativeTime(iso: string): string {
  const diffHours = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 3600000));
  if (diffHours < 1) return '刚刚';
  if (diffHours < 24) return `${diffHours} 小时前`;
  const days = Math.round(diffHours / 24);
  return `${days} 天前`;
}

const EditorialImage: React.FC<{
  src?: string;
  alt: string;
  category: string;
  sourceName?: string;
  compact?: boolean;
}> = ({ src, alt, category, sourceName, compact = false }) => {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`w-full h-full ${
          compact ? 'min-h-[180px] p-5' : 'min-h-[220px] p-6'
        } bg-[#F3F5F8] flex flex-col justify-between border border-slate-200 rounded-lg relative overflow-hidden`}
      >
        <svg
          aria-hidden="true"
          className="absolute inset-0 w-full h-full opacity-[0.35] pointer-events-none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern id="editorial-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <path d="M 28 0 L 0 0 0 28" fill="none" stroke="#CBD5E1" strokeWidth="0.75" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#editorial-grid)" />
        </svg>
        <div className="relative flex items-center justify-between text-[11px] font-mono text-slate-500">
          <span>{category}</span>
          {sourceName && <span className="truncate max-w-[60%]">{sourceName}</span>}
        </div>
        <span className="relative text-base font-serif font-medium text-slate-800 leading-snug line-clamp-3">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`w-full h-full ${
        compact ? 'min-h-[180px]' : 'min-h-[220px]'
      } object-cover rounded-lg border border-slate-200`}
    />
  );
};

export const FeedWorkspace: React.FC<Props> = ({
  rankedArticles,
  allArticlesCount,
  selectedSourceFilter,
  onSourceFilterChange,
  selectedCategory,
  onCategoryChange,
  sortMode,
  onSortModeChange,
  searchQuery,
  onSearchQueryChange,
  categories,
  summarizingId,
  onOpenArticle,
  onQuickSummarize,
  onToggleBookmark,
  onOpenAddSubscription,
}) => {
  const leadItem = rankedArticles[0];
  const secondaryItems = rankedArticles.slice(1, 5);
  const archiveItems = rankedArticles.slice(5);

  return (
    <div className="space-y-8">
      {/* Workspace Filter & Search Toolbar */}
      <section aria-label="信息流筛选与排序" className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200">
          {/* Source Type Segmented Control */}
          <div className="flex flex-wrap items-center gap-3">
            <div
              className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70"
              role="group"
              aria-label="按订阅源类型筛选"
            >
              {(
                [
                  { id: 'all', label: '全部来源' },
                  { id: 'rss', label: 'RSS' },
                  { id: 'blog', label: '博客' },
                  { id: 'social', label: '社交媒体' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSourceFilterChange(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedSourceFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Sort Segmented Control */}
            <div
              className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70"
              role="group"
              aria-label="排序方式"
            >
              {(
                [
                  { id: 'recommended', label: '智能推荐' },
                  { id: 'latest', label: '最新发布' },
                  { id: 'bookmarked', label: '已收藏' },
                ] as const
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => onSortModeChange(mode.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    sortMode === mode.id
                      ? 'bg-white text-[#1D4ED8] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          {/* Category Select + Live Search */}
          <div className="flex flex-wrap items-center gap-3">
            <label className="sr-only" htmlFor="category-filter-select">
              按主题分类筛选
            </label>
            <select
              id="category-filter-select"
              value={selectedCategory}
              onChange={(e) => onCategoryChange(e.target.value)}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            >
              <option value="all">全部主题分类</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <label htmlFor="feed-search-input" className="sr-only">
                搜索文章标题、摘要或标签
              </label>
              <input
                id="feed-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchQueryChange(e.target.value)}
                placeholder="搜索标题、关键词或来源..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Empty State */}
      {rankedArticles.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-4">
          <h2 className="text-lg font-serif font-semibold text-slate-900">
            {sortMode === 'bookmarked' ? '暂无收藏的文章' : '当前筛选条件下暂无匹配文章'}
          </h2>
          <p className="text-sm text-slate-500 max-w-md mx-auto">
            {allArticlesCount === 0
              ? '还没有订阅源内容，添加一个 RSS、独立博客或社交媒体订阅源开始聚合阅读。'
              : '可以尝试切换回「全部来源」或清空搜索词，或者新增更多订阅源以丰富推荐流。'}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                onSourceFilterChange('all');
                onCategoryChange('all');
                onSortModeChange('recommended');
                onSearchQueryChange('');
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
            >
              重置筛选条件
            </button>
            <button
              type="button"
              onClick={onOpenAddSubscription}
              className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors"
            >
              添加新订阅源
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Tier 1: Lead Editorial Story (Dominant Focal Anchor) */}
          {leadItem && (
            <section aria-label="头版推荐文章" className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
                <div className="lg:col-span-7 flex flex-col justify-between space-y-5">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-[#1D4ED8]">{leadItem.article.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{leadItem.article.sourceName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{SOURCE_LABELS[leadItem.article.sourceType]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatRelativeTime(leadItem.article.publishedAt)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[#15803D] font-medium">
                        匹配度 {Math.round(leadItem.finalScore * 100)}%
                      </span>
                    </div>

                    <h2 className="text-2xl sm:text-3xl font-serif font-semibold text-slate-900 leading-tight">
                      <button
                        type="button"
                        onClick={() => onOpenArticle(leadItem.article)}
                        className="text-left hover:text-[#1D4ED8] transition-colors focus-visible:outline-none focus-visible:underline"
                      >
                        {leadItem.article.title}
                      </button>
                    </h2>

                    <p className="text-[15px] text-slate-600 leading-relaxed">
                      {leadItem.article.aiSummary?.summary ?? leadItem.article.excerpt}
                    </p>

                    <p className="text-xs text-slate-500 pt-1">
                      推荐依据：{leadItem.reason}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-100">
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onOpenArticle(leadItem.article)}
                        className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap"
                      >
                        展开全文研读
                      </button>
                      <button
                        type="button"
                        disabled={summarizingId === leadItem.article.id}
                        onClick={() => onQuickSummarize(leadItem.article)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
                      >
                        {summarizingId === leadItem.article.id ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span>{leadItem.article.aiSummary ? '刷新 AI 摘要' : 'AI 一键摘要'}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleBookmark(leadItem.article)}
                      aria-label={
                        leadItem.article.bookmarked
                          ? `取消收藏「${leadItem.article.title}」`
                          : `收藏「${leadItem.article.title}」`
                      }
                      aria-pressed={Boolean(leadItem.article.bookmarked)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        leadItem.article.bookmarked
                          ? 'text-[#1D4ED8] bg-[#1D4ED8]/10'
                          : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                      <span>{leadItem.article.bookmarked ? '已收藏' : '收藏'}</span>
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-5">
                  <EditorialImage
                    src={leadItem.article.coverImage}
                    alt={leadItem.article.title}
                    category={leadItem.article.category}
                  />
                </div>
              </div>
            </section>
          )}

          {/* Tier 2: Secondary Curated Features (2-column structured editorial grid) */}
          {secondaryItems.length > 0 && (
            <section aria-label="精选推荐阅读" className="space-y-4">
              <div className="flex items-baseline justify-between">
                <h3 className="text-base font-serif font-semibold text-slate-900">精选深度阅读</h3>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  MMR 多样性重排 · 前 {secondaryItems.length + 1} 篇
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {secondaryItems.map(({ article, finalScore, reason }) => (
                  <article
                    key={article.id}
                    className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-4 hover:border-slate-300 transition-colors"
                  >
                    <div className="space-y-3">
                      <div className="aspect-[16/10] overflow-hidden rounded-lg">
                        <EditorialImage
                          src={article.coverImage}
                          alt={article.title}
                          category={article.category}
                          sourceName={article.sourceName}
                          compact
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <span className="font-medium text-[#1D4ED8]">{article.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{article.sourceName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{SOURCE_LABELS[article.sourceType]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {Math.round(finalScore * 100)}% 匹配
                        </span>
                      </div>

                      <h4 className="text-lg font-serif font-semibold text-slate-900 leading-snug">
                        <button
                          type="button"
                          onClick={() => onOpenArticle(article)}
                          className="text-left hover:text-[#1D4ED8] transition-colors"
                        >
                          {article.title}
                        </button>
                      </h4>

                      <p className="text-sm text-slate-600 leading-relaxed line-clamp-3">
                        {article.aiSummary?.summary ?? article.excerpt}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500 truncate">{reason}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={summarizingId === article.id}
                          onClick={() => onQuickSummarize(article)}
                          className="text-slate-700 hover:text-[#1D4ED8] font-medium whitespace-nowrap"
                        >
                          {summarizingId === article.id
                            ? '摘要中...'
                            : article.aiSummary
                            ? '已摘要'
                            : '摘要'}
                        </button>
                        <span aria-hidden="true" className="text-slate-300">
                          /
                        </span>
                        <button
                          type="button"
                          onClick={() => onToggleBookmark(article)}
                          aria-label={
                            article.bookmarked
                              ? `取消收藏「${article.title}」`
                              : `收藏「${article.title}」`
                          }
                          className={`font-medium whitespace-nowrap ${
                            article.bookmarked ? 'text-[#1D4ED8]' : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {article.bookmarked ? '已藏' : '收藏'}
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {/* Tier 3: Compact Broadsheet Archive List */}
          {archiveItems.length > 0 && (
            <section aria-label="更多订阅流文章" className="space-y-3">
              <div className="flex items-baseline justify-between">
                <h3 className="text-base font-serif font-semibold text-slate-900">更多资讯流</h3>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  共 {archiveItems.length} 篇
                </span>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                {archiveItems.map(({ article, finalScore }) => (
                  <div
                    key={article.id}
                    className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-medium text-slate-800">{article.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{article.sourceName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{SOURCE_LABELS[article.sourceType]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatRelativeTime(article.publishedAt)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{article.readMinutes} 分钟</span>
                      </div>
                      <h4 className="text-[15px] font-medium text-slate-900 leading-snug">
                        <button
                          type="button"
                          onClick={() => onOpenArticle(article)}
                          className="text-left hover:text-[#1D4ED8] transition-colors"
                        >
                          {article.title}
                        </button>
                      </h4>
                      <p className="text-xs text-slate-600 line-clamp-1">
                        {article.aiSummary?.summary ?? article.excerpt}
                      </p>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-xs font-mono tabular-nums text-slate-500">
                        {Math.round(finalScore * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenArticle(article)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                      >
                        研读
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
