import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  MessageSquarePlus,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type { ClientThemeMode } from '../types';
import {
  DEFAULT_SURVEY_APP_ID,
  fetchActiveSurveys,
  submitSurveyFeedback,
  trackEvent,
  type ActiveSurvey,
  type SurveyPriority,
  type SurveyQuestion,
  type SurveyResponseAnswer,
  type SurveySubmissionResult,
} from '../lib/analytics';

const FALLBACK_SURVEY: ActiveSurvey = {
  id: 'surv_foliostream_default',
  app_id: DEFAULT_SURVEY_APP_ID,
  github_repo: 'gansxx/refer',
  default_branch: 'main',
  name: '功能需求与反馈收集',
  description: '提交您希望在「墨流 FolioStream」新增或改进的功能，自动进入需求仓库供后续跟进与迭代。',
  type: 'popover',
  status: 'active',
  questions: [
    {
      id: 'q_title',
      type: 'open',
      question: '您希望新增或改进的功能是什么？（简要标题）',
      required: true,
    },
    {
      id: 'q_priority',
      type: 'single_choice',
      question: '该需求的优先级如何？',
      choices: ['low', 'medium', 'high', 'critical'],
      required: false,
    },
    {
      id: 'q_detail',
      type: 'open',
      question: '请描述使用场景、预期效果或验收标准',
      required: false,
    },
  ],
};

const PRIORITY_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  critical: '紧急',
};

const QUICK_TAGS = ['推荐算法', '阅读体验', '订阅抓取', 'AI 摘要', 'Android 端', '新功能'];

interface Props {
  open: boolean;
  theme: ClientThemeMode;
  currentTab: string;
  contentMode: string;
  activeArticleTitle?: string;
  onClose: () => void;
}

function getInitialAnswers(survey: ActiveSurvey): Record<string, string | string[] | number> {
  const map: Record<string, string | string[] | number> = {};
  for (const q of survey.questions) {
    if (q.type === 'single_choice') {
      if (q.id.includes('priority') && q.choices?.includes('medium')) {
        map[q.id] = 'medium';
      } else {
        map[q.id] = q.choices?.[0] ?? '';
      }
    } else if (q.type === 'multiple_choice') {
      map[q.id] = [];
    } else if (q.type === 'rating') {
      map[q.id] = q.scale ? Math.min(q.scale, 5) : 5;
    } else {
      map[q.id] = '';
    }
  }
  return map;
}

