import test from 'node:test';
import assert from 'node:assert/strict';
import { inferSourceType, isSafeExternalUrl, parseFeedXml, stripHtml } from './feedParser';

test('isSafeExternalUrl allows public HTTPS URLs and blocks SSRF targets', () => {
  assert.equal(isSafeExternalUrl('https://hnrss.org/frontpage').safe, true);
  assert.equal(isSafeExternalUrl('http://localhost:11434/api/tags').safe, false);
  assert.equal(isSafeExternalUrl('http://127.0.0.1:8080/feed').safe, false);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data/').safe, false);
  assert.equal(isSafeExternalUrl('http://192.168.1.1/rss').safe, false);
  assert.equal(isSafeExternalUrl('http://10.0.0.5/internal').safe, false);
  assert.equal(isSafeExternalUrl('javascript:alert(1)').safe, false);
  assert.equal(isSafeExternalUrl('file:///etc/passwd').safe, false);
});

test('parseFeedXml parses RSS 2.0 items and strips unsafe HTML/scripts', () => {
  const rss = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <title>Engineering Notes</title>
      <description>Systems &amp; AI</description>
      <item>
        <title><![CDATA[Scaling Local Gemma Inference]]></title>
        <link>https://blog.example.com/gemma-inference</link>
        <pubDate>Fri, 11 Dec 2026 10:00:00 GMT</pubDate>
        <category>AI</category>
        <category>Local LLM</category>
        <description><![CDATA[<p>Fast quantized <b>Gemma</b> models.</p><script>alert("xss")</script>]]></description>
      </item>
    </channel>
  </rss>`;

  const parsed = parseFeedXml(rss);
  assert.equal(parsed.feedTitle, 'Engineering Notes');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, 'Scaling Local Gemma Inference');
  assert.equal(parsed.items[0].url, 'https://blog.example.com/gemma-inference');
  assert.deepEqual(parsed.items[0].tags, ['AI', 'Local LLM']);
  assert.ok(!parsed.items[0].content.includes('<script>'));
  assert.ok(parsed.items[0].content.includes('Fast quantized Gemma models.'));
});

test('parseFeedXml parses Atom 1.0 entries correctly', () => {
  const atom = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <title>Design Dispatch</title>
    <entry>
      <title>Grid Rhythm in Digital Broadsheets</title>
      <link rel="alternate" href="https://design.example.org/grid-rhythm" />
      <updated>2026-12-11T12:00:00Z</updated>
      <author><name>Lin Mei</name></author>
      <category term="Typography" />
      <summary>Exploring editorial contrast and whitespace.</summary>
    </entry>
  </feed>`;

  const parsed = parseFeedXml(atom);
  assert.equal(parsed.feedTitle, 'Design Dispatch');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].author, 'Lin Mei');
  assert.equal(parsed.items[0].url, 'https://design.example.org/grid-rhythm');
  assert.deepEqual(parsed.items[0].tags, ['Typography']);
});

test('stripHtml decodes entities and collapses whitespace', () => {
  assert.equal(stripHtml('<p>A &amp; B &lt;3&gt;</p>'), 'A & B <3>');
});

test('inferSourceType identifies social, blog, and rss feeds', () => {
  assert.equal(inferSourceType('https://www.reddit.com/r/MachineLearning/.rss'), 'social');
  assert.equal(inferSourceType('https://newsletter.substack.com/feed'), 'blog');
  assert.equal(inferSourceType('https://hnrss.org/frontpage'), 'rss');
});
