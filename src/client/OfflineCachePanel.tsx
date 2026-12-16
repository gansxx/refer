import React, { useMemo, useState } from 'react';
import { CheckCircle2, HardDrive, Trash2 } from 'lucide-react';
import type { ClientThemeMode, OfflineCachedArticle } from '../types';
import { formatBytes, getOfflineCacheStats } from './offlineCacheStore';

interface Props {
  theme: ClientThemeMode;
  cache: Record<string, OfflineCachedArticle>;
  onClearAllCache: () => void;
}

export const OfflineCachePanel: React.FC<Props> = ({
  theme,
  cache,
  onClearAllCache,
}) => {
  const isDark = theme === 'dark';
  const [clearedFeedback, setClearedFeedback] = useState(false);

  const stats = useMemo(() => getOfflineCacheStats(cache), [cache]);

  const primaryText = isDark ? 'text-white' : 'text-slate-900';
  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const subtleBtn = isDark
    ? 'bg-[#1C1C1E] border-white/10 text-white hover:border-red-400/60 hover:text-red-400'
    : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-red-300 hover:text-red-600';

  const handleClear = () => {
    onClearAllCache();
    setClearedFeedback(true);
    setTimeout(() => setClearedFeedback(false), 2600);
  };

  return (
    <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="space-y-1 min-w-0">
        <div className="flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-[#FF5C00] shrink-0" />
          <h4 className={`text-sm font-semibold ${primaryText}`}>本地阅读缓存</h4>
          <span
            data-testid="client-cache-size"
            className="text-xs font-mono tabular-nums font-semibold text-[#FF5C00]"
          >
            {formatBytes(stats.totalBytes)}
          </span>
        </div>
        <p className={`text-xs leading-relaxed ${mutedText}`}>
          系统在后台静默维护已加载文章与摘要的离线缓存，弱网或断网时自动无感切换。
        </p>
        {clearedFeedback && (
          <p className="text-xs text-emerald-500 inline-flex items-center gap-1 pt-0.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>已清空本地缓存空间</span>
          </p>
        )}
      </div>

      <button
        type="button"
        onClick={handleClear}
        disabled={stats.totalBytes === 0}
        className={`inline-flex items-center justify-center gap-1.5 px-4 h-10 rounded-xl border text-xs font-medium whitespace-nowrap shrink-0 transition-colors disabled:opacity-40 ${subtleBtn}`}
      >
        <Trash2 className="w-3.5 h-3.5" />
        <span>一键清理缓存</span>
      </button>
    </div>
  );
};
