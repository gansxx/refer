import React, { useEffect, useRef, useState } from 'react';
import { Send, Trash2 } from 'lucide-react';
import type { Article, ChatMessage, GeminiChatModel } from '../types';
import { sendGeminiChatMessage } from '../lib/aiClient';

interface Props {
  articles: Article[];
  contextArticle: Article | null;
  onSelectContextArticle: (article: Article | null) => void;
  messages: ChatMessage[];
  onMessagesChange: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
}

const MODEL_OPTIONS: Array<{
  id: GeminiChatModel;
  label: string;
  desc: string;
}> = [
  { id: 'gemini-4-hydrogen', label: '通用研读 · Hydrogen', desc: '均衡速度与理解力，适合日常文章问答' },
  { id: 'gemini-4-neon', label: '复杂交互 · Neon', desc: '高阶复杂分析、多视角比对与结构化推演' },
  { id: 'gemini-4-carbon', label: '深度推理 · Carbon', desc: '极限深度逻辑推理、技术架构批判与假设验证' },
  { id: 'gemini-3.5-flash-lite', label: '极速响应 · Flash Lite', desc: '毫秒级快速翻译、术语解释与简短问答' },
];

const QUICK_PROMPTS = [
  '请提炼当前文章最核心的三个反直觉观点，并指出潜在局限。',
  '对比本地 Gemma 与云端 Gemini 在我的日常订阅阅读流中应该如何分工？',
  '帮我将这篇文章的技术要点整理成一份 3 分钟团队分享提纲。',
];

export const GeminiChatPanel: React.FC<Props> = ({
  articles,
  contextArticle,
  onSelectContextArticle,
  messages,
  onMessagesChange,
}) => {
  const [selectedModel, setSelectedModel] = useState<GeminiChatModel>('gemini-4-hydrogen');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleSend = async (customPrompt?: string) => {
    const text = (customPrompt ?? input).trim();
    if (!text || sending) return;

    setErrorMsg(null);
    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    onMessagesChange(nextHistory);
    if (!customPrompt) setInput('');
    setSending(true);

    try {
      const res = await sendGeminiChatMessage({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        model: selectedModel,
        articleContext: contextArticle,
      });

      const modelMsg: ChatMessage = {
        id: `msg-${Date.now()}-m`,
        role: 'model',
        content: res.reply,
        modelUsed: res.model,
        timestamp: res.timestamp,
      };
      onMessagesChange((prev) => [...prev, modelMsg]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '发送消息失败，请稍后重试。');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl flex flex-col h-[calc(100vh-148px)] min-h-[560px] overflow-hidden">
      {/* Chat Header: Model & Context Selector */}
      <header className="px-6 py-4 border-b border-slate-200 space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-serif font-semibold text-slate-900">
              Gemini 多轮研读助手
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              保留完整多轮对话上下文，支持按任务难度切换推理模型并绑定任意订阅文章精读
            </p>
          </div>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onMessagesChange([]);
                setErrorMsg(null);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-[#B91C1C] hover:bg-red-50 rounded-md transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清空对话</span>
            </button>
          )}
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-1">
          {/* Model Segmented Control */}
          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70"
            role="group"
            aria-label="选择 Gemini 对话模型"
          >
            {MODEL_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.desc}
                onClick={() => setSelectedModel(opt.id)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  selectedModel === opt.id
                    ? 'bg-white text-[#1D4ED8] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Focused Article Context Selector */}
          <div className="flex items-center gap-2 min-w-0">
            <label htmlFor="chat-article-context" className="text-xs text-slate-500 whitespace-nowrap shrink-0">
              研读上下文：
            </label>
            <select
              id="chat-article-context"
              value={contextArticle?.id ?? ''}
              onChange={(e) => {
                const found = articles.find((a) => a.id === e.target.value) ?? null;
                onSelectContextArticle(found);
              }}
              className="max-w-xs w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 truncate focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            >
              <option value="">不限定单篇（自由跨库提问）</option>
              {articles.map((art) => (
                <option key={art.id} value={art.id}>
                  [{art.category}] {art.title}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {/* Scrollable Conversation Thread */}
      <div
        aria-label="对话消息记录"
        className="flex-1 overflow-y-auto px-6 py-6 space-y-5 bg-[#F8F9FA]/50"
      >
        {messages.length === 0 ? (
          <div className="max-w-xl mx-auto py-10 space-y-6">
            <div className="space-y-2 text-center">
              <h3 className="text-base font-serif font-semibold text-slate-900">
                {contextArticle ? `已载入《${contextArticle.title}》` : '开始一段深度资讯研读对话'}
              </h3>
              <p className="text-xs text-slate-500">
                当前模型：{MODEL_OPTIONS.find((m) => m.id === selectedModel)?.desc}
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-600">推荐提问示例：</p>
              <div className="grid grid-cols-1 gap-2">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSend(q)}
                    className="text-left px-4 py-3 text-xs text-slate-700 bg-white border border-slate-200 hover:border-[#1D4ED8] hover:text-[#1D4ED8] rounded-lg transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-2xl rounded-xl px-4 py-3.5 text-sm leading-relaxed space-y-1.5 ${
                  msg.role === 'user'
                    ? 'bg-[#1D4ED8] text-white'
                    : 'bg-white border border-slate-200 text-slate-800'
                }`}
              >
                <div
                  className={`flex items-center gap-2 text-[11px] ${
                    msg.role === 'user' ? 'text-blue-100' : 'text-slate-500'
                  }`}
                >
                  <span>{msg.role === 'user' ? '你' : '墨流研读助手'}</span>
                  {msg.modelUsed && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{msg.modelUsed}</span>
                    </>
                  )}
                </div>
                <div className="whitespace-pre-wrap break-words">{msg.content}</div>
              </div>
            </div>
          ))
        )}

        {sending && (
          <div className="flex justify-start">
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-500">
              正在由 <span className="font-mono text-slate-700">{selectedModel}</span> 思考并生成回答...
            </div>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="max-w-2xl bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs text-[#B91C1C]">
            {errorMsg}
          </div>
        )}

        <div ref={threadEndRef} />
      </div>

      {/* Chat Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="px-6 py-4 border-t border-slate-200 bg-white shrink-0"
      >
        <div className="flex items-end gap-3">
          <label htmlFor="gemini-chat-input" className="sr-only">
            输入您想探讨的问题
          </label>
          <textarea
            id="gemini-chat-input"
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="输入问题，按 Enter 发送（Shift + Enter 换行）..."
            className="flex-1 px-4 py-2.5 text-sm border border-slate-300 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-1.5 px-5 py-3 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>发送</span>
          </button>
        </div>
      </form>
    </div>
  );
};
