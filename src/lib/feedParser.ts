import type { SocialMetadata, SourceType, VideoMetadata } from '../types.ts';

export interface ParsedFeedItem {
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  excerpt: string;
  content: string;
  tags: string[];
  coverImage?: string;
  videoMeta?: VideoMetadata;
  socialMeta?: SocialMetadata;
}

export interface ParsedFeed {
  feedTitle: string;
  feedDescription: string;
  items: ParsedFeedItem[];
}

export interface ExtractedArticlePage {
  title: string;
  content: string;
  excerpt: string;
  coverImage?: string;
  paragraphsCount: number;
  isLikelyListingPage?: boolean;
}

export interface HtmlListingCandidate {
  title: string;
  url: string;
  snippet: string;
}

/**
 * SSRF guard: only allow public http(s) URLs; reject loopback, link-local,
 * cloud metadata IPs, private RFC1918 ranges, embedded credentials, and dangerous schemes.
 */
export function isSafeExternalUrl(rawUrl: string): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { safe: false, reason: 'URL 格式无效，请输入完整的 http:// 或 https:// 地址。' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: '仅支持 http:// 或 https:// 协议的订阅源。' };
  }

  if (parsed.username || parsed.password) {
    return { safe: false, reason: 'URL 不允许包含内嵌凭据。' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { safe: false, reason: '出于安全限制，不允许抓取本地或内网地址。' };
  }

  if (
    hostname === '::1' ||
    hostname === '0:0:0:0:0:0:0:1' ||
    hostname.startsWith('fe80:') ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd')
  ) {
    return { safe: false, reason: '不允许访问 IPv6 本地或私有网段地址。' };
  }

  const ipv4Match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { safe: false, reason: '出于安全限制，不允许访问私有或保留 IP 地址。' };
    }
  }

  return { safe: true };
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
  rarr: '→',
  larr: '←',
  laquo: '«',
  raquo: '»',
};

export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&([a-z]+);/gi, (full, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? full);
}

export function stripHtml(input: string): string {
  if (!input) return '';
  const stripped = input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
}

/**
 * Converts HTML fragment (e.g. RSS <content:encoded>) into multi-paragraph plain text
 * preserving natural paragraph breaks instead of collapsing everything into one line.
 */
