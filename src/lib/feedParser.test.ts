import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeIncrementalNewItems,
  discoverFeedLinksInHtml,
  extractHtmlListingCandidates,
  extractReadableArticleContent,
  inferSourceType,
  isSafeExternalUrl,
  parseFeedXml,
  stripHtml,
} from './feedParser';

test('isSafeExternalUrl allows public HTTPS URLs and blocks SSRF targets and embedded credentials', () => {
  assert.equal(isSafeExternalUrl('https://hnrss.org/frontpage').safe, true);
  assert.equal(isSafeExternalUrl('http://localhost:11434/api/tags').safe, false);
  assert.equal(isSafeExternalUrl('http://127.0.0.1:8080/feed').safe, false);
  assert.equal(isSafeExternalUrl('http://169.254.169.254/latest/meta-data/').safe, false);
  assert.equal(isSafeExternalUrl('http://192.168.1.1/rss').safe, false);
  assert.equal(isSafeExternalUrl('http://10.0.0.5/internal').safe, false);
  assert.equal(isSafeExternalUrl('https://user:pass@example.com/feed').safe, false);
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

test('extractReadableArticleContent extracts full multi-paragraph body and og:image while stripping nav/scripts', () => {
  const html = `<!doctype html>
  <html>
    <head>
      <title>Deep Systems Analysis</title>
      <meta property="og:image" content="https://cdn.example.com/hero.jpg" />
    </head>
    <body>
      <nav><a href="/">Home</a><a href="/about">About</a></nav>
      <article>
        <h1>Deep Systems Analysis</h1>
        <p>First long paragraph discussing modern distributed storage architectures, Raft consensus latencies, and write-ahead log compaction in production clusters.</p>
        <p>Second detailed paragraph explaining how zero-copy networking and io_uring reduce tail latency by over forty percent on NVMe storage nodes.</p>
        <script>console.log('malicious');</script>
      </article>
      <footer>Copyright 2026</footer>
    </body>
  </html>`;

  const extracted = extractReadableArticleContent(html, 'https://example.com/posts/systems');
  assert.equal(extracted.paragraphsCount, 2);
  assert.equal(extracted.coverImage, 'https://cdn.example.com/hero.jpg');
  assert.ok(extracted.content.includes('distributed storage architectures'));
  assert.ok(extracted.content.includes('zero-copy networking'));
  assert.ok(!extracted.content.includes('malicious'));
  assert.ok(!extracted.content.includes('Copyright 2026'));
});

test('discoverFeedLinksInHtml finds quoted and HTML5 unquoted alternate RSS/Atom feeds', () => {
  const html = `<html><head>
    <link rel="alternate" type="application/rss+xml" title="Main RSS" href="/rss.xml" />
    <link rel=alternate type=application/rss+xml title="Smashing" href=https://www.smashingmagazine.com/feed/>
  </head></html>`;
  const links = discoverFeedLinksInHtml(html, 'https://blog.example.com/');
  assert.deepEqual(links, [
    'https://blog.example.com/rss.xml',
    'https://www.smashingmagazine.com/feed/',
  ]);
});

test('extractReadableArticleContent detects multi-card homepage listing pages and decodes typographic entities', () => {
  const homepageHtml = `<html><body>
    <article><h2>Debugging Mobile Applications On Real Devices</h2><p>A mobile app can behave differently depending on the device, OS version, or network conditions.</p></article>
    <article><h2>Second Card</h2><p>Another short teaser summary card on the homepage listing.</p></article>
    <article><h2>Third Card</h2><p>Yet another preview card on the homepage.</p></article>
  </body></html>`;
  const listResult = extractReadableArticleContent(homepageHtml, 'https://www.smashingmagazine.com/');
  assert.equal(listResult.isLikelyListingPage, true);

  const fullArticleHtml = `<html><body><article role=main>
    <header><p>Share on Twitter, LinkedIn</p></header>
    <p>Before exploring debugging on real devices, let&rsquo;s first understand why mobile environments vary across Android &amp; iOS hardware&mdash;from GPU drivers to thermal throttling.</p>
    <p>Second detailed paragraph with over two hundred characters of real technical content discussing Chrome DevTools, Safari Web Inspector, ADB shell profiling, and automated real-device cloud testing pipelines for mobile teams.</p>
    <p>Third substantial paragraph detailing how network throttling, offline cache synchronization, and battery optimization policies impact background workers on physical smartphones.</p>
  </article></body></html>`;
  const fullResult = extractReadableArticleContent(
    fullArticleHtml,
    'https://www.smashingmagazine.com/2026/12/debugging-mobile-applications-real-devices/',
  );
  assert.equal(fullResult.isLikelyListingPage, false);
  assert.equal(fullResult.paragraphsCount, 3);
  assert.ok(fullResult.content.includes('let’s first understand'));
  assert.ok(fullResult.content.includes('hardware—from'));
  assert.ok(!fullResult.content.includes('Share on Twitter'));
});

test('extractHtmlListingCandidates handles unquoted HTML5 hrefs and computeIncrementalNewItems diffs unseen links', () => {
  const html = `<html><body><main>
    <a href=/essays/how-to-do-great-work.html>How to Do Great Work in Modern Engineering</a>
    <a href="/essays/founder-mode.html">Founder Mode and Organizational Clarity</a>
    <a href="/login">Sign in</a>
  </main></body></html>`;

  const candidates = extractHtmlListingCandidates(html, 'https://paulgraham.com/articles.html', '/essays/');
  assert.equal(candidates.length, 2);

  const seen = new Set(['https://paulgraham.com/essays/how-to-do-great-work.html']);
  const diff = computeIncrementalNewItems(candidates, seen);
  assert.equal(diff.newItems.length, 1);
  assert.equal(diff.skippedCount, 1);
  assert.equal(diff.newItems[0].url, 'https://paulgraham.com/essays/founder-mode.html');
});

test('stripHtml decodes entities and collapses whitespace', () => {
  assert.equal(stripHtml('<p>A &amp; B &lt;3&gt; &rsquo;ok&rsquo;</p>'), 'A & B <3> ’ok’');
});

test('inferSourceType identifies social, blog, and rss feeds', () => {
  assert.equal(inferSourceType('https://www.reddit.com/r/MachineLearning/.rss'), 'social');
  assert.equal(inferSourceType('https://newsletter.substack.com/feed'), 'blog');
  assert.equal(inferSourceType('https://hnrss.org/frontpage'), 'rss');
});

test('parseFeedXml resolves relative RSS/Atom links and avoids falling back to feed URL', () => {
  const rss = `<?xml version="1.0"?>
  <rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
    <channel>
      <title>Relative Feed</title>
      <item>
        <title>Deep Dive Post</title>
        <link>/2026/12/deep-dive-post/</link>
        <description>Short snippet</description>
      </item>
      <item>
        <title>Atom Link Fallback Post</title>
        <atom:link rel="alternate" href="https://example.org/articles/atom-fallback" />
        <description>Another snippet</description>
      </item>
    </channel>
  </rss>`;

  const parsed = parseFeedXml(rss, 'https://example.org/feed.xml');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].url, 'https://example.org/2026/12/deep-dive-post/');
  assert.equal(parsed.items[1].url, 'https://example.org/articles/atom-fallback');
});

