import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  Check,
  CheckCircle2,
  Cloud,
  Cpu,
  ExternalLink,
  FileText,
  Languages,
  MessageSquareText,
  Play,
  RefreshCw,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Video,
} from 'lucide-react';
import type {
  Article,
  ClientThemeMode,
  LiteRTLMConfig,
  TranslationTargetLang,
} from '../types';

type TranslationDisplayMode = 'bilingual' | 'translated' | 'original';

const TARGET_LANG_LABELS: Record<TranslationTargetLang, string> = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
};

function formatVideoDuration(seconds?: number): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface Props {
  theme: ClientThemeMode;
  article: Article | null;
  liteRTConfig: LiteRTLMConfig;
  onToggleAutoSummarize: (enabled: boolean) => void;
  summarizingId: string | null;
  summaryNotice: string | null;
  summaryError: string | null;
  fetchingFullTextId: string | null;
  fullTextNotice: string | null;
  translatingId: string | null;
  translationNotice: string | null;
  translationError: string | null;
  onTranslateArticle: (article: Article, targetLang: TranslationTargetLang) => void;
  onFetchFullText: (article: Article) => void;
  onRunSummary: (article: Article, mode: 'litert' | 'cloud' | 'auto') => void;
  onSelectTag?: (tag: string) => void;
  onToggleRead: (article: Article) => void;
  onBookmark: (article: Article) => void;
  onLike: (article: Article) => void;
  onDismiss: (article: Article) => void;
  onAskGemini: (article: Article) => void;
  onCloseMobile?: () => void;
  isModalOverlay?: boolean;
}