export function htmlToReadableParagraphs(input: string): string {
  if (!input) return '';
  const unwrapped = input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h1|h2|h3|h4|h5|h6|li|blockquote|pre|section|article|tr)>/gi, '\n\n')
    .replace(/<(?:p|h1|h2|h3|h4|li|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(unwrapped);
  const paragraphs = decoded
    .split(/\n{2,}|\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length >= 2);

  return paragraphs.join('\n\n').trim();
}

/**
 * Extracts an HTML attribute value supporting double-quoted, single-quoted,
 * AND unquoted HTML5 minified attributes (e.g., `href=/2026/12/post/` or `rel=alternate`).
 */
function readHtmlAttribute(tag: string, attrName: string): string | undefined {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const quoted = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  if (quoted) {
    return (quoted[1] ?? quoted[2] ?? '').trim();
  }
  const unquoted = tag.match(new RegExp(`\\b${escaped}\\s*=\\s*([^\\s"'=<>` + '`' + `]+)`, 'i'));
  if (unquoted?.[1]) {
    return unquoted[1].replace(/\/$/, (m, offset, str) => (offset === str.length - 1 && !str.includes('://') ? '/' : m)).trim();
  }
  return undefined;
}

function extractTagContent(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(':', '\\:');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = block.match(regex);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return '';
}

function extractAtomLink(block: string): string {
  const linkTags = block.match(/<(?:atom:)?link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const rel = (readHtmlAttribute(tag, 'rel') ?? '').toLowerCase();
    const href = readHtmlAttribute(tag, 'href');
    if ((rel === 'alternate' || rel === '') && href) return decodeHtmlEntities(href);
  }
  for (const tag of linkTags) {
    const rel = (readHtmlAttribute(tag, 'rel') ?? '').toLowerCase();
    const href = readHtmlAttribute(tag, 'href');
    if (rel !== 'self' && rel !== 'enclosure' && href) return decodeHtmlEntities(href);
  }
  return stripHtml(extractTagContent(block, ['link', 'guid', 'id']));
}

function extractEntryPermalink(block: string, isAtom: boolean, fallbackUrl: string): string {
  const candidates: string[] = [];
  if (isAtom) {
    candidates.push(extractAtomLink(block));
  } else {
    const directLink = stripHtml(extractTagContent(block, ['link']));
    if (directLink) candidates.push(directLink);
    const attrLink = extractAtomLink(block);
    if (attrLink) candidates.push(attrLink);
    const guid = stripHtml(extractTagContent(block, ['guid']));
    if (guid && /^https?:\/\//i.test(guid)) candidates.push(guid);
  }

  for (const raw of candidates) {
    const cleaned = decodeHtmlEntities(raw).trim();
    if (!cleaned) continue;
    if (/^https?:\/\//i.test(cleaned)) {
      return cleaned;
    }
    if (fallbackUrl && (cleaned.startsWith('/') || !cleaned.includes(' '))) {
      try {
        const resolved = new URL(cleaned, fallbackUrl).toString();
        if (/^https?:\/\//i.test(resolved)) return resolved;
      } catch {
        // ignore invalid relative link
      }
    }
  }
  return fallbackUrl;
}

function extractMediaImage(block: string): string | undefined {
  const mediaMatch =
    block.match(/<media:content[^>]*url=["']([^"']+)["'][^>]*>/i) ||
    block.match(/<media:thumbnail[^>]*url=["']([^"']+)["'][^>]*>/i) ||
    block.match(/<enclosure[^>]*type=["']image\/[^"']*["'][^>]*url=["']([^"']+)["'][^>]*>/i) ||
    block.match(/<img[^>]*src=["'](https?:\/\/[^"']+)["'][^>]*>/i);
  if (mediaMatch?.[1] && /^https?:\/\//i.test(mediaMatch[1])) {
    return mediaMatch[1].trim();
  }
  return undefined;
}

function extractCategories(block: string): string[] {
  const tags: string[] = [];
  const catRegex = /<category(?:\s+[^>]*)?(?:\/>|>([\s\S]*?)<\/category>)/gi;
  let match: RegExpExecArray | null;
  while ((match = catRegex.exec(block)) !== null) {
    const fullTag = match[0];
    const termAttr = readHtmlAttribute(fullTag, 'term');
    const val = stripHtml(termAttr ?? match[1] ?? '');
    if (val && val.length <= 32 && !tags.includes(val)) {
      tags.push(val);
    }
    if (tags.length >= 6) break;
  }
  return tags;
}

function normalizeDate(rawDate: string): string {
  if (!rawDate) return new Date().toISOString();
  const parsed = Date.parse(rawDate);
  if (Number.isNaN(parsed)) return new Date().toISOString();
  return new Date(parsed).toISOString();
}

function extractVideoMeta(
  block: string,
  entryUrl: string,
  author: string,
  coverImage?: string,
): VideoMetadata | undefined {
  // 1. YouTube Atom feed (<yt:videoId> or youtube.com/watch?v=)
  const ytIdFromTag = stripHtml(extractTagContent(block, ['yt:videoId']));
  const ytIdFromUrl =
    entryUrl.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/i)?.[1] ??
    '';
  const ytId = ytIdFromTag || ytIdFromUrl;
  if (ytId) {
    const thumb =
      coverImage || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    return {
      videoUrl: `https://www.youtube.com/watch?v=${ytId}`,
      embedUrl: `https://www.youtube-nocookie.com/embed/${ytId}`,
      platform: 'youtube',
      channelName: author,
      thumbnailUrl: thumb,
      metadataOnly: true,
    };
  }

  // 2. Bilibili video link (BV... or av...)
  const bvMatch = entryUrl.match(/bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i);
  if (bvMatch?.[1]) {
    return {
      videoUrl: entryUrl,
      embedUrl: `https://player.bilibili.com/player.html?bvid=${bvMatch[1]}&high_quality=1&autoplay=0`,
      platform: 'bilibili',
      channelName: author,
      thumbnailUrl: coverImage,
      metadataOnly: true,
    };
  }

  // 3. Vimeo video link
  const vimeoMatch = entryUrl.match(/vimeo\.com\/(\d{6,12})/i);
  if (vimeoMatch?.[1]) {
    return {
      videoUrl: entryUrl,
      embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
      platform: 'vimeo',
      channelName: author,
      thumbnailUrl: coverImage,
      metadataOnly: true,
    };
  }

  // 4. Generic RSS video enclosure or media:content medium="video"
  const videoEnclosure =
    block.match(/<enclosure[^>]*type=["']video\/[^"']*["'][^>]*url=["'](https?:\/\/[^"']+)["'][^>]*>/i) ||
    block.match(/<enclosure[^>]*url=["'](https?:\/\/[^"']+)["'][^>]*type=["']video\/[^"']*["'][^>]*>/i) ||
    block.match(/<media:content[^>]*medium=["']video["'][^>]*url=["'](https?:\/\/[^"']+)["'][^>]*>/i) ||
    block.match(/<media:content[^>]*type=["']video\/[^"']*["'][^>]*url=["'](https?:\/\/[^"']+)["'][^>]*>/i);

  if (videoEnclosure?.[1]) {
    const durMatch = block.match(/duration=["'](\d+)["']/i);
    return {
      videoUrl: videoEnclosure[1].trim(),
      platform: 'direct',
      durationSeconds: durMatch?.[1] ? Number(durMatch[1]) : undefined,
      channelName: author,
      thumbnailUrl: coverImage,
      metadataOnly: true,
    };
  }

  return undefined;
}

function extractSocialMeta(entryUrl: string, author: string): SocialMetadata | undefined {
  const lower = entryUrl.toLowerCase();
  if (lower.includes('x.com/') || lower.includes('twitter.com/') || lower.includes('nitter')) {
    const handleMatch = entryUrl.match(/(?:x\.com|twitter\.com|nitter[^/]*)\/([^/?#]+)/i);
    return {
      platform: 'x',
      handle: handleMatch?.[1] ? `@${handleMatch[1].replace(/^@/, '')}` : author,
    };
  }
  if (lower.includes('bsky.app/')) {
    const handleMatch = entryUrl.match(/bsky\.app\/profile\/([^/?#]+)/i);
    return {
      platform: 'bluesky',
      handle: handleMatch?.[1] ? `@${handleMatch[1]}` : author,
    };
  }
  if (lower.includes('mastodon') || /\/@[^/]+\/\d+/.test(entryUrl)) {
    const handleMatch = entryUrl.match(/\/(@[^/?#]+)/);
    return {
      platform: 'mastodon',
      handle: handleMatch?.[1] || author,
    };
  }
  if (lower.includes('reddit.com/r/')) {
    const subMatch = entryUrl.match(/reddit\.com\/(r\/[^/?#]+)/i);
    return {
      platform: 'reddit',
      handle: subMatch?.[1] || author,
    };
  }
  return undefined;
}

/**
 * Pure XML parser supporting RSS 2.0 (<item>), Atom 1.0 (<entry>), YouTube video Atom,
 * and social feeds (Mastodon, Bluesky, Reddit, X/Nitter/RSSHub).
 * Video items strictly retain metadata only (never storing video streams or heavy HTML).
 */
export function parseFeedXml(xml: string, fallbackUrl = ''): ParsedFeed {
  const isAtom = /<feed[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);

  const channelHeader = isAtom
    ? xml.split(/<entry[\s>]/i)[0] ?? xml
    : xml.split(/<item[\s>]/i)[0] ?? xml;

  const feedTitle = stripHtml(extractTagContent(channelHeader, ['title'])) || '未命名订阅源';
  const feedDescription = stripHtml(
    extractTagContent(channelHeader, ['description', 'subtitle', 'tagline']),
  );

  const entryRegex = isAtom
    ? /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi
    : /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;

  const items: ParsedFeedItem[] = [];
  let match: RegExpExecArray | null;

  while ((match = entryRegex.exec(xml)) !== null && items.length < 15) {
    const block = match[1];
    const title = stripHtml(extractTagContent(block, ['title']));
    if (!title) continue;

    const url = extractEntryPermalink(block, isAtom, fallbackUrl);

    const rawAuthor = isAtom
      ? extractTagContent(extractTagContent(block, ['author']), ['name']) ||
        extractTagContent(block, ['author'])
      : extractTagContent(block, ['dc:creator', 'author', 'creator']);
    const author = stripHtml(rawAuthor) || feedTitle;

    const rawDate = extractTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const publishedAt = normalizeDate(stripHtml(rawDate));

    const rawContent = extractTagContent(block, [
      'content:encoded',
      'content',
      'media:description',
      'description',
      'summary',
    ]);
    const rawDesc = extractTagContent(block, ['media:description', 'description', 'summary']);
    const readableContent = htmlToReadableParagraphs(rawContent);
    const flatExcerptSource = stripHtml(rawDesc || rawContent);
    const excerpt =
      flatExcerptSource.length > 220
        ? `${flatExcerptSource.slice(0, 220).trim()}...`
        : flatExcerptSource;

    const coverImage = extractMediaImage(block);
    const videoMeta = extractVideoMeta(block, url, author, coverImage);
    const socialMeta = videoMeta ? undefined : extractSocialMeta(url, author);

    // For large video files: strictly retain concise metadata only (max 600 chars description, zero binary download)
    const storedContent = videoMeta
      ? (flatExcerptSource || title).slice(0, 600)
      : readableContent.slice(0, 18000) || excerpt || title;

    items.push({
      title: title.slice(0, 200),
      url: videoMeta?.videoUrl || url,
      author: author.slice(0, 80),
      publishedAt,
      excerpt: excerpt || title,
      content: storedContent,
      tags: extractCategories(block),
      coverImage: videoMeta?.thumbnailUrl || coverImage,
      videoMeta,
      socialMeta,
    });
  }

  return { feedTitle, feedDescription, items };
}

/**
 * Discovers RSS/Atom <link rel="alternate"> endpoints embedded in HTML pages,
 * supporting both quoted and HTML5 minified unquoted attributes.
 */
export function discoverFeedLinksInHtml(html: string, baseUrl: string): string[] {
  const found: string[] = [];
  const linkRegex = /<link\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    const rel = (readHtmlAttribute(tag, 'rel') ?? '').toLowerCase();
    const type = (readHtmlAttribute(tag, 'type') ?? '').toLowerCase();
    if (!rel.includes('alternate')) continue;
    if (!/^application\/(rss\+xml|atom\+xml|xml|feed\+json)$/.test(type)) continue;
    const href = readHtmlAttribute(tag, 'href');
    if (!href) continue;
    try {
      const resolved = new URL(href, baseUrl).toString();
      if (!found.includes(resolved)) found.push(resolved);
    } catch {
      // Ignore malformed relative href
    }
  }
  return found;
}

const BOILERPLATE_LINE_RE =
  /^(share on\b|weekly tips on\b|trusted by \d|subscribe to\b|sign up for\b|read more\b|leave a comment|0 comments|\d+ min read|related articles|advertisement|sponsored by)/i;

/**
 * Extracts readable multi-paragraph article content & og:image from a full HTML page.
 * Fixes common real-world pitfalls:
 * - Supports HTML5 minified unquoted attributes (`property=og:image`, `role=main`)
 * - Evaluates ALL `<article>` blocks and detects multi-card listing/home pages instead
 *   of blindly stopping at the first short teaser card
 * - Strips navigation/share/newsletter boilerplate and decodes typographic HTML entities
 */
export function extractReadableArticleContent(
  html: string,
  baseUrl: string,
): ExtractedArticlePage {
  let ogTitle = '';
  let ogImageRaw: string | undefined;

  const metaRegex = /<meta\b[^>]*>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(html)) !== null) {
    const tag = metaMatch[0];
    const prop = (readHtmlAttribute(tag, 'property') ?? '').toLowerCase();
    const name = (readHtmlAttribute(tag, 'name') ?? '').toLowerCase();
    const contentAttr = readHtmlAttribute(tag, 'content');
    if (!contentAttr) continue;
    if (!ogTitle && (prop === 'og:title' || name === 'twitter:title')) {
      ogTitle = contentAttr;
    }
    if (!ogImageRaw && (prop === 'og:image' || name === 'twitter:image')) {
      ogImageRaw = contentAttr;
    }
  }
  if (!ogTitle) {
    ogTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  }

  let coverImage: string | undefined;
  if (ogImageRaw) {
    try {
      const resolved = new URL(ogImageRaw.trim(), baseUrl).toString();
      if (/^https?:\/\//i.test(resolved)) coverImage = resolved;
    } catch {
      // Ignore invalid image url
    }
  }

  // Strip non-content boilerplate blocks first
  const cleanedHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ');

  // Inspect ALL <article> blocks so a listing page with multiple short <article> cards
  // is properly detected and a single full-length <article> is selected cleanly.
  const articleBlocks = Array.from(
    cleanedHtml.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi),
    (m) => ({
      html: m[1],
      textLen: stripHtml(m[1]).length,
    }),
  );

  const longestArticle = articleBlocks.sort((a, b) => b.textLen - a.textLen)[0];
  const isHomepagePath = (() => {
    try {
      const p = new URL(baseUrl).pathname.replace(/\/+$/, '');
      return p === '' || p === '/articles' || p === '/blog' || p === '/news';
    } catch {
      return false;
    }
  })();

  // Multi-card listing page detection: >= 3 <article> cards and the longest card is still short (< 1200 chars)
  const isLikelyListingPage =
    (articleBlocks.length >= 3 && (longestArticle?.textLen ?? 0) < 1200) ||
    (isHomepagePath && (longestArticle?.textLen ?? 0) < 1200);

  const mainMatch = cleanedHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  let targetRegion: string;
  if (longestArticle && longestArticle.textLen >= 500 && !isLikelyListingPage) {
    targetRegion = longestArticle.html;
  } else if (mainMatch?.[1] && stripHtml(mainMatch[1]).length >= 500) {
    targetRegion = mainMatch[1];
  } else if (longestArticle && longestArticle.textLen > 260) {
    targetRegion = longestArticle.html;
  } else {
    targetRegion = cleanedHtml;
  }

  // Strip embedded article <header> (author bio / share links) if article body still has rich paragraphs
  const withoutInnerHeader = targetRegion.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, ' ');
  if (stripHtml(withoutInnerHeader).length > 400) {
    targetRegion = withoutInnerHeader;
  }

  const paragraphs: string[] = [];
  const pRegex = /<(?:p|h2|h3|blockquote|li)\b[^>]*>([\s\S]*?)<\/(?:p|h2|h3|blockquote|li)>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRegex.exec(targetRegion)) !== null) {
    const text = stripHtml(m[1]);
    if (text.length < 24) continue;
    if (BOILERPLATE_LINE_RE.test(text)) continue;
    // Skip short comma-separated tag lists like "Debugging , Mobile , Apps"
    if (text.length < 48 && (text.match(/,/g) || []).length >= 2 && !/[.!?。！？]/.test(text)) {
      continue;
    }
    if (!paragraphs.includes(text)) {
      paragraphs.push(text);
    }
    if (paragraphs.length >= 120) break;
  }

  const content =
    paragraphs.length > 0
      ? paragraphs.join('\n\n').slice(0, 18000)
      : stripHtml(targetRegion).slice(0, 8000);
  const firstPara = paragraphs[0] || content;
  const excerpt = firstPara.length > 220 ? `${firstPara.slice(0, 220).trim()}...` : firstPara;

  return {
    title: stripHtml(ogTitle).slice(0, 200),
    content,
    excerpt,
    coverImage,
    paragraphsCount: paragraphs.length,
    isLikelyListingPage,
  };
}

/**
 * Extracts candidate article links from a non-RSS HTML listing page for AI dynamic scraping.
 * Supports both quoted and HTML5 minified unquoted `href=...` attributes.
 */
export function extractHtmlListingCandidates(
  html: string,
  baseUrl: string,
  linkPattern?: string,
): HtmlListingCandidate[] {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ');

  let regexFilter: RegExp | null = null;
  if (linkPattern && linkPattern.trim().length > 0 && linkPattern.length <= 120) {
    try {
      regexFilter = new RegExp(linkPattern.trim(), 'i');
    } catch {
      regexFilter = null;
    }
  }

  const baseParsed = new URL(baseUrl);
  const seen = new Set<string>();
  const candidates: HtmlListingCandidate[] = [];
  const aRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = aRegex.exec(cleaned)) !== null && candidates.length < 30) {
    const attrs = match[1];
    const href = readHtmlAttribute(`<a ${attrs}>`, 'href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) {
      continue;
    }
    const text = stripHtml(match[2]);
    if (text.length < 10 || text.length > 180) continue;
    if (
      /^(login|sign in|subscribe|privacy|terms|about|contact|home|next|prev|read more|continue reading|登录|注册|关于我们|隐私)$/i.test(
        text,
      )
    ) {
      continue;
    }

    let resolved: string;
    try {
      const u = new URL(href, baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (u.pathname === '/' || u.href === baseUrl) continue;
      if (u.hostname !== baseParsed.hostname && u.pathname.length < 12) continue;
      resolved = u.toString();
    } catch {
      continue;
    }

    if (regexFilter && !regexFilter.test(resolved)) continue;
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    candidates.push({
      title: text,
      url: resolved,
      snippet: text,
    });
  }

  return candidates;
}

/**
 * Incremental diff helper: checks candidate items against previously seen URLs
 * and returns ONLY unseen items so we never waste bandwidth re-scraping old pages.
 */
export function computeIncrementalNewItems<T extends { url: string }>(
  candidates: T[],
  seenUrls: Iterable<string>,
): { newItems: T[]; skippedCount: number } {
  const seenSet = new Set(Array.from(seenUrls, (u) => u.trim()));
  const newItems: T[] = [];
  let skippedCount = 0;

  for (const item of candidates) {
    const key = item.url.trim();
    if (!key || seenSet.has(key)) {
      skippedCount++;
      continue;
    }
    seenSet.add(key);
    newItems.push(item);
  }

  return { newItems, skippedCount };
}

/**
 * Folo-style social media & video channel URL normalizer:
 * Maps native YouTube channels, Bluesky profiles, Mastodon profiles, and Reddit subreddits
 * directly to their official RSS/Atom feed endpoints.
 */
export function resolveSocialOrVideoFeedUrl(rawUrl: string): {
  feedUrl: string;
  sourceType: SourceType;
  transformed: boolean;
} {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/\/+$/, '');

    // YouTube channel ID -> official YouTube Atom feed
    if ((host === 'www.youtube.com' || host === 'youtube.com') && path.startsWith('/channel/')) {
      const channelId = path.split('/')[2];
      if (channelId) {
        return {
          feedUrl: `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
          sourceType: 'video',
          transformed: true,
        };
      }
    }

    // Bluesky profile -> official Bluesky RSS feed
    if (host === 'bsky.app' && /^\/profile\/[^/]+$/i.test(path)) {
      return {
        feedUrl: `https://bsky.app${path}/rss`,
        sourceType: 'social',
        transformed: true,
      };
    }

    // Mastodon profile -> native .rss feed
    if ((host.includes('mastodon') || host === 'fosstodon.org' || host === 'hachyderm.io') && /^\/@[^/]+$/i.test(path)) {
      return {
        feedUrl: `${u.origin}${path}.rss`,
        sourceType: 'social',
        transformed: true,
      };
    }

    // Reddit subreddit -> official /.rss feed
    if ((host === 'www.reddit.com' || host === 'reddit.com' || host === 'old.reddit.com') && /^\/r\/[^/]+$/i.test(path)) {
      return {
        feedUrl: `https://www.reddit.com${path}/.rss`,
        sourceType: 'social',
        transformed: true,
      };
    }
  } catch {
    // Fall back to raw URL
  }

  return {
    feedUrl: trimmed,
    sourceType: inferSourceType(trimmed),
    transformed: false,
  };
}

export function inferSourceType(url: string): SourceType {
  const lower = url.toLowerCase();
  if (
    lower.includes('youtube.com/feeds') ||
    lower.includes('youtube.com/channel') ||
    lower.includes('youtube.com/@') ||
    lower.includes('youtu.be') ||
    lower.includes('bilibili.com') ||
    lower.includes('vimeo.com') ||
    lower.includes('/youtube/') ||
    lower.includes('/bilibili/')
  ) {
    return 'video';
  }
  if (
    lower.includes('reddit.com') ||
    lower.includes('mastodon') ||
    lower.includes('fosstodon') ||
    lower.includes('hachyderm') ||
    lower.includes('bsky.app') ||
    lower.includes('nitter') ||
    lower.includes('x.com') ||
    lower.includes('twitter.com') ||
    lower.includes('threads.net') ||
    lower.includes('/twitter/') ||
    lower.includes('/weibo/') ||
    lower.includes('/telegram/')
  ) {
    return 'social';
  }
  if (
    lower.includes('substack.com') ||
    lower.includes('medium.com') ||
    lower.includes('blog') ||
    lower.includes('ghost')
  ) {
    return 'blog';
  }
  return 'rss';
}
