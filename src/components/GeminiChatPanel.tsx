import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { Article, ChatMessage } from '../types';
import { streamGeminiChatMessage } from '../lib/aiClient';

interface Props {
  articles: Article[];
  contextArticle: Article | null;
  onSelectContextArticle: (article: Article | null) => void;
  messages: ChatMessage[];
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  theme?: 'dark' | 'light';
  userId?: string;
}

const QUICK_PROMPTS = [
  {
    title: '提炼核心观点',
    prompt: '请用结构化 Markdown 提炼当前文章最核心的三个反直觉观点，并指出潜在局限。',
  },
  {
    title: '端云架构对比',
    prompt: '用对比表格总结端侧 LiteRT-LM Gemma 与云端 Gemini 在订阅阅读流中的分工策略。',
  },
  {
    title: '生成分享提纲',
    prompt: '帮我将这篇文章的技术要点整理成一份 3 分钟团队分享提纲，包含关键结论与代码示例。',
  },
];

const CodeBlock: React.FC<{
  language?: string;
  code: string;
  isDark: boolean;
}> = ({ language, code, isDark }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div
      className={`my-3 rounded-xl overflow-hidden border ${
        isDark ? 'border-white/10 bg-[#0B0B0D]' : 'border-slate-200 bg-slate-950'
      }`}
    >
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 bg-white/[0.04] text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 text-slate-300 hover:text-white transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? '已复制' : '复制代码'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed font-mono text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const GeminiChatPanel: React.FC<Props> = ({
  articles,
  contextArticle,
  onSelectContextArticle,
  messages,
  onMessagesChange,
  theme = 'light',
  userId,
}) => {
  const isDark = theme === 'dark';
  const [input, setInput] = useState('');
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isStreaming = streamingMsgId !== null;

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth' });
  }, [messages, isStreaming]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Auto-resize composer textarea cleanly up to 160px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(44, el.scrollHeight))}px`;
  }, [input]);

  const markdownComponents: Components = useMemo(
    () => ({
      h1: ({ children }) => (
        <h1
          className={`text-lg font-bold tracking-tight mt-4 mb-2 first:mt-0 ${
            isDark ? 'text-white' : 'text-slate-900'
          }`}
        >
          {children}
        </h1>
      ),
      h2: ({ children }) => (
        <h2
          className={`text-base font-bold tracking-tight mt-4 mb-2 first:mt-0 ${
            isDark ? 'text-white' : 'text-slate-900'
          }`}
        >
          {children}
        </h2>
      ),
      h3: ({ children }) => (
        <h3
          className={`text-sm font-semibold mt-3.5 mb-1.5 first:mt-0 ${
            isDark ? 'text-white' : 'text-slate-900'
          }`}
        >
          {children}
        </h3>
      ),
      p: ({ children }) => (
        <p className="leading-[1.75] my-2.5 first:mt-0 last:mb-0 break-words">{children}</p>
      ),
      ul: ({ children }) => <ul className="list-disc pl-5 my-2.5 space-y-1.5">{children}</ul>,
      ol: ({ children }) => <ol className="list-decimal pl-5 my-2.5 space-y-1.5">{children}</ol>,
      li: ({ children }) => <li className="leading-relaxed">{children}</li>,
      blockquote: ({ children }) => (
        <blockquote
          className={`my-3 pl-3.5 py-1 border-l-2 border-[#FF5C00] italic ${
            isDark ? 'text-[#A1A1AA] bg-white/[0.02]' : 'text-slate-600 bg-slate-50'
          }`}
        >
          {children}
        </blockquote>
      ),
      hr: () => (
        <hr className={`my-4 border-t ${isDark ? 'border-white/10' : 'border-slate-200'}`} />
      ),
      a: ({ href, children }) => (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className={`underline underline-offset-2 font-medium ${
            isDark ? 'text-[#FF8533] hover:text-[#FF5C00]' : 'text-[#1D4ED8] hover:text-[#1E40AF]'
          }`}
        >
          {children}
        </a>
      ),
      strong: ({ children }) => (
        <strong className={isDark ? 'font-semibold text-white' : 'font-semibold text-slate-950'}>
          {children}
        </strong>
      ),
      table: ({ children }) => (
        <div
          className={`my-3 overflow-x-auto rounded-xl border ${
            isDark ? 'border-white/10' : 'border-slate-200'
          }`}
        >
          <table className="w-full text-left border-collapse text-xs">{children}</table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className={isDark ? 'bg-white/[0.05] text-white' : 'bg-slate-50 text-slate-900'}>
          {children}
        </thead>
      ),
      th: ({ children }) => (
        <th
          className={`px-3 py-2 font-semibold border-b ${
            isDark ? 'border-white/10' : 'border-slate-200'
          }`}
        >
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td
          className={`px-3 py-2 border-b align-top ${
            isDark ? 'border-white/[0.06]' : 'border-slate-100'
          }`}
        >
          {children}
        </td>
      ),
      code: ({ className, children }) => {
        const match = /language-(\w+)/.exec(className || '');
        const rawText = String(children).replace(/\n$/, '');
        const isBlock = Boolean(match) || rawText.includes('\n');
        if (isBlock) {
          return <CodeBlock language={match?.[1]} code={rawText} isDark={isDark} />;
        }
        return (
          <code
            className={`px-1.5 py-0.5 rounded-md font-mono text-[0.88em] ${
              isDark
                ? 'bg-white/10 text-[#FFB380]'
                : 'bg-slate-100 text-slate-900 border border-slate-200/70'
            }`}
          >
            {children}
          </code>
        );
      },
      pre: ({ children }) => <>{children}</>,
    }),
    [isDark],
  );

  const handleStopStreaming = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreamingMsgId(null);
  };

  const runStreamTurn = async (historyForApi: ChatMessage[]) => {
    setErrorMsg(null);
    const assistantMsgId = `msg-${Date.now()}-m`;
    const placeholderMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'model',
      content: '',
      timestamp: new Date().toISOString(),
    };

    onMessagesChange([...historyForApi, placeholderMsg]);
    setStreamingMsgId(assistantMsgId);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamGeminiChatMessage({
        messages: historyForApi.map((m) => ({ role: m.role, content: m.content })),
        userId,
        articleContext: contextArticle,
        signal: controller.signal,
        onMeta: ({ model }) => {
          onMessagesChange((prev) =>
            prev.map((m) => (m.id === assistantMsgId ? { ...m, modelUsed: model } : m)),
          );
        },
        onDelta: (chunk) => {
          onMessagesChange((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: m.content + chunk } : m,
            ),
          );
        },
        onDone: ({ reply, model, timestamp }) => {
          onMessagesChange((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, content: reply || m.content, modelUsed: model, timestamp }
                : m,
            ),
          );
        },
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User intentionally stopped streaming; keep any partial tokens received so far
        onMessagesChange((prev) =>
          prev.filter((m) => !(m.id === assistantMsgId && m.content.trim().length === 0)),
        );
      } else {
        const msg = err instanceof Error ? err.message : '流式对话请求失败，请稍后重试。';
        setErrorMsg(msg);
        onMessagesChange((prev) =>
          prev.filter((m) => !(m.id === assistantMsgId && m.content.trim().length === 0)),
        );
      }
    } finally {
      abortRef.current = null;
      setStreamingMsgId(null);
    }
  };

  const handleSend = async (customPrompt?: string) => {
    const text = (customPrompt ?? input).trim();
    if (!text || isStreaming) return;

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    if (!customPrompt) setInput('');
    await runStreamTurn(nextHistory);
  };

  const handleRegenerateLast = async () => {
    if (isStreaming || messages.length === 0) return;
    const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;
    const cutoff = messages.length - lastUserIdx;
    const historyUpToLastUser = messages.slice(0, cutoff);
    await runStreamTurn(historyUpToLastUser);
  };

  const handleCopyMessage = (msg: ChatMessage) => {
    void navigator.clipboard?.writeText(msg.content).then(() => {
      setCopiedMsgId(msg.id);
      window.setTimeout(() => {
        setCopiedMsgId((curr) => (curr === msg.id ? null : curr));
      }, 1800);
    });
  };

  return (
    <div
      data-testid="ai-chat-panel"
      className={`rounded-2xl flex flex-col overflow-hidden ${
        isDark
          ? 'bg-[#09090B] border border-white/10 h-[calc(100vh-200px)] min-h-[500px]'
          : 'bg-white border border-slate-200 h-[calc(100vh-148px)] min-h-[560px]'
      }`}
    >
      {/* Clean Top Bar (Context Selector + New Thread) */}
      <header
        className={`h-14 px-4 sm:px-5 border-b flex items-center justify-between gap-3 shrink-0 ${
          isDark ? 'border-white/[0.08] bg-[#0C0C0E]' : 'border-slate-200 bg-white'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-7 h-7 rounded-lg bg-[#FF5C00] text-white flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0 flex-1 flex items-center gap-2.5">
            <span
              className={`text-sm font-semibold whitespace-nowrap shrink-0 ${
                isDark ? 'text-white' : 'text-slate-900'
              }`}
            >
              AI 研读
            </span>
            <span aria-hidden="true" className={isDark ? 'text-white/20' : 'text-slate-300'}>
              /
            </span>
            <label htmlFor="chat-article-context" className="sr-only">
              选择绑定的文章上下文
            </label>
            <select
              id="chat-article-context"
              value={contextArticle?.id ?? ''}
              onChange={(e) => {
                const found = articles.find((a) => a.id === e.target.value) ?? null;
                onSelectContextArticle(found);
              }}
              className={`max-w-[260px] sm:max-w-sm w-full h-8 px-2.5 text-xs rounded-lg truncate focus:outline-none ${
                isDark
                  ? 'bg-[#18181B] border border-white/10 text-[#E5E5EA] focus:border-[#FF5C00]'
                  : 'bg-slate-50 border border-slate-200 text-slate-700 focus:border-[#FF5C00]'
              }`}
            >
              <option value="">自由跨库对话（未绑定单篇）</option>
              {articles.map((art) => (
                <option key={art.id} value={art.id}>
                  [{art.category}] {art.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            handleStopStreaming();
            onMessagesChange([]);
            setErrorMsg(null);
          }}
          className={`inline-flex items-center gap-1.5 px-3 h-8 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
            isDark
              ? 'bg-[#18181B] border-white/10 text-[#E5E5EA] hover:bg-[#27272A]'
              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新对话</span>
        </button>
      </header>

      {/* Scrollable Centered Message Thread */}
      <div
        aria-label="对话消息记录"
        className={`flex-1 overflow-y-auto px-4 sm:px-6 py-6 ${
          isDark ? 'bg-[#09090B]' : 'bg-[#FAFAFB]'
        }`}
      >
        <div className="max-w-3xl mx-auto space-y-6">
          {messages.length === 0 ? (
            <div className="py-10 sm:py-14 space-y-8">
              <div className="space-y-2.5 text-center max-w-lg mx-auto">
                <div className="w-11 h-11 rounded-2xl bg-[#FF5C00]/15 border border-[#FF5C00]/30 text-[#FF5C00] flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5" />
                </div>
                <h3
                  className={`text-lg sm:text-xl font-semibold tracking-tight ${
                    isDark ? 'text-white' : 'text-slate-900'
                  }`}
                >
                  {contextArticle ? `围绕《${contextArticle.title}》深度研读` : '今天想研读什么内容？'}
                </h3>
                <p className={`text-xs leading-relaxed ${isDark ? 'text-[#8E8E93]' : 'text-slate-500'}`}>
                  支持流式实时输出与完整 Markdown（标题、表格、列表与代码块），云端模型由服务端统一安全路由。
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {QUICK_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => void handleSend(item.prompt)}
                    className={`text-left p-3.5 rounded-xl border transition-colors flex flex-col justify-between gap-2 ${
                      isDark
                        ? 'bg-[#141416] border-white/[0.08] hover:border-[#FF5C00]/60 text-[#E5E5EA]'
                        : 'bg-white border-slate-200 hover:border-[#FF5C00]/60 text-slate-800'
                    }`}
                  >
                    <span className="text-xs font-semibold text-[#FF5C00]">{item.title}</span>
                    <span
                      className={`text-xs leading-relaxed line-clamp-3 ${
                        isDark ? 'text-[#A1A1AA]' : 'text-slate-600'
                      }`}
                    >
                      {item.prompt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isThisStreaming = msg.id === streamingMsgId;
              const isLastModel = !isUser && idx === messages.length - 1;

              if (isUser) {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div
                      className={`max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                        isDark
                          ? 'bg-[#242428] text-white border border-white/[0.08]'
                          : 'bg-slate-900 text-white'
                      }`}
                    >
                      {msg.content}
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="flex items-start gap-3 sm:gap-3.5">
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 border ${
                      isDark
                        ? 'bg-[#FF5C00]/15 border-[#FF5C00]/30 text-[#FF5C00]'
                        : 'bg-[#FF5C00]/10 border-[#FF5C00]/25 text-[#FF5C00]'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                  </div>

                  <div className="flex-1 min-w-0 space-y-2">
                    <div
                      className={`flex items-center gap-2 text-[11px] ${
                        isDark ? 'text-[#8E8E93]' : 'text-slate-500'
                      }`}
                    >
                      <span className={`font-medium ${isDark ? 'text-[#E5E5EA]' : 'text-slate-800'}`}>
                        墨流 AI 助手
                      </span>
                      {msg.modelUsed && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{msg.modelUsed}</span>
                        </>
                      )}
                      {isThisStreaming && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#FF5C00]">流式输出中</span>
                        </>
                      )}
                    </div>

                    <div
                      data-testid="ai-markdown-body"
                      className={`text-sm leading-relaxed ${
                        isDark ? 'text-[#E5E5EA]' : 'text-slate-800'
                      }`}
                    >
                      {msg.content ? (
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={markdownComponents}
                        >
                          {msg.content}
                        </ReactMarkdown>
                      ) : (
                        isThisStreaming && (
                          <span
                            className={`text-xs ${isDark ? 'text-[#8E8E93]' : 'text-slate-500'}`}
                          >
                            正在连接云端流式通道并思考...
                          </span>
                        )
                      )}
                      {isThisStreaming && msg.content && (
                        <span
                          aria-hidden="true"
                          className="inline-block w-1.5 h-4 ml-1 align-middle bg-[#FF5C00] animate-pulse rounded-xs"
                        />
                      )}
                    </div>

                    {!isThisStreaming && msg.content && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(msg)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] transition-colors ${
                            isDark
                              ? 'text-[#8E8E93] hover:text-white hover:bg-white/[0.06]'
                              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
                          }`}
                        >
                          {copiedMsgId === msg.id ? (
                            <Check className="w-3 h-3 text-emerald-500" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedMsgId === msg.id ? '已复制' : '复制'}</span>
                        </button>

                        {isLastModel && (
                          <button
                            type="button"
                            onClick={() => void handleRegenerateLast()}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] transition-colors ${
                              isDark
                                ? 'text-[#8E8E93] hover:text-white hover:bg-white/[0.06]'
                                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
                            }`}
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>重新生成</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {errorMsg && (
            <div
              role="alert"
              className={`rounded-xl px-4 py-3 text-xs border ${
                isDark
                  ? 'bg-red-950/50 border-red-500/30 text-red-300'
                  : 'bg-red-50 border-red-200 text-[#B91C1C]'
              }`}
            >
              {errorMsg}
            </div>
          )}

          <div ref={threadEndRef} />
        </div>
      </div>

      {/* Mature Floating Composer Bar */}
      <div
        className={`px-4 sm:px-6 py-3.5 border-t shrink-0 ${
          isDark ? 'border-white/[0.08] bg-[#0C0C0E]' : 'border-slate-200 bg-white'
        }`}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!isStreaming) {
              void handleSend();
            }
          }}
          className="max-w-3xl mx-auto"
        >
          {contextArticle && (
            <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
              <span
                className={`inline-flex items-center gap-1.5 truncate ${
                  isDark ? 'text-[#A1A1AA]' : 'text-slate-600'
                }`}
              >
                <BookOpen className="w-3 h-3 text-[#FF5C00] shrink-0" />
                <span className="truncate">当前上下文：{contextArticle.title}</span>
              </span>
              <button
                type="button"
                onClick={() => onSelectContextArticle(null)}
                aria-label="解除文章上下文"
                className={`p-0.5 rounded hover:bg-white/10 shrink-0 ${
                  isDark ? 'text-[#8E8E93]' : 'text-slate-400 hover:text-slate-700'
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div
            className={`flex items-end gap-2 rounded-2xl border p-2 transition-colors ${
              isDark
                ? 'bg-[#161618] border-white/10 focus-within:border-[#FF5C00]'
                : 'bg-slate-50 border-slate-300 focus-within:border-[#FF5C00] focus-within:bg-white'
            }`}
          >
            <label htmlFor="gemini-chat-input" className="sr-only">
              输入您想探讨的问题
            </label>
            <textarea
              ref={textareaRef}
              id="gemini-chat-input"
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (!isStreaming) {
                    void handleSend();
                  }
                }
              }}
              placeholder="输入问题，按 Enter 发送，Shift + Enter 换行..."
              className={`flex-1 px-2.5 py-2 text-sm bg-transparent resize-none focus:outline-none max-h-40 ${
                isDark
                  ? 'text-white placeholder:text-[#636366]'
                  : 'text-slate-900 placeholder:text-slate-400'
              }`}
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={handleStopStreaming}
                aria-label="停止生成"
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                  isDark
                    ? 'bg-white text-black hover:bg-neutral-200'
                    : 'bg-slate-900 text-white hover:bg-slate-800'
                }`}
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                aria-label="发送消息"
                className="w-10 h-10 rounded-xl bg-[#FF5C00] hover:bg-[#E05100] text-white disabled:opacity-35 flex items-center justify-center shrink-0 transition-colors"
              >
                <ArrowUp className="w-4 h-4" />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};
