import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FolderSync,
  RefreshCw,
  RotateCcw,
  UploadCloud,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import type { Article, RankedArticle, ReadingEvent, RecommenderParams } from '../types';
import {
  computeInterestProfile,
  DEFAULT_READ_PENALTY,
  DEFAULT_RECOMMENDER_PARAMS,
} from '../lib/recommender';
import {
  auth,
  clearWorkspaceAccessToken,
  getWorkspaceAccessToken,
  signInWithGoogleDrive,
} from '../lib/firebase';
import {
  createResearchDocInDrive,
  findExistingResearchDocsInDrive,
  RESEARCH_DOC_NAME,
  updateResearchDocInDrive,
  type DriveResearchFile,
} from '../lib/driveResearchExporter';
import { PaginationBar } from './PaginationBar';

interface Props {
  params: RecommenderParams;
  onParamsChange: (next: RecommenderParams) => void;
  rankedArticles: RankedArticle[];
  rankedPage?: number;
  rankedPageSize?: number;
  rankedTotal?: number;
  rankedTotalPages?: number;
  rankedLoading?: boolean;
  onRankedPageChange?: (page: number) => void;
  onRankedPageSizeChange?: (pageSize: number) => void;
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
  rankedPage = 1,
  rankedPageSize = 8,
  rankedTotal,
  rankedTotalPages = 1,
  rankedLoading = false,
  onRankedPageChange,
  onRankedPageSizeChange,
  events,
  onOpenArticle,
  onClearHistory,
}) => {
  const effectiveFreshnessWeight =
    typeof params.freshnessWeight === 'number'
      ? params.freshnessWeight
      : (DEFAULT_RECOMMENDER_PARAMS.freshnessWeight ?? 0.32);
  const effectiveReadPenalty =
    typeof params.readPenalty === 'number'
      ? params.readPenalty
      : (DEFAULT_RECOMMENDER_PARAMS.readPenalty ?? DEFAULT_READ_PENALTY);
  const totalRankedCount = rankedTotal ?? rankedArticles.length;
  const interestProfile = computeInterestProfile(events, params.topicBoosts);
  const topics = Object.keys(DEFAULT_RECOMMENDER_PARAMS.topicBoosts);

  // Google Drive Archive State (in-memory token only, zero mocked/seeded Drive data)
  const [driveToken, setDriveToken] = useState<string | null>(() => getWorkspaceAccessToken());
  const [driveUserEmail, setDriveUserEmail] = useState<string | null>(
    () => auth.currentUser?.email ?? null,
  );
  const [connectingDrive, setConnectingDrive] = useState(false);
  const [checkingDrive, setCheckingDrive] = useState(false);
  const [savingToDrive, setSavingToDrive] = useState(false);
  const [existingDriveFile, setExistingDriveFile] = useState<DriveResearchFile | null>(null);
  const [driveStatusMsg, setDriveStatusMsg] = useState<string | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [confirmOverwriteFile, setConfirmOverwriteFile] = useState<DriveResearchFile | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      if (!user) {
        setDriveToken(null);
        setDriveUserEmail(null);
        setExistingDriveFile(null);
      } else {
        setDriveUserEmail(user.email ?? null);
        const token = getWorkspaceAccessToken();
        if (token) setDriveToken(token);
      }
    });
    return () => unsub();
  }, []);

  const inspectDriveFiles = async (token: string) => {
    setCheckingDrive(true);
    setDriveError(null);
    try {
      const files = await findExistingResearchDocsInDrive(token);
      setExistingDriveFile(files[0] ?? null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'DRIVE_AUTH_EXPIRED') {
        clearWorkspaceAccessToken();
        setDriveToken(null);
        setExistingDriveFile(null);
        setDriveError('Google Drive 授权已过期，请重新点击下方按钮连接。');
      } else {
        setDriveError(msg || '读取 Google Drive 文档状态失败。');
      }
    } finally {
      setCheckingDrive(false);
    }
  };

  useEffect(() => {
    if (driveToken) {
      void inspectDriveFiles(driveToken);
    }
  }, [driveToken]);

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    setDriveError(null);
    setDriveStatusMsg(null);
    try {
      const { user, accessToken } = await signInWithGoogleDrive();
      setDriveToken(accessToken);
      setDriveUserEmail(user.email ?? null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google 授权弹窗已取消或被拦截，请允许弹窗后重试。';
      setDriveError(msg);
    } finally {
      setConnectingDrive(false);
    }
  };

  const handleCreateInDrive = async () => {
    if (!driveToken) return;
    setSavingToDrive(true);
    setDriveError(null);
    setDriveStatusMsg(null);
    try {
      const existing = await findExistingResearchDocsInDrive(driveToken);
      if (existing.length > 0) {
        setExistingDriveFile(existing[0]);
        setConfirmOverwriteFile(existing[0]);
        return;
      }
      const created = await createResearchDocInDrive(driveToken);
      setExistingDriveFile(created);
      setDriveStatusMsg('已成功将推荐算法调研清单保存为您的私有 Google Drive 文档。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'DRIVE_AUTH_EXPIRED') {
        clearWorkspaceAccessToken();
        setDriveToken(null);
        setDriveError('Google Drive 会话已过期，请重新连接后保存。');
      } else {
        setDriveError(msg || '保存到 Google Drive 失败，请稍后重试。');
      }
    } finally {
      setSavingToDrive(false);
    }
  };

  const handleConfirmOverwriteDriveDoc = async () => {
    if (!driveToken || !confirmOverwriteFile) return;
    const target = confirmOverwriteFile;
    setConfirmOverwriteFile(null);
    setSavingToDrive(true);
    setDriveError(null);
    setDriveStatusMsg(null);
    try {
      const updated = await updateResearchDocInDrive(driveToken, target.id);
      setExistingDriveFile(updated);
      setDriveStatusMsg('已更新 Google Drive 中的推荐算法调研清单文档。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'DRIVE_AUTH_EXPIRED') {
        clearWorkspaceAccessToken();
        setDriveToken(null);
        setDriveError('Google Drive 会话已过期，请重新连接后更新。');
      } else {
        setDriveError(msg || '更新 Google Drive 文档失败，请稍后重试。');
      }
    } finally {
      setSavingToDrive(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div className="space-y-1.5">
          <h2 className="text-2xl font-serif font-semibold text-slate-900">
            混合个性化推荐引擎
          </h2>
          <p className="text-sm text-slate-600 max-w-2xl">
            实时调节相关性、时效衰减、探索奖励与多样性重排权重，动态观察当前用户的兴趣画像与文章排序归因。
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

      {/* Google Drive Private Archive for Removed Research Checklist */}
      <section
        data-testid="gdrive-research-archive"
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#1D4ED8]/10 text-[#1D4ED8] flex items-center justify-center shrink-0 mt-0.5">
              <FolderSync className="w-4 h-4" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900">
                算法调研文档已迁移至 Google Drive
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed max-w-2xl">
                原「参考推荐算法调研清单（学术论文与工业界实践）」已从管理界面移除。连接您的 Google Drive 后，可一键将其归档为私有 Google 文档（仅本人可见，不共享给家庭组）。
              </p>
            </div>
          </div>

          <div className="shrink-0">
            {!driveToken ? (
              <button
                type="button"
                data-testid="gdrive-connect-btn"
                disabled={connectingDrive}
                onClick={() => void handleConnectDrive()}
                className="inline-flex items-center gap-2.5 h-10 px-4 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-xs font-medium text-slate-800 shadow-xs transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <svg
                  className="w-4 h-4 shrink-0"
                  viewBox="0 0 48 48"
                  aria-hidden="true"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
                <span>{connectingDrive ? '正在连接 Google...' : 'Sign in with Google'}</span>
              </button>
            ) : existingDriveFile ? (
              <div className="flex items-center gap-2">
                {existingDriveFile.webViewLink && (
                  <a
                    href={existingDriveFile.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800 whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    <span>打开 Drive 文档</span>
                  </a>
                )}
                <button
                  type="button"
                  data-testid="gdrive-update-btn"
                  disabled={savingToDrive}
                  onClick={() => setConfirmOverwriteFile(existingDriveFile)}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white whitespace-nowrap disabled:opacity-50"
                >
                  {savingToDrive ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UploadCloud className="w-3.5 h-3.5" />
                  )}
                  <span>{savingToDrive ? '同步中...' : '同步更新文档'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="gdrive-save-btn"
                disabled={savingToDrive || checkingDrive}
                onClick={() => void handleCreateInDrive()}
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white whitespace-nowrap disabled:opacity-50"
              >
                {savingToDrive || checkingDrive ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UploadCloud className="w-3.5 h-3.5" />
                )}
                <span>
                  {checkingDrive
                    ? '检查 Drive 状态...'
                    : savingToDrive
                      ? '正在保存至 Google Drive...'
                      : '保存调研清单至 Google Drive'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Live Authenticated Drive Status Row */}
        {driveToken && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="truncate">
                已连接 Google Drive{driveUserEmail ? `（${driveUserEmail}）` : ''}
                {existingDriveFile
                  ? ` · 已归档「${existingDriveFile.name}」`
                  : checkingDrive
                    ? ' · 正在查询已有归档...'
                    : ' · 尚未归档该调研文档'}
              </span>
            </div>
            {existingDriveFile?.modifiedTime && (
              <span className="text-[11px] font-mono text-slate-400 shrink-0">
                最近更新：{new Date(existingDriveFile.modifiedTime).toLocaleString('zh-CN')}
              </span>
            )}
          </div>
        )}

        {driveStatusMsg && (
          <p role="status" className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2">
            {driveStatusMsg}
          </p>
        )}

        {driveError && (
          <p role="alert" className="text-xs text-[#B91C1C] bg-red-50 border border-red-200 rounded-lg px-3.5 py-2">
            {driveError}
          </p>
        )}
      </section>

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
                <label htmlFor="slider-freshness-weight" className="font-medium text-slate-800">
                  时间新鲜度排序权重 (w_time)
                </label>
                <span className="font-mono tabular-nums text-[#1D4ED8] font-medium">
                  {Math.round(effectiveFreshnessWeight * 100)}%
                </span>
              </div>
              <input
                id="slider-freshness-weight"
                data-testid="slider-freshness-weight"
                type="range"
                min="0.10"
                max="0.60"
                step="0.02"
                value={effectiveFreshnessWeight}
                onChange={(e) =>
                  onParamsChange({ ...params, freshnessWeight: Number(e.target.value) })
                }
                className="w-full accent-[#1D4ED8]"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>10%（偏重内容相关性）</span>
                <span>60%（强时效优先，新内容置顶）</span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="slider-read-penalty" className="font-medium text-slate-800">
                  已读文章高惩罚系数 (p_read)
                </label>
                <span className="font-mono tabular-nums text-[#B91C1C] font-medium">
                  {Math.round(effectiveReadPenalty * 100)}%
                </span>
              </div>
              <input
                id="slider-read-penalty"
                data-testid="slider-read-penalty"
                type="range"
                min="0"
                max="0.95"
                step="0.05"
                value={effectiveReadPenalty}
                onChange={(e) =>
                  onParamsChange({ ...params, readPenalty: Number(e.target.value) })
                }
                className="w-full accent-[#B91C1C]"
              />
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>0%（不降权已读）</span>
                <span>75%（推荐默认，强沉底）</span>
                <span>95%（极强沉底）</span>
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
            候选池共 {totalRankedCount} 篇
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
                <th className="py-3 px-4 text-right whitespace-nowrap">已读惩罚</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">MMR 惩罚</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {rankedArticles.map((item, idx) => {
                const rankNumber = (rankedPage - 1) * rankedPageSize + idx + 1;
                return (
                  <tr key={item.article.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                      {String(rankNumber).padStart(2, '0')}
                    </td>
                    <td className="py-3 px-4 max-w-md">
                      <button
                        type="button"
                        onClick={() => onOpenArticle(item.article)}
                        className="font-medium text-slate-900 hover:text-[#1D4ED8] text-left line-clamp-1 inline-flex items-center gap-1.5"
                      >
                        <span className="truncate">{item.article.title}</span>
                        {item.article.read && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-medium shrink-0">
                            已读
                          </span>
                        )}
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
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-[#B91C1C]">
                      {item.breakdown.readPenalty > 0
                        ? `-${item.breakdown.readPenalty.toFixed(2)}`
                        : '0.00'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                      -{item.breakdown.mmrPenalty.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {onRankedPageChange && (
          <PaginationBar
            testId="ranked-pagination"
            page={rankedPage}
            pageSize={rankedPageSize}
            total={totalRankedCount}
            totalPages={rankedTotalPages}
            loading={rankedLoading}
            onPageChange={onRankedPageChange}
            onPageSizeChange={onRankedPageSizeChange}
            pageSizeOptions={[6, 10, 20]}
          />
        )}
      </section>

      {/* Explicit Confirmation Modal Before Overwriting Existing Drive Document */}
      {confirmOverwriteFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-drive-overwrite-title"
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 space-y-4 shadow-2xl">
            <h4
              id="confirm-drive-overwrite-title"
              className="text-base font-semibold text-slate-900"
            >
              确认覆盖更新 Google Drive 中的调研文档？
            </h4>
            <p className="text-xs text-slate-600 leading-relaxed">
              检测到您的 Google Drive 中已存在文件「{RESEARCH_DOC_NAME}」。继续操作将使用最新的 5 项推荐算法调研清单内容覆盖更新该文档。
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setConfirmOverwriteFile(null)}
                className="h-9 px-4 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmOverwriteDriveDoc()}
                className="h-9 px-4 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-xs font-medium text-white"
              >
                确认覆盖更新
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
