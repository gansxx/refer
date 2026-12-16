import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Tags, X } from 'lucide-react';
import type { Article, ClientThemeMode } from '../types';
import { buildTagCloudItems, type ActiveTagFilter, type TagCloudItem } from './tagCloud';

interface Props {
  theme: ClientThemeMode;
  articles: Article[];
  activeFilter: ActiveTagFilter | null;
  onSelectFilter: (next: ActiveTagFilter | null) => void;
  variant: 'sidebar' | 'top-strip';
}

export const TagCloudBar: React.FC<Props> = ({
  theme,
  articles,
  activeFilter,
  onSelectFilter,
  variant,
}) => {
  const isDark = theme === 'dark';
  const [expanded, setExpanded] = useState(false);

  const { categories, tags, combined } = useMemo(
    () => buildTagCloudItems(articles, { maxTags: 16 }),
    [articles],
  );

  if (combined.length === 0) return null;

  const isSelected = (item: TagCloudItem) =>
    activeFilter?.kind === item.kind &&
    activeFilter.label.toLowerCase() === item.label.toLowerCase();

  const handleToggle = (item: TagCloudItem) => {
    if (isSelected(item)) {
      onSelectFilter(null);
    } else {
      onSelectFilter({ kind: item.kind, label: item.label });
    }
  };

  const getTierSizeClass = (item: TagCloudItem) => {
    if (variant === 'top-strip' && !expanded) {
      return 'text-xs font-medium';
    }
    if (item.kind === 'category') return 'text-xs font-semibold';
    if (item.tier === 3) return 'text-[13px] font-semibold';
    if (item.tier === 2) return 'text-xs font-medium';
    return 'text-[11px] font-normal';
  };

  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const borderCol = isDark ? 'border-white/[0.08]' : 'border-slate-200';

  const getBtnClass = (item: TagCloudItem) => {
    const active = isSelected(item);
    if (active) {
      return 'bg-[#FF5C00] text-white border-[#FF5C00]';
    }
    if (item.kind === 'category') {
      return isDark
        ? 'bg-[#1C1C1E] hover:bg-[#2C2C2E] text-white/90 border-white/10'
        : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-300';
    }
    return isDark
      ? 'bg-transparent hover:bg-white/[0.06] text-[#A1A1AA] hover:text-white border-white/[0.08]'
      : 'bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 border-slate-200';
  };

  if (variant === 'sidebar') {
    return (
      <section aria-label="文章分类标签云" className={`pt-4 mt-4 border-t space-y-2.5 ${borderCol}`}>
        <div className="px-2 flex items-center justify-between gap-2">
          <div className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${mutedText}`}>
            <Tags className="w-3.5 h-3.5 text-[#FF5C00] shrink-0" />
            <span>分类标签云</span>
          </div>
          {activeFilter && (
            <button
              type="button"
              onClick={() => onSelectFilter(null)}
              className="inline-flex items-center gap-0.5 text-[11px] text-[#FF5C00] hover:underline whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              <span>清除</span>
            </button>
          )}
        </div>

        <div className="px-1.5 flex flex-wrap gap-1.5">
          {combined.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected(item)}
              onClick={() => handleToggle(item)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border transition-colors whitespace-nowrap ${getTierSizeClass(item)} ${getBtnClass(item)}`}
            >
              <span>{item.label}</span>
              <span
                className={`text-[10px] font-mono tabular-nums ${
                  isSelected(item) ? 'text-white/85' : mutedText
                }`}
              >
                {item.count}
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  // Variant: top-strip (directly below top navigation for fast mobile/tablet & top-bar filtering)
  return (
    <section
      aria-label="分类与标签云筛选"
      className={`border-b px-4 py-2.5 transition-colors ${borderCol} ${
        isDark ? 'bg-black/95' : 'bg-[#F7F7F8]/95'
      }`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
            expanded || activeFilter
              ? 'border-[#FF5C00]/50 text-[#FF5C00] bg-[#FF5C00]/10'
              : isDark
                ? 'border-white/10 bg-[#141416] text-[#D1D1D6]'
                : 'border-slate-200 bg-white text-slate-700'
          }`}
        >
          <Tags className="w-3.5 h-3.5 shrink-0" />
          <span>标签云</span>
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        <div className="flex-1 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          <button
            type="button"
            aria-pressed={!activeFilter}
            onClick={() => onSelectFilter(null)}
            className={`px-2.5 h-8 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              !activeFilter
                ? 'bg-[#FF5C00] text-white border-[#FF5C00]'
                : isDark
                  ? 'bg-[#141416] text-[#A1A1AA] border-white/[0.08] hover:text-white'
                  : 'bg-white text-slate-600 border-slate-200 hover:text-slate-900'
            }`}
          >
            全部
          </button>

          {(expanded ? categories : combined.slice(0, 12)).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected(item)}
              onClick={() => handleToggle(item)}
              className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border whitespace-nowrap shrink-0 transition-colors ${getTierSizeClass(item)} ${getBtnClass(item)}`}
            >
              <span>{item.label}</span>
              <span
                className={`text-[10px] font-mono tabular-nums ${
                  isSelected(item) ? 'text-white/85' : mutedText
                }`}
              >
                {item.count}
              </span>
            </button>
          ))}
        </div>

        {activeFilter && (
          <button
            type="button"
            onClick={() => onSelectFilter(null)}
            aria-label="清除标签筛选"
            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
              isDark
                ? 'bg-[#1C1C1E] text-[#A1A1AA] hover:text-white'
                : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
            }`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Expanded Multi-Row Weighted Tag Cloud Drawer */}
      {expanded && tags.length > 0 && (
        <div className={`mt-2.5 pt-2.5 border-t space-y-2 ${borderCol}`}>
          <div className="flex items-center justify-between text-[11px]">
            <span className={mutedText}>热门主题标签（点击按标签过滤文章）</span>
            <span className={`font-mono tabular-nums ${mutedText}`}>共 {tags.length} 个标签</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={isSelected(item)}
                onClick={() => handleToggle(item)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border transition-colors whitespace-nowrap ${getTierSizeClass(item)} ${getBtnClass(item)}`}
              >
                <span>{item.label}</span>
                <span
                  className={`text-[10px] font-mono tabular-nums ${
                    isSelected(item) ? 'text-white/85' : mutedText
                  }`}
                >
                  {item.count}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