export const SurveyFeedbackSheet: React.FC<Props> = ({
  open,
  theme,
  currentTab,
  contentMode,
  activeArticleTitle,
  onClose,
}) => {
  const isDark = theme === 'dark';
  const [survey, setSurvey] = useState<ActiveSurvey>(FALLBACK_SURVEY);
  const [loadingSurvey, setLoadingSurvey] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string | string[] | number>>(() =>
    getInitialAnswers(FALLBACK_SURVEY),
  );
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<SurveySubmissionResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSubmittedResult(null);
    trackEvent('survey_opened', {
      app_id: DEFAULT_SURVEY_APP_ID,
      current_tab: currentTab,
      content_mode: contentMode,
    });

    let active = true;
    setLoadingSurvey(true);
    void fetchActiveSurveys(DEFAULT_SURVEY_APP_ID)
      .then((res) => {
        if (!active) return;
        const picked = res.surveys[0] || FALLBACK_SURVEY;
        setSurvey(picked);
        setAnswers((prev) => {
          const defaults = getInitialAnswers(picked);
          const merged: Record<string, string | string[] | number> = { ...defaults };
          for (const q of picked.questions) {
            const existing = prev[q.id];
            if (typeof existing === 'string' && existing.trim()) {
              merged[q.id] = existing;
            }
          }
          return merged;
        });
      })
      .catch(() => {
        if (!active) return;
        setSurvey(FALLBACK_SURVEY);
      })
      .finally(() => {
        if (active) setLoadingSurvey(false);
      });

    return () => {
      active = false;
    };
  }, [open, currentTab, contentMode]);

  if (!open) return null;

  const handleClose = () => {
    if (!submittedResult) {
      trackEvent('survey_dismissed', {
        survey_id: survey.id,
        current_tab: currentTab,
      });
    }
    onClose();
  };

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : prev.length < 5 ? [...prev, tag] : prev,
    );
  };

  const toggleChoice = (questionId: string, choice: string) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[questionId]) ? (prev[questionId] as string[]) : [];
      const next = current.includes(choice)
        ? current.filter((c) => c !== choice)
        : [...current, choice];
      return { ...prev, [questionId]: next };
    });
  };

  const handleResetForAnother = () => {
    setAnswers(getInitialAnswers(survey));
    setSelectedTags([]);
    setErrorMsg(null);
    setSubmittedResult(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const formatted: SurveyResponseAnswer[] = survey.questions.map((q) => ({
      question_id: q.id,
      question: q.question,
      answer: answers[q.id] ?? '',
    }));

    const titleEntry =
      formatted.find((r) => r.question_id === 'q_title') ||
      formatted.find((r) => typeof r.answer === 'string' && r.answer.trim());
    const derivedTitle = typeof titleEntry?.answer === 'string' ? titleEntry.answer.trim() : '';
    if (!derivedTitle) {
      setErrorMsg('请至少填写简要的需求标题或建议内容。');
      return;
    }

    const priEntry = formatted.find((r) => r.question_id.includes('priority'));
    const rawPri = typeof priEntry?.answer === 'string' ? priEntry.answer.trim().toLowerCase() : '';
    const priority: SurveyPriority =
      rawPri === 'low' || rawPri === 'medium' || rawPri === 'high' || rawPri === 'critical'
        ? rawPri
        : 'medium';

    const detailEntry = formatted.find((r) => r.question_id.includes('detail'));
    const summary = typeof detailEntry?.answer === 'string' ? detailEntry.answer.trim() : undefined;

    const appVersion =
      (
        window as Window & {
          AndroidUpdater?: { getAppVersion?: () => string };
        }
      ).AndroidUpdater?.getAppVersion?.() || 'web';

    setSubmitting(true);
    try {
      const result = await submitSurveyFeedback({
        app_id: survey.app_id || DEFAULT_SURVEY_APP_ID,
        survey_id: survey.id,
        title: derivedTitle,
        summary,
        priority,
        tags: selectedTags,
        responses: formatted,
        metadata: {
          current_tab: currentTab,
          content_mode: contentMode,
          theme,
          app_version: appVersion,
          ...(activeArticleTitle ? { active_article_title: activeArticleTitle.slice(0, 120) } : {}),
        },
      });
      setSubmittedResult(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const renderQuestion = (q: SurveyQuestion) => {
    const val = answers[q.id];
    const inputClass = isDark
      ? 'bg-[#1C1C1E] border-white/10 text-white placeholder:text-[#636366] focus:border-[#FF5C00]'
      : 'bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-[#FF5C00]';

    if (q.type === 'single_choice' && Array.isArray(q.choices) && q.choices.length > 0) {
      const isPriority = q.id.includes('priority');
      return (
        <div key={q.id} className="space-y-1.5">
          <label className={`text-xs font-medium block ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}>
            {q.question}
            {q.required && <span className="text-[#FF5C00] ml-1">*</span>}
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {q.choices.map((choice) => {
              const selected = String(val ?? '') === choice;
              const label = isPriority ? PRIORITY_LABELS[choice] || choice : choice;
              return (
                <button
                  key={choice}
                  type="button"
                  onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: choice }))}
                  className={`h-9 rounded-lg border text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-[#FF5C00] border-[#FF5C00] text-white'
                      : isDark
                        ? 'bg-[#1C1C1E] border-white/10 text-[#A1A1AA] hover:text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (q.type === 'multiple_choice' && Array.isArray(q.choices) && q.choices.length > 0) {
      const selectedArr = Array.isArray(val) ? val : [];
      return (
        <div key={q.id} className="space-y-1.5">
          <label className={`text-xs font-medium block ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}>
            {q.question}
          </label>
          <div className="flex flex-wrap gap-2">
            {q.choices.map((choice) => {
              const selected = selectedArr.includes(choice);
              return (
                <button
                  key={choice}
                  type="button"
                  onClick={() => toggleChoice(q.id, choice)}
                  className={`px-3 h-8 rounded-full border text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-[#FF5C00] border-[#FF5C00] text-white'
                      : isDark
                        ? 'bg-[#1C1C1E] border-white/10 text-[#A1A1AA]'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  {choice}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (q.type === 'rating') {
      const max = q.scale && q.scale > 1 && q.scale <= 10 ? q.scale : 5;
      const numVal = typeof val === 'number' ? val : 0;
      return (
        <div key={q.id} className="space-y-1.5">
          <label className={`text-xs font-medium block ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}>
            {q.question}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: max }, (_, idx) => idx + 1).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: n }))}
                className={`w-9 h-9 rounded-lg border text-xs font-semibold ${
                  numVal === n
                    ? 'bg-[#FF5C00] border-[#FF5C00] text-white'
                    : isDark
                      ? 'bg-[#1C1C1E] border-white/10 text-[#A1A1AA]'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      );
    }

    const isTitleField = q.id === 'q_title';
    return (
      <div key={q.id} className="space-y-1.5">
        <label
          htmlFor={`survey-${q.id}`}
          className={`text-xs font-medium block ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}
        >
          {q.question}
          {q.required && <span className="text-[#FF5C00] ml-1">*</span>}
        </label>
        {isTitleField || q.type === 'link' ? (
          <input
            id={`survey-${q.id}`}
            type={q.type === 'link' ? 'url' : 'text'}
            required={Boolean(q.required)}
            value={typeof val === 'string' ? val : ''}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
            placeholder={isTitleField ? '例如：支持按订阅源导出未读文章清单' : 'https://...'}
            className={`w-full h-10 px-3 rounded-xl border text-sm focus:outline-none ${inputClass}`}
          />
        ) : (
          <textarea
            id={`survey-${q.id}`}
            rows={3}
            required={Boolean(q.required)}
            value={typeof val === 'string' ? val : ''}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
            placeholder="补充使用场景、遇到的问题或期望的交互效果（选填）"
            className={`w-full px-3 py-2.5 rounded-xl border text-sm focus:outline-none resize-none ${inputClass}`}
          />
        )}
      </div>
    );
  };

  const primaryText = isDark ? 'text-white' : 'text-slate-900';
  const mutedText = isDark ? 'text-[#8E8E93]' : 'text-slate-500';
  const sheetBg = isDark
    ? 'bg-[#141416] border-white/10 text-white'
    : 'bg-white border-slate-200 text-slate-900';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="survey-feedback-title"
      data-testid="survey-feedback-dialog"
      className="fixed inset-0 z-[60] flex items-end sm:items-end sm:justify-end justify-center bg-black/55 backdrop-blur-[2px] p-0 sm:p-5"
      onClick={handleClose}
    >
      <div
        className={`w-full sm:max-w-[400px] max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border shadow-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 ${sheetBg}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-[#FF5C00]/15 text-[#FF5C00] flex items-center justify-center shrink-0 mt-0.5">
              <MessageSquarePlus className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 id="survey-feedback-title" className={`text-sm font-semibold ${primaryText}`}>
                {survey.name}
              </h2>
              <p className={`text-xs mt-0.5 leading-relaxed ${mutedText}`}>
                {survey.description || '反馈将进入需求仓库，方便后续跟进与实现。'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭需求反馈弹窗"
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
              isDark ? 'hover:bg-white/10 text-[#8E8E93]' : 'hover:bg-slate-100 text-slate-500'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {submittedResult ? (
          <div className="py-4 space-y-4 text-center">
            <div className="w-11 h-11 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <p className={`text-sm font-semibold ${primaryText}`}>已收到你的需求建议</p>
              <p className={`text-xs leading-relaxed ${mutedText}`}>
                已同步至 PostHog Survey 需求仓库
                {submittedResult.demand?.id && (
                  <span className={`block font-mono mt-1 ${primaryText}`}>
                    需求编号：{submittedResult.demand.id}
                  </span>
                )}
                {submittedResult.demand?.github_repo && (
                  <span className="block mt-0.5">
                    关联仓库：{submittedResult.demand.github_repo}
                  </span>
                )}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={handleResetForAnother}
                className={`h-10 rounded-xl border text-xs font-medium ${
                  isDark
                    ? 'bg-[#1C1C1E] border-white/10 text-white hover:bg-[#2C2C2E]'
                    : 'bg-slate-100 border-slate-200 text-slate-800 hover:bg-slate-200'
                }`}
              >
                继续提需求
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {loadingSurvey && (
              <div className={`text-[11px] flex items-center gap-1.5 ${mutedText}`}>
                <RefreshCw className="w-3 h-3 animate-spin text-[#FF5C00]" />
                <span>正在同步最新问卷配置...</span>
              </div>
            )}

            {survey.questions.map(renderQuestion)}

            <div className="space-y-1.5">
              <span className={`text-xs font-medium block ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}>
                模块标签（选填）
              </span>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TAGS.map((tag) => {
                  const active = selectedTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag)}
                      className={`px-2.5 h-7 rounded-full border text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-[#FF5C00]/15 border-[#FF5C00] text-[#FF5C00]'
                          : isDark
                            ? 'bg-[#1C1C1E] border-white/10 text-[#A1A1AA] hover:text-white'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>

            {errorMsg && (
              <p
                role="alert"
                className="text-xs rounded-xl px-3 py-2 bg-red-500/10 border border-red-500/30 text-red-400"
              >
                {errorMsg}
              </p>
            )}

            <div className="pt-1 flex items-center justify-between gap-2">
              <span className={`text-[11px] truncate ${mutedText}`}>
                目标仓库：{survey.github_repo}
              </span>
              <button
                type="submit"
                disabled={submitting}
                data-testid="survey-submit-btn"
                className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                {submitting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{submitting ? '提交中...' : '提交需求'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
