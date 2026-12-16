import { ALGORITHM_REFERENCES, type AlgorithmReference } from './recommender.ts';

export const RESEARCH_DOC_NAME =
  '墨流 FolioStream — 参考推荐算法调研清单（学术论文与工业界实践）';

export interface DriveResearchFile {
  id: string;
  name: string;
  webViewLink?: string;
  modifiedTime?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates a clean UTF-8 HTML document representing the full recommendation algorithm
 * research checklist so Google Drive converts it cleanly into a native Google Doc.
 */
export function buildAlgorithmResearchHtml(
  references: AlgorithmReference[] = ALGORITHM_REFERENCES,
  exportedAtIso: string = new Date().toISOString(),
): string {
  const dateLabel = exportedAtIso.slice(0, 10);
  const sections = references
    .map(
      (algo, idx) => `
      <section style="margin-bottom:20px;padding-bottom:14px;border-bottom:1px solid #e2e8f0;">
        <p style="margin:0 0 4px 0;color:#1d4ed8;font-size:12px;font-weight:bold;">
          0${idx + 1}. ${escapeHtml(algo.roleInPipeline)}
        </p>
        <h2 style="margin:0 0 6px 0;font-size:16px;color:#0f172a;">
          ${escapeHtml(algo.name)}
        </h2>
        <p style="margin:0 0 8px 0;font-size:12px;color:#475569;">
          <strong>来源 / 论文：</strong>${escapeHtml(algo.paperOrOrigin)}
        </p>
        <p style="margin:0 0 8px 0;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;font-family:monospace;font-size:12px;color:#1e293b;">
          ${escapeHtml(algo.formula)}
        </p>
        <p style="margin:0;font-size:13px;line-height:1.6;color:#334155;">
          <strong>选型理由：</strong>${escapeHtml(algo.whySelected)}
        </p>
      </section>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(RESEARCH_DOC_NAME)}</title>
</head>
<body style="font-family:sans-serif;color:#0f172a;max-width:820px;margin:0 auto;line-height:1.6;">
  <h1 style="font-size:22px;margin-bottom:6px;">${escapeHtml(RESEARCH_DOC_NAME)}</h1>
  <p style="font-size:12px;color:#64748b;margin-top:0;margin-bottom:18px;">
    导出自 墨流 FolioStream 服务端管理台 · 归档日期：${escapeHtml(dateLabel)} · 仅归档至本人私有 Google Drive
  </p>
  <p style="font-size:13px;color:#334155;margin-bottom:20px;">
    针对个人与团队多源资讯阅读的「强时效、冷启动、防茧房」特征，墨流 FolioStream 推荐引擎采用多阶段混合排序架构，整合以下 ${references.length} 项经典学术与工业界实践算法：
  </p>
  ${sections}
</body>
</html>`;
}

/**
 * Builds a RFC-2046 multipart/related payload for Google Drive v3 upload API.
 */
export function buildDriveMultipartBody(params: {
  metadata: Record<string, unknown>;
  content: string;
  contentType: string;
  boundary: string;
}): string {
  const { metadata, content, contentType, boundary } = params;
  return [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${contentType}`,
    '',
    content,
    `--${boundary}--`,
  ].join('\r\n');
}

/**
 * Lists existing research checklist files previously created by this app (drive.file scope).
 */
export async function findExistingResearchDocsInDrive(
  accessToken: string,
): Promise<DriveResearchFile[]> {
  const escapedName = RESEARCH_DOC_NAME.replace(/'/g, "\\'");
  const q = encodeURIComponent(`name = '${escapedName}' and trashed = false`);
  const fields = encodeURIComponent('files(id,name,webViewLink,modifiedTime)');
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=modifiedTime%20desc&pageSize=5`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (res.status === 401) {
    throw new Error('DRIVE_AUTH_EXPIRED');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `查询 Google Drive 失败 (${res.status})`);
  }
  return Array.isArray(data.files) ? (data.files as DriveResearchFile[]) : [];
}

/**
 * Creates a new private Google Doc in the user's Google Drive containing the algorithm research checklist.
 */
export async function createResearchDocInDrive(
  accessToken: string,
  references: AlgorithmReference[] = ALGORITHM_REFERENCES,
): Promise<DriveResearchFile> {
  const boundary = `foliostream_drive_${Date.now()}`;
  const html = buildAlgorithmResearchHtml(references);
  const body = buildDriveMultipartBody({
    metadata: {
      name: RESEARCH_DOC_NAME,
      mimeType: 'application/vnd.google-apps.document',
      description: '墨流 FolioStream 参考推荐算法调研清单（学术论文与工业界实践）',
    },
    content: html,
    contentType: 'text/html; charset=UTF-8',
    boundary,
  });

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  if (res.status === 401) {
    throw new Error('DRIVE_AUTH_EXPIRED');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `写入 Google Drive 失败 (${res.status})`);
  }
  return data as DriveResearchFile;
}

/**
 * Updates an existing Google Doc previously created by this app (must only be called after explicit user confirmation).
 */
export async function updateResearchDocInDrive(
  accessToken: string,
  fileId: string,
  references: AlgorithmReference[] = ALGORITHM_REFERENCES,
): Promise<DriveResearchFile> {
  const boundary = `foliostream_drive_upd_${Date.now()}`;
  const html = buildAlgorithmResearchHtml(references);
  const body = buildDriveMultipartBody({
    metadata: {
      name: RESEARCH_DOC_NAME,
      description: '墨流 FolioStream 参考推荐算法调研清单（学术论文与工业界实践）',
    },
    content: html,
    contentType: 'text/html; charset=UTF-8',
    boundary,
  });

  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,webViewLink,modifiedTime`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  if (res.status === 401) {
    throw new Error('DRIVE_AUTH_EXPIRED');
  }
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `更新 Google Drive 文档失败 (${res.status})`);
  }
  return data as DriveResearchFile;
}
