import React, { useState } from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { SourceType, SubscriptionSource } from '../types';

interface Props {
  isOpen: boolean;
  subscriptions: SubscriptionSource[];
  onClose: () => void;
  onAddSubscription: (input: {
    name: string;
    url: string;
    sourceType: SourceType;
    category: string;
  }) => Promise<void>;
  onRefreshSubscription: (sub: SubscriptionSource) => Promise<void>;
  onToggleSubscription: (sub: SubscriptionSource) => void;
  onDeleteSubscription: (sub: SubscriptionSource) => void;
}

const PRESET_SOURCES: Array<{
  name: string;
  url: string;
  sourceType: SourceType;
  category: string;
}> = [
  {
    name: 'Hacker News 热门 (RSS)',
    url: 'https://hnrss.org/frontpage',
    sourceType: 'rss',
    category: '系统工程',
  },
  {
    name: 'Simon Willison 技术博客 (Atom)',
    url: 'https://simonwillison.net/atom/everything/',
    sourceType: 'blog',
    category: 'AI 前沿',
  },
  {
    name: 'Reddit r/LocalLLaMA (社交 RSS)',
    url: 'https://www.reddit.com/r/LocalLLaMA/.rss',
    sourceType: 'social',
    category: 'AI 前沿',
  },
];

const CATEGORIES = ['AI 前沿', '系统工程', '芯片硬件', '产品设计', '能源科学', '行业观察'];

export const SubscriptionsModal: React.FC<Props> = ({
  isOpen,
  subscriptions,
  onClose,
  onAddSubscription,
  onRefreshSubscription,
  onToggleSubscription,
  onDeleteSubscription,
}) => {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [sourceType, setSourceType] = useState<SourceType>('rss');
  const [category, setCategory] = useState('AI 前沿');
  const [submitting, setSubmitting] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const trimmedUrl = url.trim();
    if (!trimmedUrl) {
      setErrorMsg('请填写订阅源 URL 地址。');
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setErrorMsg('订阅源地址必须以 http:// 或 https:// 开头。');
        return;
      }
    } catch {
      setErrorMsg('URL 格式无效，请检查后重试。');
      return;
    }

    setSubmitting(true);
    try {
      await onAddSubscription({
        name: name.trim(),
        url: trimmedUrl,
        sourceType,
        category,
      });
      setName('');
      setUrl('');
      setSuccessMsg('订阅源已添加并同步最新文章。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '添加订阅源失败，请检查地址。');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefresh = async (sub: SubscriptionSource) => {
    setRefreshingId(sub.id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await onRefreshSubscription(sub);
      setSuccessMsg(`已从「${sub.name}」拉取最新文章。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `拉取「${sub.name}」失败。`);
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="subscriptions-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="subscriptions-modal-title" className="text-lg font-serif font-semibold text-slate-900">
              多源订阅管理
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              支持标准 RSS 2.0、Atom 博客源以及 Reddit / Mastodon / YouTube 社交媒体 RSS
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭订阅管理窗口"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Add subscription form */}
          <form onSubmit={handleSubmit} noValidate className="space-y-4 pb-6 border-b border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 sm:col-span-2">
                <span className="text-xs font-medium text-slate-700">订阅源 URL（必填）</span>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://hnrss.org/frontpage 或 https://xxx.substack.com/feed"
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">自定义名称（可选，留空自动识别）</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：架构技术周刊"
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-700">来源类型</span>
                  <select
                    value={sourceType}
                    onChange={(e) => setSourceType(e.target.value as SourceType)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  >
                    <option value="rss">RSS 订阅</option>
                    <option value="blog">独立博客</option>
                    <option value="social">社交媒体</option>
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-700">默认分类</span>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {/* Quick preset fill buttons */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>快速填入公开源：</span>
              {PRESET_SOURCES.map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  onClick={() => {
                    setName(preset.name);
                    setUrl(preset.url);
                    setSourceType(preset.sourceType);
                    setCategory(preset.category);
                    setErrorMsg(null);
                  }}
                  className="text-[#1D4ED8] hover:underline whitespace-nowrap"
                >
                  {preset.name}
                </button>
              ))}
            </div>

            {errorMsg && (
              <p role="alert" className="text-xs text-[#B91C1C] bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {errorMsg}
              </p>
            )}
            {successMsg && (
              <p className="text-xs text-[#15803D] bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                {successMsg}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors"
              >
                {submitting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>{submitting ? '正在抓取解析...' : '抓取并添加订阅源'}</span>
              </button>
            </div>
          </form>

          {/* Active Subscriptions List */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                已配置订阅源（<span className="font-mono tabular-nums">{subscriptions.length}</span>）
              </h3>
            </div>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {subscriptions.map((sub) => (
                <div
                  key={sub.id}
                  className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                      <span className="truncate">{sub.name}</span>
                      <span className="text-xs font-normal text-slate-500 whitespace-nowrap">
                        · {sub.sourceType.toUpperCase()} · {sub.category}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-500 truncate">{sub.url}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleRefresh(sub)}
                      disabled={refreshingId === sub.id}
                      aria-label={`抓取「${sub.name}」最新文章`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${refreshingId === sub.id ? 'animate-spin' : ''}`} />
                      <span>拉取</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onToggleSubscription(sub)}
                      className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        sub.enabled
                          ? 'text-[#15803D] bg-green-50 hover:bg-green-100'
                          : 'text-slate-500 bg-slate-100 hover:bg-slate-200'
                      }`}
                    >
                      {sub.enabled ? '已启用' : '已暂停'}
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteSubscription(sub)}
                      aria-label={`删除订阅源「${sub.name}」`}
                      className="p-1.5 text-slate-400 hover:text-[#B91C1C] hover:bg-red-50 rounded-md transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
