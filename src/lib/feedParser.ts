import type { SourceType } from '../types.ts';

export interface ParsedFeedItem {
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  excerpt: string;
  content: string;
  tags: string[];
}

export interface ParsedFeed {
  feedTitle: string;
  feedDescription: string;
  items: ParsedFeedItem[];
}

/**
 * SSRF guard: only allow public http(s) URLs; reject loopback, link-local,
 * cloud metadata IPs, private RFC1918 ranges, and dangerous schemes.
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

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { safe: false, reason: '出于安全限制，不允许抓取本地或内网地址。' };
  }

  // Block IPv6 loopback / unique local / link-local
  if (
    hostname === '::1' ||
    hostname === '0:0:0:0:0:0:0:1' ||
    hostname.startsWith('fe80:') ||
    hostname.startsWith('fc') ||
    hostname.startsWith('fd')
  ) {
    return { safe: false, reason: '不允许访问 IPv6 本地或私有网段地址。' };
  }

  // Check IPv4 literals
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

export function stripHtml(input: string): string {
  if (!input) return '';
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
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
  const altMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (altMatch?.[1]) return altMatch[1].trim();
  const hrefMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (hrefMatch?.[1]) return hrefMatch[1].trim();
  return stripHtml(extractTagContent(block, ['link', 'guid', 'id']));
}

function extractCategories(block: string): string[] {
  const tags: string[] = [];
  const catRegex = /<category(?:\s+[^>]*)?(?:\/>|>([\s\S]*?)<\/category>)/gi;
  let match: RegExpExecArray | null;
  while ((match = catRegex.exec(block)) !== null) {
    const fullTag = match[0];
    const termAttr = fullTag.match(/term=["']([^"']+)["']/i);
    const val = stripHtml(termAttr?.[1] ?? match[1] ?? '');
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

/**
 * Pure XML parser supporting RSS 2.0 (<item>) and Atom 1.0 (<entry>) feeds.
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

    const rawLink = isAtom
      ? extractAtomLink(block)
      : stripHtml(extractTagContent(block, ['link', 'guid']));
    const url = /^https?:\/\//i.test(rawLink) ? rawLink : fallbackUrl;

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
      'description',
      'summary',
    ]);
    const cleanContent = stripHtml(rawContent);
    const excerpt =
      cleanContent.length > 220 ? `${cleanContent.slice(0, 220).trim()}...` : cleanContent;

    items.push({
      title: title.slice(0, 200),
      url,
      author: author.slice(0, 80),
      publishedAt,
      excerpt: excerpt || title,
      content: cleanContent.slice(0, 6000) || excerpt || title,
      tags: extractCategories(block),
    });
  }

  return { feedTitle, feedDescription, items };
}

export function inferSourceType(url: string): SourceType {
  const lower = url.toLowerCase();
  if (
    lower.includes('reddit.com') ||
    lower.includes('mastodon') ||
    lower.includes('bsky.app') ||
    lower.includes('youtube.com/feeds') ||
    lower.includes('nitter') ||
    lower.includes('x.com')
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
