import React, { useRef, useState } from 'react';
import { BookmarkPlus, Image as ImageIcon, RefreshCw, Upload } from 'lucide-react';
import type { ImageAnalysisRecord } from '../types';
import { analyzeImageWithGemini } from '../lib/aiClient';

interface Props {
  records: ImageAnalysisRecord[];
  onAddRecord: (record: ImageAnalysisRecord) => void;
  onSaveAsArticle: (record: ImageAnalysisRecord) => void;
}

const PRESET_PROMPTS = [
  '提取截图中的核心文章观点、数据指标并自动归类打标。',
  '详细解读这张技术架构图或信息图中的模块关系与关键结论。',
  '识别图片中的文字与图表趋势，并给出客观的行业背景延伸分析。',
];

export const ImageAnalyzerView: React.FC<Props> = ({
  records,
  onAddRecord,
  onSaveAsArticle,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    mimeType: string;
    base64: string;
    previewUrl: string;
  } | null>(null);
  const [prompt, setPrompt] = useState(PRESET_PROMPTS[0]);
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeRecord, setActiveRecord] = useState<ImageAnalysisRecord | null>(records[0] ?? null);
  const [archivedIds, setArchivedIds] = useState<Set<string>>(new Set());

  const handleFileChange = (file: File | undefined) => {
    setErrorMsg(null);
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      setErrorMsg('仅支持 PNG、JPEG、WebP 或 GIF 格式的图片。');
      return;
    }
    if (file.size > 7 * 1024 * 1024) {
      setErrorMsg('图片大小不能超过 7MB。');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      setSelectedFile({
        name: file.name,
        mimeType: file.type,
        base64,
        previewUrl: dataUrl,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('请先上传一张图片再开始解析。');
      return;
    }

    setAnalyzing(true);
    setErrorMsg(null);
    try {
      const result = await analyzeImageWithGemini({
        imageBase64: selectedFile.base64,
        mimeType: selectedFile.mimeType,
        prompt: prompt.trim() || PRESET_PROMPTS[0],
      });

      const record: ImageAnalysisRecord = {
        id: `img-${Date.now()}`,
        fileName: selectedFile.name,
        previewUrl: selectedFile.previewUrl,
        prompt: prompt.trim() || PRESET_PROMPTS[0],
        title: result.title,
        category: result.category,
        tags: result.tags,
        summary: result.summary,
        keyInsights: result.keyInsights,
        detailedAnalysis: result.detailedAnalysis,
        createdAt: result.createdAt,
      };
      onAddRecord(record);
      setActiveRecord(record);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '图片解析失败，请稍后重试。');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="space-y-8">
      <header className="pb-5 border-b border-slate-200 space-y-1.5">
        <h2 className="text-2xl font-serif font-semibold text-slate-900">
          图文与截图深度解析
        </h2>
        <p className="text-sm text-slate-600 max-w-2xl">
          上传社交媒体长图、论文图表、技术架构图或新闻截图，调用 <span className="font-mono text-slate-800">gemini-4-neon</span> 多模态视觉理解引擎自动提炼摘要、分类标签并支持一键归档至您的阅读推荐流。
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Upload & Prompt Form */}
        <form
          onSubmit={handleAnalyze}
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-800 block">1. 上传待分析图片</span>

            <input
              ref={fileInputRef}
              id="vision-file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={(e) => handleFileChange(e.target.files?.[0])}
              className="sr-only"
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFileChange(e.dataTransfer.files?.[0]);
              }}
              className="w-full border border-dashed border-slate-300 hover:border-[#1D4ED8] rounded-xl p-6 text-center transition-colors bg-[#F8F9FA]/70 flex flex-col items-center gap-2.5"
            >
              {selectedFile ? (
                <>
                  <img
                    src={selectedFile.previewUrl}
                    alt={selectedFile.name}
                    className="max-h-52 w-auto object-contain rounded-lg border border-slate-200"
                  />
                  <span className="text-xs font-mono text-slate-600 truncate max-w-full">
                    {selectedFile.name} · 点击更换图片
                  </span>
                </>
              ) : (
                <>
                  <Upload className="w-6 h-6 text-slate-400" />
                  <span className="text-sm font-medium text-slate-800">
                    点击选择或拖拽图片到此处
                  </span>
                  <span className="text-xs text-slate-500">
                    支持 PNG / JPEG / WebP / GIF，最大 7MB
                  </span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-2">
            <label htmlFor="vision-prompt-input" className="text-xs font-semibold text-slate-800 block">
              2. 分析指令
            </label>
            <textarea
              id="vision-prompt-input"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="w-full px-3.5 py-2.5 text-xs leading-relaxed border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
            <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-[11px] text-slate-500">
              {PRESET_PROMPTS.map((p, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setPrompt(p)}
                  className="text-[#1D4ED8] hover:underline text-left"
                >
                  预设 {i + 1}
                </button>
              ))}
            </div>
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs text-[#B91C1C] bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
              {errorMsg}
            </p>
          )}

          <button
            type="submit"
            disabled={analyzing || !selectedFile}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-lg transition-colors"
          >
            {analyzing ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <ImageIcon className="w-4 h-4" />
            )}
            <span>{analyzing ? '正在使用 Gemini 4 Neon 深度解析...' : '开始识图解析'}</span>
          </button>
        </form>

        {/* Right: Structured Vision Analysis Output */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          {!activeRecord ? (
            <div className="py-16 text-center space-y-2">
              <h3 className="text-base font-serif font-semibold text-slate-900">
                等待图片解析结果
              </h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                在左侧上传任意文章截图、研报数据图表或照片，解析完成后将在此处呈现结构化摘要、分类标签与关键洞察。
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-medium text-[#1D4ED8]">{activeRecord.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">gemini-4-neon</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeRecord.fileName}</span>
                  </div>
                  <h3 className="text-xl font-serif font-semibold text-slate-900">
                    {activeRecord.title}
                  </h3>
                  {activeRecord.tags.length > 0 && (
                    <p className="text-xs text-slate-500">
                      标签：{activeRecord.tags.join(' · ')}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={archivedIds.has(activeRecord.id)}
                  onClick={() => {
                    onSaveAsArticle(activeRecord);
                    setArchivedIds((prev) => new Set(prev).add(activeRecord.id));
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>{archivedIds.has(activeRecord.id) ? '已归档至阅读流' : '归档至阅读流'}</span>
                </button>
              </div>

              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-slate-700">核心摘要</h4>
                <p className="text-sm text-slate-800 leading-relaxed">{activeRecord.summary}</p>
              </div>

              {activeRecord.keyInsights.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-700">关键洞察与识别要点</h4>
                  <ol className="space-y-1.5 text-sm text-slate-700 list-decimal list-inside">
                    {activeRecord.keyInsights.map((insight, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {insight}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <h4 className="text-xs font-semibold text-slate-700">深度解读</h4>
                <p className="text-sm text-slate-700 leading-[1.75] whitespace-pre-wrap">
                  {activeRecord.detailedAnalysis}
                </p>
              </div>
            </div>
          )}

          {/* Session analysis history */}
          {records.length > 1 && (
            <div className="pt-4 border-t border-slate-200 space-y-2.5">
              <h4 className="text-xs font-semibold text-slate-700">本次会话解析记录</h4>
              <div className="flex flex-wrap gap-2">
                {records.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => setActiveRecord(rec)}
                    className={`px-3 py-1.5 text-xs rounded-md border transition-colors ${
                      activeRecord?.id === rec.id
                        ? 'border-[#1D4ED8] bg-[#1D4ED8]/5 text-[#1D4ED8] font-medium'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {rec.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
