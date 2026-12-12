import React, { useState } from 'react';
import {
  Bookmark,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import type { AIEngine, Article, GemmaConfig } from '../types';
import { testLocalGemmaConnection } from '../lib/aiClient';

interface Props {
  article: Article | null;
  engine: AIEngine;
  onEngineChange: (engine: AIEngine) => void;
  gemmaConfig: GemmaConfig;
  onGemmaConfigChange: (next: GemmaConfig) => void;
  isSummarizing: boolean;
  summaryError: string | null;
  onSummarize: (article: Article, engineOverride?: AIEngine, deepMode?: boolean) => void;
  onToggleBookmark: (article: Article) => void;
  onToggleLike: (article: Article) => void;
  onDismiss: (article: Article) => void;
  onAskAboutArticle: (article: Article) => void;
  onClose: () => void;
}

const SOURCE_TYPE_LABEL: Record<string, string> = {
  rss: 'RSS 订阅',
  blog: '独立博客',
  social: '社交媒体',
};

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '近期';
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ArticleReaderDrawer: React.FC<Props> = ({
  article,
  engine,
  onEngineChange,
  gemmaConfig,
  onGemmaConfigChange,
  isSummarizing,
  summaryError,
  onSummarize,
  onToggleBookmark,
  onToggleLike,
  onDismiss,
  onAskAboutArticle,
  onClose,
}) => {
  const [showGemmaSettings, setShowGemmaSettings] = useState(false);
  const [deepGemini, setDeepGemini] = useState(false);
  const [gemmaStatus, setGemmaStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingGemma, setTestingGemma] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  React.useEffect(() => {
    if (!article) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [article, onClose]);

  if (!article) return null;

  const handleTestGemma = async () => {
    setTestingGemma(true);
    const res = await testLocalGemmaConnection(gemmaConfig);
    setGemmaStatus({ ok: res.ok, message: res.message });
    setTestingGemma(false);
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/25 backdrop-blur-[1px] transition-opacity"
      />
      <aside
        aria-label="文章研读面板"
        className="relative z-10 h-full w-full max-w-2xl bg-white border-l border-slate-200 flex flex-col shadow-xl"
      >
      {/* Top reader utility bar */}
      <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
          <span className="font-medium text-slate-800 truncate">{article.sourceName}</span>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap">{SOURCE_TYPE_LABEL[article.sourceType]}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">{formatDate(article.publishedAt)}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onToggleBookmark(article)}
            aria-label={article.bookmarked ? `取消收藏「${article.title}」` : `收藏「${article.title}」`}
            aria-pressed={Boolean(article.bookmarked)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              article.bookmarked
                ? 'bg-[#1D4ED8]/10 text-[#1D4ED8]'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>{article.bookmarked ? '已收藏' : '收藏'}</span>
          </button>

          <button
            type="button"
            onClick={() => onAskAboutArticle(article)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md transition-colors whitespace-nowrap"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>AI 追问</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭文章研读面板"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable reading canvas */}
      <div className="flex-1 overflow-y-auto px-6 py-7 space-y-7">
        {/* Title & unboxed metadata */}
        <header className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span className="font-medium text-[#1D4ED8]">{article.category}</span>
            <span aria-hidden="true">·</span>
            <span>作者：{article.author}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">约 {article.readMinutes} 分钟阅读</span>
          </div>
          <h2 className="text-2xl sm:text-[28px] font-semibold text-slate-900 leading-snug font-serif">
            {article.title}
          </h2>
          {article.tags.length > 0 && (
            <p className="text-xs text-slate-500">
              主题：{article.tags.join(' · ')}
            </p>
          )}
        </header>

        {/* Dual-Engine AI Summarization & Classification Panel */}
        <section
          aria-label="AI 摘要与自动分类"
          className="border-y border-slate-200 py-5 space-y-4 bg-[#F8F9FA]/60 -mx-6 px-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">AI 摘要与自动分类</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                自由切换外部云端 Gemini 或本地私有部署的 Gemma 模型
              </p>
            </div>

            {/* Interactive engine segmented control */}
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg" role="group" aria-label="选择摘要推理引擎">
              <button
                type="button"
                onClick={() => onEngineChange('gemini')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  engine === 'gemini'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                云端 Gemini
              </button>
              <button
                type="button"
                onClick={() => onEngineChange('gemma')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  engine === 'gemma'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                本地 Gemma
              </button>
            </div>
          </div>

          {/* Engine action bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {engine === 'gemini' ? (
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={deepGemini}
                    onChange={(e) => setDeepGemini(e.target.checked)}
                    className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                  <span>启用深度研读模型 (Gemini 4 Neon)</span>
                </label>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowGemmaSettings((v) => !v)}
                  aria-expanded={showGemmaSettings}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 underline underline-offset-4"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>
                    配置本地端点 ({gemmaConfig.model} @ {gemmaConfig.endpoint})
                  </span>
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={isSummarizing}
              onClick={() => onSummarize(article, engine, deepGemini)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSummarizing ? 'animate-spin' : ''}`} />
              <span>
                {isSummarizing
                  ? `正在使用 ${engine === 'gemini' ? 'Gemini' : '本地 Gemma'} 分析...`
                  : article.aiSummary
                  ? '重新总结与分类'
                  : '生成摘要与分类'}
              </span>
            </button>
          </div>

          {/* Local Gemma Configuration Disclosure */}
          {engine === 'gemma' && showGemmaSettings && (
            <div className="p-4 bg-white border border-slate-200 rounded-lg space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">本地服务地址</span>
                  <input
                    type="url"
                    value={gemmaConfig.endpoint}
                    onChange={(e) =>
                      onGemmaConfigChange({ ...gemmaConfig, endpoint: e.target.value })
                    }
                    placeholder="http://localhost:11434"
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Gemma 模型名称</span>
                  <input
                    type="text"
                    value={gemmaConfig.model}
                    onChange={(e) =>
                      onGemmaConfigChange({ ...gemmaConfig, model: e.target.value })
                    }
                    placeholder="gemma3:4b"
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">协议格式</span>
                  <select
                    value={gemmaConfig.apiFormat}
                    onChange={(e) =>
                      onGemmaConfigChange({
                        ...gemmaConfig,
                        apiFormat: e.target.value as 'ollama' | 'openai',
                      })
                    }
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  >
                    <option value="ollama">Ollama (/api/chat)</option>
                    <option value="openai">OpenAI 兼容 (LM Studio / llama.cpp)</option>
                  </select>
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-[11px] text-slate-500 font-mono">
                  提示：本地启动命令 OLLAMA_ORIGINS=&quot;*&quot; ollama serve
                </p>
                <button
                  type="button"
                  disabled={testingGemma}
                  onClick={handleTestGemma}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                >
                  {testingGemma ? '检测中...' : '测试本地连接'}
                </button>
              </div>
              {gemmaStatus && (
                <p
                  className={`text-xs ${
                    gemmaStatus.ok ? 'text-[#15803D]' : 'text-[#B91C1C]'
                  }`}
                >
                  {gemmaStatus.ok ? '连接成功：' : '连接未就绪：'}
                  {gemmaStatus.message}
                </p>
              )}
            </div>
          )}

          {/* Error state with clear fallback */}
          {summaryError && (
            <div role="alert" className="p-3.5 bg-red-50 border border-red-200 rounded-lg space-y-2">
              <p className="text-xs text-[#B91C1C] leading-relaxed">{summaryError}</p>
              {engine === 'gemma' && (
                <button
                  type="button"
                  onClick={() => {
                    onEngineChange('gemini');
                    onSummarize(article, 'gemini', false);
                  }}
                  className="text-xs font-medium text-[#1D4ED8] hover:underline"
                >
                  一键改用云端 Gemini 总结此文
                </button>
              )}
            </div>
          )}

          {/* Rendered structured summary */}
          {article.aiSummary ? (
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-medium text-slate-800">
                  引擎：{article.aiSummary.engineUsed === 'gemini' ? '云端 Gemini' : '本地 Gemma'} ({article.aiSummary.modelName})
                </span>
                <span aria-hidden="true">·</span>
                <span>归类：{article.aiSummary.category}</span>
                <span aria-hidden="true">·</span>
                <span>风格：{article.aiSummary.sentiment}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  信息密度 {article.aiSummary.qualityScore}/100
                </span>
              </div>

              <p className="text-sm text-slate-800 leading-relaxed font-medium">
                {article.aiSummary.summary}
              </p>

              {article.aiSummary.keyPoints.length > 0 && (
                <ol className="space-y-1.5 text-sm text-slate-700 list-decimal list-inside">
                  {article.aiSummary.keyPoints.map((point, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {point}
                    </li>
                  ))}
                </ol>
              )}

              {article.aiSummary.tags.length > 0 && (
                <p className="text-xs text-slate-500 pt-1">
                  自动标注关键词：{article.aiSummary.tags.join(' · ')}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              尚未生成 AI 摘要。点击上方「生成摘要与分类」即可提炼核心观点、自动打标并同步至个性化推荐画像。
            </p>
          )}
        </section>

        {/* Optional editorial photography with fallback */}
        {article.coverImage && !imgFailed && (
          <figure className="space-y-2">
            <img
              src={article.coverImage}
              alt={article.title}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full aspect-4/3 object-cover rounded-lg border border-slate-200"
            />
            <figcaption className="text-xs text-slate-500">
              配图 · {article.sourceName}
            </figcaption>
          </figure>
        )}

        {/* Long-form article prose */}
        <article className="max-w-prose space-y-4 text-[15px] text-slate-800 leading-[1.8]">
          {article.content.split(/\n+/).map((para, index) => (
            <p key={index}>{para}</p>
          ))}
        </article>
      </div>

      {/* Bottom recommendation feedback & source link bar */}
      <footer className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-slate-200 bg-white shrink-0">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleLike(article)}
            aria-pressed={Boolean(article.liked)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              article.liked
                ? 'border-[#15803D] bg-green-50 text-[#15803D]'
                : 'border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <ThumbsUp className="w-3.5 h-3.5" />
            <span>{article.liked ? '已偏好此类' : '多推同类'}</span>
          </button>
          <button
            type="button"
            onClick={() => onDismiss(article)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-600 hover:text-[#B91C1C] hover:border-red-200 hover:bg-red-50 transition-colors whitespace-nowrap"
          >
            <ThumbsDown className="w-3.5 h-3.5" />
            <span>减少推荐</span>
          </button>
        </div>

        {/^https?:\/\//i.test(article.url) && (
          <a
            href={article.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
          >
            <span>访问原文链接</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        )}
      </footer>
      </aside>
    </div>
  );
};
