import React from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';

interface Props {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  loading?: boolean;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextPageSize: number) => void;
  pageSizeOptions?: number[];
  testId?: string;
}

export const PaginationBar: React.FC<Props> = ({
  page,
  pageSize,
  total,
  totalPages,
  loading = false,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [8, 12, 20],
  testId,
}) => {
  const safeTotalPages = Math.max(1, totalPages);
  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(total, page * pageSize);

  return (
    <div
      data-testid={testId || 'pagination-bar'}
      className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600"
    >
      <div className="flex items-center gap-2.5">
        <span className="font-mono tabular-nums">
          {total === 0
            ? '共 0 条'
            : `第 ${startIdx}–${endIdx} 条，共 ${total} 条 · 第 ${page} / ${safeTotalPages} 页`}
        </span>
        {loading && (
          <span className="inline-flex items-center gap-1 text-[#1D4ED8]">
            <RefreshCw className="w-3 h-3 animate-spin" />
            <span>懒加载中...</span>
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <span>每页</span>
            <select
              aria-label="每页显示条数"
              value={pageSize}
              disabled={loading}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="h-8 px-2 rounded-md border border-slate-300 bg-white text-xs font-mono text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt} 条
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            disabled={loading || page <= 1}
            onClick={() => onPageChange(page - 1)}
            aria-label="上一页"
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>上一页</span>
          </button>
          <button
            type="button"
            disabled={loading || page >= safeTotalPages}
            onClick={() => onPageChange(page + 1)}
            aria-label="下一页"
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <span>下一页</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
