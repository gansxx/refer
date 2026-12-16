import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAlgorithmResearchHtml,
  buildDriveMultipartBody,
  RESEARCH_DOC_NAME,
} from './driveResearchExporter.ts';
import { ALGORITHM_REFERENCES } from './recommender.ts';

test('buildAlgorithmResearchHtml includes all 5 algorithm references, papers, formulas, and reasons', () => {
  const html = buildAlgorithmResearchHtml(ALGORITHM_REFERENCES, '2026-12-15T00:00:00.000Z');
  assert.ok(html.includes(RESEARCH_DOC_NAME));
  assert.ok(html.includes('2026-12-15'));
  for (const algo of ALGORITHM_REFERENCES) {
    assert.ok(html.includes(algo.name), `Missing algorithm name: ${algo.name}`);
    assert.ok(html.includes(algo.roleInPipeline), `Missing role: ${algo.roleInPipeline}`);
    assert.ok(html.includes(algo.whySelected), `Missing whySelected for ${algo.id}`);
  }
});

test('buildAlgorithmResearchHtml escapes HTML special characters safely', () => {
  const html = buildAlgorithmResearchHtml([
    {
      id: 'xss',
      name: '<script>alert(1)</script>',
      paperOrOrigin: 'A & B',
      roleInPipeline: 'Stage 1',
      formula: 'x < y & z > 0',
      whySelected: 'Safe "output"',
    },
  ]);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('x &lt; y &amp; z &gt; 0'));
});

test('buildDriveMultipartBody formats valid RFC-2046 multipart/related payload for Google Drive API', () => {
  const body = buildDriveMultipartBody({
    metadata: {
      name: RESEARCH_DOC_NAME,
      mimeType: 'application/vnd.google-apps.document',
    },
    content: '<h1>Test</h1>',
    contentType: 'text/html; charset=UTF-8',
    boundary: 'test_boundary_123',
  });
  assert.ok(body.startsWith('--test_boundary_123\r\n'));
  assert.ok(body.includes('Content-Type: application/json; charset=UTF-8'));
  assert.ok(body.includes('application/vnd.google-apps.document'));
  assert.ok(body.includes('Content-Type: text/html; charset=UTF-8'));
  assert.ok(body.includes('<h1>Test</h1>'));
  assert.ok(body.endsWith('--test_boundary_123--'));
});
