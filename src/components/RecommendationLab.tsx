import React from 'react';
import { RotateCcw } from 'lucide-react';
import type { Article, RankedArticle, ReadingEvent, RecommenderParams } from '../types';
import {
  ALGORITHM_REFERENCES,
  computeInterestProfile,
  DEFAULT_RECOMMENDER_PARAMS,
} from '../lib/recommender';

interface Props {
  params: RecommenderParams;
  onParamsChange: (next: RecommenderParams) => void;
  rankedArticles: RankedArticle[];
  events: ReadingEvent[];
  onOpenArticle: (article: Article) => void;
  onClearHistory: () => void;
}

const EVENT_LABELS: Record<string, string> = {
  bookmark: '收藏 (+3.0)',
  like: '多推同类 (+2.5)',
  summarize: 'AI 摘要 (+2.0)',
  view: '点击研读 (+1.0)',
  dismiss: '减少推荐 (-2.5)',
};

export const RecommendationLab: React.FC<Props> = ({
  params,
  onParamsChange,
  rankedArticles,
  events,
  onOpenArticle,
  onClearHistory,
}) => {
  const interestProfile = computeInterestProfile(events, params.topicBoosts);
  const topics = Object.keys(DEFAULT_RECOMMENDER_PARAMS.topicBoosts);

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div className="space-y-1.5">
          <h2 className="text-2xl font-serif font-semibold text-slate-900">
            混合个性化推荐引擎与算法调研
          </h2>
          <p className="text-sm text-slate-600 max-w-2xl">
            本应用基于现代新闻推荐系统调研，采用「多阶段混合排序架构」：融合 NRMS 注意力用户画像、双语 TF-IDF 语义匹配、指数时间衰减、LinUCB 探索奖励与 MMR 多样性重排，所有权重均可实时透明调节。
          </p>
        </div>
        <button
          type="button"
          onClick={() => onParamsChange(DEFAULT_RECOMMENDER_PARAMS)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>恢复默认算法参数</span>
        </button>
      </header>

      {/* Section 1: Real-Time Parameter Tuning + User Interest Profile */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Algorithm Hyperparameters & Explicit Topic Boosts */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div>
            <h3 className="text-base font-serif font-semibold text-slate-900">
              实时超参数调控台
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              拖动滑块即可实时重算下方推荐排序归因表与首页推荐流
            </p>
          </div>

          <div className="space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-mmr" className="font-medium text-slate-800">
                  MMR 相关性与多样性平衡 (θ)
                </label>
                <span className="font-mono tabular-nums text-[#1D4ED8] font-medium">
                  {params.mmrLambda.toFixed(2)}
                </span>
              </div>
              <input
                id="slider-mmr"
                type="range"
                min="0.35"
                max="0.95"
                step="0.01"
                value={params.mmrLambda}
                onChange={(e) =>
                  onParamsChange({ ...params, mmrLambda: Number(e.target.value) })
                }
                className="w-full accent-[#1D4ED8]"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>0.35（强多样性，打散同主题）</span>
                <span>0.95（强相关性，聚焦核心兴趣）</span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-decay" className="font-medium text-slate-800">
                  指数时间衰减系数 (λ / 天)
                </label>
                <span className="font-mono tabular-nums text-[#1D4ED8] font-medium">
                  {params.timeDecayRate.toFixed(2)}
                </span>
              </div>
              <input
                id="slider-decay"
                type="range"
                min="0.01"
                max="0.25"
                step="0.01"
                value={params.timeDecayRate}
                onChange={(e) =>
                  onParamsChange({ ...params, timeDecayRate: Number(e.target.value) })
                }
                className="w-full accent-[#1D4ED8]"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>0.01（偏重深度长青文章）</span>
                <span>0.25（强偏重最新实时资讯）</span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-ucb" className="font-medium text-slate-800">
                  LinUCB 跨界探索系数 (α)
                </label>
                <span className="font-mono tabular-nums text-[#1D4ED8] font-medium">
                  {params.explorationAlpha.toFixed(2)}
                </span>
              </div>
              <input
                id="slider-ucb"
                type="range"
                min="0"
                max="0.45"
                step="0.01"
                value={params.explorationAlpha}
                onChange={(e) =>
                  onParamsChange({ ...params, explorationAlpha: Number(e.target.value) })
                }
                className="w-full accent-[#1D4ED8]"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>0.00（关闭探索，纯按历史偏好）</span>
                <span>0.45（积极发现冷门高质量订阅）</span>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-slate-100 space-y-3">
            <h4 className="text-xs font-semibold text-slate-800">显式主题兴趣权重微调</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
              {topics.map((topic) => {
                const val = params.topicBoosts[topic] ?? 0;
                return (
                  <div key={topic} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor={`topic-${topic}`} className="text-slate-700">
                        {topic}
                      </label>
                      <span className="font-mono tabular-nums text-slate-500">
                        {val >= 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                      </span>
                    </div>
                    <input
                      id={`topic-${topic}`}
                      type="range"
                      min="-0.8"
                      max="1.2"
                      step="0.1"
                      value={val}
                      onChange={(e) =>
                        onParamsChange({
                          ...params,
                          topicBoosts: {
                            ...params.topicBoosts,
                            [topic]: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-slate-800"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Computed User Interest Profile & Recent Reading History */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-6">
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-serif font-semibold text-slate-900">
                动态阅读兴趣画像
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                综合隐式行为信号与显式权重计算（共 <span className="font-mono tabular-nums">{events.length}</span> 条行为记录）
              </p>
            </div>

            <div className="space-y-3">
              {interestProfile.map((item) => (
                <div key={item.category} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800">{item.category}</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      {item.score} / 100 · {item.interactions} 次交互
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#1D4ED8] rounded-full transition-all duration-200"
                      style={{ width: `${item.score}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-800">近期阅读行为轨迹</h4>
              {events.length > 0 && (
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="text-xs text-slate-500 hover:text-[#B91C1C] transition-colors"
                >
                  清空历史
                </button>
              )}
            </div>

            {events.length === 0 ? (
              <p className="text-xs text-slate-500">
                暂无阅读行为，打开文章、生成摘要或点击收藏后将自动更新画像。
              </p>
            ) : (
              <ul className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {events.slice(0, 8).map((ev) => (
                  <li key={ev.id} className="text-xs flex items-start justify-between gap-3">
                    <span className="text-slate-700 line-clamp-1">{ev.articleTitle}</span>
                    <span className="font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                      {EVENT_LABELS[ev.eventType] ?? ev.eventType}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* Section 2: Live Ranking Attribution Data Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-serif font-semibold text-slate-900">
              实时推荐排序归因明细
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              透明展示每篇文章经过召回、打分与 MMR 多样性重排后的各项分量得分
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            当前候选池：{rankedArticles.length} 篇
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-3 px-4 w-12">排名</th>
                <th className="py-3 px-4">文章标题与分类</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">综合匹配</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">内容相关</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">时效新鲜</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">UCB 探索</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">MMR 惩罚</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {rankedArticles.map((item, idx) => (
                <tr key={item.article.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                    {String(idx + 1).padStart(2, '0')}
                  </td>
                  <td className="py-3 px-4 max-w-md">
                    <button
                      type="button"
                      onClick={() => onOpenArticle(item.article)}
                      className="font-medium text-slate-900 hover:text-[#1D4ED8] text-left line-clamp-1"
                    >
                      {item.article.title}
                    </button>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {item.article.category} · {item.article.sourceName} · {item.reason}
                    </p>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#1D4ED8]">
                    {(item.finalScore * 100).toFixed(1)}%
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                    {item.breakdown.contentRelevance.toFixed(2)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                    {item.breakdown.freshness.toFixed(2)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#15803D]">
                    +{item.breakdown.explorationBonus.toFixed(2)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                    -{item.breakdown.mmrPenalty.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: Reference Algorithms Research Matrix */}
      <section className="space-y-4">
        <div>
          <h3 className="text-base font-serif font-semibold text-slate-900">
            参考推荐算法调研清单（学术论文与工业界实践）
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            针对个人与团队多源资讯阅读的「强时效、冷启动、防茧房」特征，本引擎整合了以下五项经典与前沿算法
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {ALGORITHM_REFERENCES.map((algo, index) => (
            <div key={algo.id} className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 space-y-1">
                <p className="text-xs text-[#1D4ED8] font-medium">
                  0{index + 1}. {algo.roleInPipeline}
                </p>
                <h4 className="text-sm font-semibold text-slate-900">{algo.name}</h4>
                <p className="text-xs text-slate-500">{algo.paperOrOrigin}</p>
              </div>
              <div className="lg:col-span-7 space-y-2">
                <p className="text-xs font-mono bg-slate-50 border border-slate-200/80 rounded-md px-3 py-1.5 text-slate-800 overflow-x-auto">
                  {algo.formula}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">{algo.whySelected}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