export const FoloReaderSheet: React.FC<Props> = ({
  theme,
  article,
  liteRTConfig,
  onToggleAutoSummarize,
  summarizingId,
  summaryNotice,
  summaryError,
  fetchingFullTextId,
  fullTextNotice,
  translatingId,
  translationNotice,
  translationError,
  onTranslateArticle,
  onFetchFullText,
  onRunSummary,
  onSelectTag,
  onToggleRead,
  onBookmark,
  onLike,
  onDismiss,
  onAskGemini,
  onCloseMobile,
  isModalOverlay = false,
}) => {
  const isDark = theme === 'dark';
  const autoTriggeredRef = useRef<Set<string>>(new Set());
  const autoFetchedRef = useRef<Set<string>>(new Set());
  const [targetLang, setTargetLang] = useState<TranslationTargetLang>('zh-CN');
  const [displayMode, setDisplayMode] = useState<TranslationDisplayMode>('bilingual');
  const [showVideoEmbed, setShowVideoEmbed] = useState(false);

  const isVideoItem = Boolean(
    article && (article.sourceType === 'video' || article.videoMeta?.metadataOnly),
  );
  const needsAutoFullText = Boolean(
    article &&
      liteRTConfig.autoFetchFullText &&
      !isVideoItem &&
      !article.fullTextFetched &&
      Boolean(article.url) &&
      (article.content || '').length < 600 &&
      !autoFetchedRef.current.has(article.id),
  );

  // Reset embed player toggle when switching articles
  useEffect(() => {
    setShowVideoEmbed(false);
  }, [article?.id]);

  // Auto-fetch original full text when setting is enabled for short non-video excerpts
  useEffect(() => {
    if (!article) return;
    if (!needsAutoFullText) return;
    if (fetchingFullTextId === article.id) return;

    autoFetchedRef.current.add(article.id);
    onFetchFullText(article);
  }, [article, needsAutoFullText, fetchingFullTextId, onFetchFullText]);

  // Auto-summarize after any active auto full-text fetch settles so summary covers the full text
  useEffect(() => {
    if (!article) return;
    if (!liteRTConfig.autoSummarize) return;
    if (article.aiSummary) return;
    if (summarizingId === article.id) return;
    if (fetchingFullTextId === article.id || needsAutoFullText) return;
    if (autoTriggeredRef.current.has(article.id)) return;

    autoTriggeredRef.current.add(article.id);
    onRunSummary(article, 'auto');
  }, [
    article,
    liteRTConfig.autoSummarize,
    summarizingId,
    fetchingFullTextId,
    needsAutoFullText,
    onRunSummary,
  ]);

  // Sync preferred language when switching to an already-translated article
  useEffect(() => {
    if (article?.translation?.targetLang) {
      setTargetLang(article.translation.targetLang);
    }
  }, [article?.id, article?.translation?.targetLang]);

  const shellBg = isDark ? 'bg-black text-white' : 'bg-white text-slate-900';
  const borderCol = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const bodyText = isDark ? 'text-[#D1D1D6]' : 'text-slate-700';
  const surfaceBg = isDark
    ? 'bg-[#141416] border-white/[0.08]'
    : 'bg-slate-50 border-slate-200';
  const pillBtnBg = isDark
    ? 'bg-[#1C1C1E] text-[#D1D1D6] hover:text-white'
    : 'bg-slate-100 text-slate-700 hover:text-slate-900';

  if (!article) {
    return (
      <div className={`h-full flex flex-col items-center justify-center text-center px-8 py-20 ${shellBg}`}>
        <p className={`text-base font-medium ${isDark ? 'text-white' : 'text-slate-900'}`}>
          从左侧信息流选择一篇文章开始阅读
        </p>
        <p className={`text-xs mt-2 max-w-xs leading-relaxed ${mutedText}`}>
          自动总结已{liteRTConfig.autoSummarize ? '开启' : '关闭'} · 自动拉取原文已
          {liteRTConfig.autoFetchFullText ? '开启' : '关闭'}
        </p>
      </div>
    );
  }

  const isSummarizing = summarizingId === article.id;
  const isFetchingFull = fetchingFullTextId === article.id;
  const isTranslating = translatingId === article.id;
  const hasTranslation = Boolean(article.translation && article.translation.translatedParagraphs.length > 0);
  const videoDurationLabel = formatVideoDuration(article.videoMeta?.durationSeconds);
  const originalParagraphs = (article.content || article.excerpt)
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div
      className={
        isModalOverlay
          ? `fixed inset-0 z-50 flex flex-col ${shellBg}`
          : `h-full flex flex-col ${shellBg}`
      }
      role={isModalOverlay ? 'dialog' : undefined}
      aria-modal={isModalOverlay ? true : undefined}
      aria-label={article.title}
    >
      {/* Top Reader Toolbar */}
      <header className={`h-14 px-4 border-b ${borderCol} flex items-center justify-between gap-2 shrink-0 ${isDark ? 'bg-black' : 'bg-white'}`}>
        <div className="flex items-center gap-2 min-w-0">
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="返回列表"
              className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                isDark ? 'hover:bg-white/10 text-white' : 'hover:bg-slate-100 text-slate-900'
              }`}
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <span className={`text-xs truncate ${mutedText}`}>
            {article.sourceName} · {article.category}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Quick Translate Trigger */}
          <button
            type="button"
            disabled={isTranslating}
            onClick={() => onTranslateArticle(article, targetLang)}
            aria-label="翻译文章"
            title="翻译正文（双语对照）"
            className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-full text-[11px] font-medium border transition-colors whitespace-nowrap disabled:opacity-50 ${
              hasTranslation
                ? 'bg-[#FF5C00]/15 border-[#FF5C00]/50 text-[#FF5C00]'
                : isDark
                  ? 'bg-[#1C1C1E] border-white/10 text-[#E5E5EA] hover:border-[#FF5C00]/50'
                  : 'bg-slate-100 border-slate-200 text-slate-700 hover:border-[#FF5C00]/50'
            }`}
          >
            {isTranslating ? (
              <RefreshCw className="w-3 h-3 animate-spin" />
            ) : (
              <Languages className="w-3.5 h-3.5" />
            )}
            <span>{isTranslating ? '翻译中' : hasTranslation ? '已译' : '翻译'}</span>
          </button>

          {/* Inline Auto-Summarize Toggle */}
          <button
            type="button"
            role="switch"
            aria-checked={liteRTConfig.autoSummarize}
            onClick={() => onToggleAutoSummarize(!liteRTConfig.autoSummarize)}
            className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-full text-[11px] font-medium border transition-colors whitespace-nowrap ${
              liteRTConfig.autoSummarize
                ? 'bg-[#FF5C00]/15 border-[#FF5C00]/50 text-[#FF5C00]'
                : isDark
                  ? 'bg-[#1C1C1E] border-white/10 text-[#8E8E93]'
                  : 'bg-slate-100 border-slate-200 text-slate-500'
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>自动总结 {liteRTConfig.autoSummarize ? '开' : '关'}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleRead(article)}
            aria-label={article.read ? '标为未读' : '标为已读'}
            title={article.read ? '标为未读' : '标为已读'}
            className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
              article.read ? 'bg-[#FF5C00]/20 text-[#FF5C00]' : pillBtnBg
            }`}
          >
            <Check className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onBookmark(article)}
            aria-label={article.bookmarked ? '取消收藏' : '收藏'}
            className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors ${
              article.bookmarked ? 'bg-[#FF5C00] text-white' : pillBtnBg
            }`}
          >
            <Bookmark className={`w-4 h-4 ${article.bookmarked ? 'fill-current' : ''}`} />
          </button>
        </div>
      </header>

      {/* Scrollable Article Content */}
      <div className="flex-1 overflow-y-auto px-5 py-6 max-w-3xl w-full mx-auto space-y-6">
        <div className="space-y-3">
          <div className={`flex flex-wrap items-center gap-2 text-xs ${mutedText}`}>
            <span className="text-[#FF5C00] font-medium">{article.sourceName}</span>
            <span aria-hidden="true">·</span>
            <span>{article.author}</span>
            {article.socialMeta?.handle && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{article.socialMeta.handle}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            {isVideoItem ? (
              <span className="inline-flex items-center gap-1 text-indigo-400 font-medium">
                <Video className="w-3.5 h-3.5" />
                <span>
                  视频仅保留元信息{videoDurationLabel ? ` (${videoDurationLabel})` : ''}
                </span>
              </span>
            ) : (
              <>
                <span className="tabular-nums">{article.readMinutes} 分钟阅读</span>
                {article.fullTextFetched && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      data-testid="reader-fulltext-badge"
                      className="inline-flex items-center gap-1 text-emerald-500 font-medium"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>已抓取原文</span>
                    </span>
                  </>
                )}
              </>
            )}
          </div>

          <div className="space-y-1.5">
            {(!hasTranslation || displayMode !== 'translated') && (
              <h1
                className={`text-xl sm:text-2xl font-bold leading-snug tracking-tight ${
                  isDark ? 'text-white' : 'text-slate-900'
                }`}
              >
                {article.title}
              </h1>
            )}
            {hasTranslation && displayMode !== 'original' && article.translation && (
              <h2
                className={`${
                  displayMode === 'translated'
                    ? 'text-xl sm:text-2xl font-bold'
                    : 'text-base sm:text-lg font-semibold'
                } leading-snug tracking-tight ${
                  displayMode === 'translated'
                    ? isDark
                      ? 'text-white'
                      : 'text-slate-900'
                    : 'text-[#FF5C00]'
                }`}
              >
                {article.translation.translatedTitle}
              </h2>
            )}
          </div>

          <div className={`flex flex-wrap items-center gap-3 text-xs ${mutedText}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              {article.tags.map((tag, idx) => (
                <React.Fragment key={tag}>
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  {onSelectTag ? (
                    <button
                      type="button"
                      onClick={() => onSelectTag(tag)}
                      className="hover:text-[#FF5C00] transition-colors"
                    >
                      {tag}
                    </button>
                  ) : (
                    <span>{tag}</span>
                  )}
                </React.Fragment>
              ))}
            </div>
            {article.url && (
              <>
                <a
                  href={article.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={article.url}
                  className="inline-flex items-center gap-1 text-[#FF5C00] hover:underline"
                >
                  <span>{isVideoItem ? '前往原站观看' : '原文链接'}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
                {!isVideoItem && (
                  <button
                    type="button"
                    data-testid="reader-fetch-fulltext-btn"
                    disabled={isFetchingFull}
                    onClick={() => onFetchFullText(article)}
                    className={`inline-flex items-center gap-1 hover:underline disabled:opacity-50 ${
                      article.fullTextFetched
                        ? 'text-emerald-500'
                        : isDark
                          ? 'text-[#E5E5EA]'
                          : 'text-slate-700'
                    }`}
                  >
                    {isFetchingFull ? (
                      <RefreshCw className="w-3 h-3 animate-spin" />
                    ) : article.fullTextFetched ? (
                      <CheckCircle2 className="w-3 h-3" />
                    ) : (
                      <FileText className="w-3 h-3" />
                    )}
                    <span>
                      {isFetchingFull
                        ? '正在提取正文...'
                        : article.fullTextFetched
                          ? '已抓取原文 · 重新抓取'
                          : '抓取原文正文'}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>

          {fullTextNotice && (
            <p
              data-testid="reader-fulltext-notice"
              className={`text-xs rounded-xl px-3 py-2 border ${
                isDark
                  ? 'bg-white/[0.04] border-white/10 text-[#D1D1D6]'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {fullTextNotice}
            </p>
          )}
        </div>

        {/* Video Metadata-Only Preview Card (Never downloads video binaries) */}
        {isVideoItem && (
          <section
            data-testid="video-metadata-card"
            className={`rounded-2xl border overflow-hidden ${surfaceBg}`}
          >
            {showVideoEmbed && article.videoMeta?.embedUrl ? (
              <div className="aspect-video w-full bg-black">
                <iframe
                  src={article.videoMeta.embedUrl}
                  title={article.title}
                  className="w-full h-full border-0"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              </div>
            ) : (
              <div className="relative aspect-video w-full bg-[#101014] overflow-hidden">
                {(article.videoMeta?.thumbnailUrl || article.coverImage) && (
                  <img
                    src={article.videoMeta?.thumbnailUrl || article.coverImage}
                    alt={article.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent flex flex-col justify-between p-4">
                  <div className="flex items-center justify-between text-[11px] text-white/90 font-mono">
                    <span className="uppercase">{article.videoMeta?.platform || 'video'}</span>
                    {videoDurationLabel && <span>{videoDurationLabel}</span>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-white/85">
                      服务端仅保存标题、封面与简介元信息，不拉取视频大文件
                    </span>
                    <div className="flex items-center gap-2">
                      {article.videoMeta?.embedUrl && (
                        <button
                          type="button"
                          onClick={() => setShowVideoEmbed(true)}
                          className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-[#FF5C00] hover:bg-[#E05100] text-xs font-medium text-white transition-colors"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>在线播放</span>
                        </button>
                      )}
                      {article.url && (
                        <a
                          href={article.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-3 h-8 rounded-lg bg-white/15 hover:bg-white/25 backdrop-blur-xs text-xs font-medium text-white transition-colors"
                        >
                          <span>原站打开</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Bilingual / Full-Text Translation Control Bar */}
        <section className={`rounded-2xl border p-3.5 sm:p-4 space-y-3 ${surfaceBg}`}>
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className={`flex items-center gap-2 text-xs font-medium ${isDark ? 'text-white' : 'text-slate-900'}`}>
              <Languages className="w-4 h-4 text-[#FF5C00] shrink-0" />
              <span>AI 全文翻译</span>
              {article.translation?.runtimeLabel && (
                <span className={`text-[11px] font-mono ${mutedText}`}>
                  {article.translation.runtimeLabel}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="翻译目标语言"
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value as TranslationTargetLang)}
                className={`h-8 px-2.5 rounded-lg border text-xs focus:outline-none focus:border-[#FF5C00] ${
                  isDark
                    ? 'bg-[#1C1C1E] border-white/10 text-white'
                    : 'bg-white border-slate-300 text-slate-800'
                }`}
              >
                <option value="zh-CN">译为简体中文</option>
                <option value="en">译为 English</option>
                <option value="ja">译为日本語</option>
              </select>

              <button
                type="button"
                disabled={isTranslating}
                onClick={() => onTranslateArticle(article, targetLang)}
                className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg bg-[#FF5C00] hover:bg-[#E05100] text-xs font-medium text-white transition-colors whitespace-nowrap disabled:opacity-50"
              >
                {isTranslating ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Languages className="w-3.5 h-3.5" />
                )}
                <span>
                  {isTranslating
                    ? '正在翻译...'
                    : hasTranslation && article.translation?.targetLang === targetLang
                      ? '重新翻译'
                      : `翻译为${TARGET_LANG_LABELS[targetLang]}`}
                </span>
              </button>
            </div>
          </div>

          {hasTranslation && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <span className={`text-[11px] ${mutedText}`}>阅读视图</span>
              <div
                className={`inline-flex p-0.5 rounded-lg border ${
                  isDark ? 'bg-[#1C1C1E] border-white/10' : 'bg-white border-slate-200'
                }`}
              >
                {(
                  [
                    { id: 'bilingual' as const, label: '双语对照' },
                    { id: 'translated' as const, label: '仅看译文' },
                    { id: 'original' as const, label: '仅看原文' },
                  ]
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setDisplayMode(mode.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors ${
                      displayMode === mode.id
                        ? 'bg-[#FF5C00] text-white'
                        : isDark
                          ? 'text-[#A1A1AA] hover:text-white'
                          : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {translationNotice && !isTranslating && (
            <p className={`text-[11px] ${mutedText}`}>{translationNotice}</p>
          )}
          {translationError && !isTranslating && (
            <p
              role="alert"
              className={`text-xs rounded-lg px-3 py-2 border ${
                isDark
                  ? 'text-red-300 bg-red-950/50 border-red-500/30'
                  : 'text-red-700 bg-red-50 border-red-200'
              }`}
            >
              {translationError}
            </p>
          )}
        </section>

        {/* Client LiteRT-LM Gemma & Cloud Gemini Summary Panel */}
        <section className={`rounded-2xl border p-4 sm:p-5 space-y-4 ${surfaceBg}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className={`flex items-center gap-2 text-xs font-medium ${isDark ? 'text-white' : 'text-slate-900'}`}>
              {liteRTConfig.preferredEngine === 'gemma' ? (
                <Cpu className="w-4 h-4 text-[#FF5C00]" />
              ) : (
                <Cloud className="w-4 h-4 text-[#FF5C00]" />
              )}
              <span>AI 智能总结与分类</span>
              <span className={`text-[11px] font-mono ${mutedText}`}>
                {article.aiSummary?.runtimeLabel ??
                  (liteRTConfig.preferredEngine === 'gemma'
                    ? `LiteRT-LM (${liteRTConfig.backend})`
                    : '服务端云端通道')}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSummarizing}
                onClick={() => onRunSummary(article, 'litert')}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg border disabled:opacity-40 whitespace-nowrap ${
                  isDark
                    ? 'bg-[#1C1C1E] hover:bg-[#2C2C2E] text-white border-white/10'
                    : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-200'
                }`}
              >
                <Cpu className="w-3 h-3 text-[#FF5C00]" />
                <span>端侧 Gemma</span>
              </button>
              <button
                type="button"
                disabled={isSummarizing}
                onClick={() => onRunSummary(article, 'cloud')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded-lg bg-[#FF5C00] hover:bg-[#E05100] text-white disabled:opacity-40 whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3" />
                <span>云端 Gemini</span>
              </button>
            </div>
          </div>

          {isSummarizing && (
            <div className={`flex items-center gap-2 text-xs py-2 ${bodyText}`}>
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#FF5C00]" />
              <span>正在生成结构化摘要与关键要点...</span>
            </div>
          )}

          {summaryNotice && !isSummarizing && (
            <p
              className={`text-[11px] rounded-lg px-3 py-2 leading-relaxed ${
                isDark ? 'text-[#A1A1AA] bg-white/[0.04]' : 'text-slate-600 bg-slate-100'
              }`}
            >
              {summaryNotice}
            </p>
          )}

          {summaryError && !isSummarizing && (
            <p
              role="alert"
              className={`text-xs rounded-lg px-3 py-2 leading-relaxed border ${
                isDark
                  ? 'text-red-300 bg-red-950/50 border-red-500/30'
                  : 'text-red-700 bg-red-50 border-red-200'
              }`}
            >
              {summaryError}
            </p>
          )}

          {article.aiSummary ? (
            <div className="space-y-3">
              <p className={`text-sm leading-relaxed ${isDark ? 'text-[#F2F2F7]' : 'text-slate-900'}`}>
                {article.aiSummary.summary}
              </p>
              {article.aiSummary.keyPoints.length > 0 && (
                <ul className={`space-y-1.5 text-xs list-disc list-inside ${bodyText}`}>
                  {article.aiSummary.keyPoints.map((pt, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {pt}
                    </li>
                  ))}
                </ul>
              )}
              <div className={`flex flex-wrap items-center gap-2 pt-2 border-t text-[11px] ${borderCol} ${mutedText}`}>
                <span>分类：{article.aiSummary.category}</span>
                <span aria-hidden="true">·</span>
                <span>风格：{article.aiSummary.sentiment}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  信息密度 {article.aiSummary.qualityScore}/100
                </span>
              </div>
            </div>
          ) : (
            !isSummarizing && (
              <p className={`text-xs ${mutedText}`}>
                尚未生成摘要。点击上方「端侧 Gemma」或「云端 Gemini」即可立即总结并自动写入离线缓存。
              </p>
            )
          )}
        </section>

        {!isVideoItem && article.coverImage && (
          <img
            src={article.coverImage}
            alt={article.title}
            referrerPolicy="no-referrer"
            className={`w-full max-h-72 object-cover rounded-xl border ${borderCol}`}
          />
        )}

        {/* Article Body (Original / Bilingual / Translated) */}
        <article
          data-testid="reader-article-body"
          className={`space-y-5 text-[15px] leading-[1.85] pb-8 ${bodyText}`}
        >
          {hasTranslation && displayMode === 'translated' && article.translation ? (
            article.translation.translatedParagraphs.map((para, idx) => (
              <p key={idx} className={isDark ? 'text-[#F2F2F7]' : 'text-slate-900'}>
                {para}
              </p>
            ))
          ) : hasTranslation && displayMode === 'bilingual' && article.translation ? (
            originalParagraphs.map((orig, idx) => {
              const translated = article.translation?.translatedParagraphs[idx];
              return (
                <div key={idx} className="space-y-2">
                  <p className={mutedText}>{orig}</p>
                  {translated && (
                    <p
                      className={`px-3.5 py-2.5 rounded-xl border ${
                        isDark
                          ? 'bg-white/[0.04] border-white/[0.08] text-[#F2F2F7]'
                          : 'bg-slate-50 border-slate-200 text-slate-900'
                      }`}
                    >
                      {translated}
                    </p>
                  )}
                </div>
              );
            })
          ) : (
            originalParagraphs.map((paragraph, idx) => <p key={idx}>{paragraph}</p>)
          )}
        </article>
      </div>

      {/* Bottom Action Bar */}
      <footer
        className={`px-4 py-3 border-t ${borderCol} flex items-center justify-between gap-2 shrink-0 ${
          isDark ? 'bg-[#0B0B0D]' : 'bg-slate-50'
        }`}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onLike(article)}
            className={`inline-flex items-center gap-1.5 px-3 h-10 rounded-xl text-xs font-medium transition-colors ${
              article.liked ? 'bg-[#FF5C00]/20 text-[#FF5C00]' : pillBtnBg
            }`}
          >
            <ThumbsUp className="w-3.5 h-3.5" />
            <span>多推同类</span>
          </button>
          <button
            type="button"
            onClick={() => onDismiss(article)}
            className={`inline-flex items-center gap-1.5 px-3 h-10 rounded-xl text-xs font-medium transition-colors ${
              isDark
                ? 'bg-[#1C1C1E] text-[#8E8E93] hover:text-red-400'
                : 'bg-slate-100 text-slate-600 hover:text-red-600'
            }`}
          >
            <ThumbsDown className="w-3.5 h-3.5" />
            <span>减少推荐</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => onAskGemini(article)}
          className="inline-flex items-center gap-1.5 px-3.5 h-10 rounded-xl text-xs font-medium bg-[#FF5C00] hover:bg-[#E05100] text-white transition-colors whitespace-nowrap"
        >
          <MessageSquareText className="w-3.5 h-3.5" />
          <span>AI 追问</span>
        </button>
      </footer>
    </div>
  );
};