test('parseFeedXml parses YouTube video Atom feed as metadata-only with <=600 char description', () => {
  const longDesc = 'Detailed video description '.repeat(60);
  const ytAtom = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
    <title>Google DeepMind</title>
    <entry>
      <yt:videoId>dQw4w9WgXcQ</yt:videoId>
      <title>AlphaFold Next Architecture Walkthrough</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" />
      <author><name>Google DeepMind</name></author>
      <published>2026-12-14T10:00:00+00:00</published>
      <media:group>
        <media:thumbnail url="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" />
        <media:description>${longDesc}</media:description>
      </media:group>
    </entry>
  </feed>`;

  const parsed = parseFeedXml(ytAtom, 'https://www.youtube.com/feeds/videos.xml?channel_id=UCP7jMXSY2xbc3KCAE0MHQ-A');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].videoMeta?.metadataOnly, true);
  assert.equal(parsed.items[0].videoMeta?.platform, 'youtube');
  assert.equal(
    parsed.items[0].videoMeta?.embedUrl,
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  );
  assert.ok(parsed.items[0].content.length <= 605);
  assert.equal(inferSourceType('https://www.youtube.com/feeds/videos.xml?channel_id=UC123'), 'video');
});

test('resolveSocialOrVideoFeedUrl normalizes Bluesky, Mastodon, Reddit, and YouTube URLs to RSS/Atom feeds', async () => {
  const { resolveSocialOrVideoFeedUrl } = await import('./feedParser');
  const yt = resolveSocialOrVideoFeedUrl('https://www.youtube.com/channel/UCP7jMXSY2xbc3KCAE0MHQ-A');
  assert.equal(yt.sourceType, 'video');
  assert.equal(
    yt.feedUrl,
    'https://www.youtube.com/feeds/videos.xml?channel_id=UCP7jMXSY2xbc3KCAE0MHQ-A',
  );

  const bsky = resolveSocialOrVideoFeedUrl('https://bsky.app/profile/karpathy.bsky.social');
  assert.equal(bsky.sourceType, 'social');
  assert.equal(bsky.feedUrl, 'https://bsky.app/profile/karpathy.bsky.social/rss');

  const masto = resolveSocialOrVideoFeedUrl('https://mastodon.social/@gargron');
  assert.equal(masto.sourceType, 'social');
  assert.equal(masto.feedUrl, 'https://mastodon.social/@gargron.rss');

  const reddit = resolveSocialOrVideoFeedUrl('https://www.reddit.com/r/LocalLLaMA');
  assert.equal(reddit.sourceType, 'social');
  assert.equal(reddit.feedUrl, 'https://www.reddit.com/r/LocalLLaMA/.rss');
});


