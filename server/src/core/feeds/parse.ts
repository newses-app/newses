import { parseFeed as parseAnyFeed } from 'feedsmith';
import { parseFeedDate } from './dates.ts';
import { httpUrl } from './url.ts';

export interface ParsedEnclosure {
  url: string;
  mimeType: string | null;
  length: number | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
}

export interface ParsedEntry {
  /** Null when the feed provides none; ingest derives one. */
  guid: string | null;
  link: string | null;
  /** The page with the entry's comments, when the feed gives one. */
  commentsUrl: string | null;
  title: string | null;
  author: string | null;
  content: string | null;
  publishedAt: Date | null;
  updatedAt: Date | null;
  enclosures: ParsedEnclosure[];
  categories: string[];
  /** Language tag of the entry, else of its feed. */
  lang: string | null;
}

export interface ParsedFeed {
  format: 'rss' | 'atom' | 'rdf' | 'json';
  title: string | null;
  siteUrl: string | null;
  /** Publisher's suggested minimum time between fetches (RSS `ttl`, `sy:updatePeriod`). */
  ttlSeconds: number | null;
  entries: ParsedEntry[];
}

export class FeedParseError extends Error {
  override name = 'FeedParseError';
}

type Text = string | { value?: string } | undefined;
interface MediaContent {
  url?: string;
  type?: string;
  fileSize?: number;
  width?: number;
  height?: number;
  duration?: number;
}
interface Media {
  contents?: MediaContent[];
  groups?: { contents?: MediaContent[]; description?: Text }[];
  description?: Text;
}

const text = (value: Text): string | null =>
  (typeof value === 'string' ? value : value?.value)?.trim() || null;

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i;

/** The first value that is a language tag. Feeds also write `en_US`, and `English`, which isn't. */
function languageTag(...values: (string | undefined)[]): string | null {
  for (const value of values) {
    const tag = value?.trim().replaceAll('_', '-');
    if (tag && tag.length <= 35 && LANGUAGE_TAG.test(tag)) return tag;
  }
  return null;
}

function mediaEnclosures(media: Media | undefined, base: string | null): ParsedEnclosure[] {
  const contents = [
    ...(media?.contents ?? []),
    ...(media?.groups ?? []).flatMap((g) => g.contents ?? []),
  ];
  return contents.flatMap((m) => {
    const url = httpUrl(m.url, base);
    return url
      ? [
          {
            url,
            mimeType: m.type ?? null,
            length: m.fileSize ?? null,
            width: m.width ?? null,
            height: m.height ?? null,
            durationSeconds: m.duration ?? null,
          },
        ]
      : [];
  });
}

function uniqueByUrl(enclosures: ParsedEnclosure[]): ParsedEnclosure[] {
  const seen = new Set<string>();
  return enclosures.filter((e) => !seen.has(e.url) && seen.add(e.url));
}

function enclosure(url: string | null, mimeType?: string, length?: number): ParsedEnclosure[] {
  return url
    ? [
        {
          url,
          mimeType: mimeType ?? null,
          length: length ?? null,
          width: null,
          height: null,
          durationSeconds: null,
        },
      ]
    : [];
}

/** Longer comments addresses are left out rather than cut, as a cut one leads elsewhere. */
const MAX_COMMENTS_URL = 4000;

function commentsUrl(input: string | undefined, base: string): string | null {
  const url = httpUrl(input, base);
  return url && url.length <= MAX_COMMENTS_URL ? url : null;
}

/** Atom's `replies` link to a page (RFC 4685); one of another or no type is a feed of comments. */
const repliesPage = (links?: { href?: string; rel?: string; type?: string }[]) =>
  links?.find(
    (l) =>
      l.rel === 'replies' && /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(l.type ?? ''),
  )?.href;

const PERIOD_SECONDS: Record<string, number> = {
  hourly: 3600,
  daily: 86_400,
  weekly: 604_800,
  monthly: 2_592_000,
  yearly: 31_536_000,
};

/** Seconds between updates from RSS `ttl` (minutes) or the syndication module. */
function ttlSeconds(
  ttl: number | undefined,
  sy?: { updatePeriod?: string; updateFrequency?: number },
) {
  if (ttl !== undefined && Number.isFinite(ttl) && ttl > 0) return Math.round(ttl * 60);
  const period = PERIOD_SECONDS[sy?.updatePeriod?.trim().toLowerCase() ?? ''];
  if (period === undefined) return null;
  const frequency = sy?.updateFrequency && sy.updateFrequency > 0 ? sy.updateFrequency : 1;
  return Math.round(period / frequency);
}

/** Parses RSS 0.9x/2.0, RSS 1.0 (RDF), Atom 0.3/1.0, or JSON Feed into the entry model. */
export function parseFeed(body: string, feedUrl: string): ParsedFeed {
  let parsed: ReturnType<typeof parseAnyFeed>;
  try {
    parsed = parseAnyFeed(body);
  } catch (err) {
    throw new FeedParseError(err instanceof Error ? err.message : 'Unrecognised feed', {
      cause: err,
    });
  }

  switch (parsed.format) {
    case 'rss': {
      const feed = parsed.feed;
      const siteUrl = httpUrl(feed.link, feedUrl);
      const feedAuthor = feed.dc?.creators?.[0] ?? feed.itunes?.author ?? null;
      const feedLanguage = feed.language ?? feed.dc?.languages?.[0];
      return {
        format: 'rss',
        title: text(feed.title),
        siteUrl,
        ttlSeconds: ttlSeconds(feed.ttl, feed.sy),
        entries: (feed.items ?? []).map((item) => {
          const permalink = item.guid?.isPermaLink !== false ? item.guid?.value : undefined;
          const duration = item.itunes?.duration ?? null;
          const enclosures = uniqueByUrl([
            ...(item.enclosures ?? []).flatMap((e) =>
              enclosure(httpUrl(e.url, siteUrl ?? feedUrl), e.type, e.length),
            ),
            ...mediaEnclosures(item.media, siteUrl ?? feedUrl),
          ]);
          const first = enclosures[0];
          if (first && duration !== null && first.durationSeconds === null)
            first.durationSeconds = duration;
          return {
            guid: item.guid?.value?.trim() || null,
            link: httpUrl(item.link ?? permalink, siteUrl ?? feedUrl),
            commentsUrl: commentsUrl(item.comments, siteUrl ?? feedUrl),
            title: text(item.title),
            author:
              item.dc?.creators?.[0] ??
              item.authors?.[0]?.name ??
              item.itunes?.author ??
              feedAuthor,
            content: item.content?.encoded ?? item.description ?? null,
            publishedAt: parseFeedDate(item.pubDate ?? item.dc?.dates?.[0]),
            updatedAt: null,
            enclosures,
            categories: (item.categories ?? []).map((c) => c.name?.trim() ?? '').filter(Boolean),
            lang: languageTag(item.dc?.languages?.[0], feedLanguage),
          };
        }),
      };
    }
    case 'atom': {
      const feed = parsed.feed;
      const base = httpUrl(feed.xml?.base, feedUrl) ?? feedUrl;
      const alternate = (links?: { href?: string; rel?: string }[]) =>
        links?.find((l) => !l.rel || l.rel === 'alternate')?.href;
      const feedAuthor = feed.authors?.[0]?.name ?? null;
      return {
        format: 'atom',
        title: text(feed.title),
        siteUrl: httpUrl(alternate(feed.links), base),
        ttlSeconds: ttlSeconds(undefined, feed.sy),
        entries: (feed.entries ?? []).map((entry) => {
          const media = entry.media;
          return {
            guid: entry.id?.trim() || null,
            link: httpUrl(alternate(entry.links), base),
            commentsUrl: commentsUrl(repliesPage(entry.links), base),
            title: text(entry.title),
            author: entry.authors?.[0]?.name ?? entry.dc?.creators?.[0] ?? feedAuthor,
            content:
              text(entry.content) ??
              text(entry.summary) ??
              text(media?.groups?.[0]?.description ?? media?.description),
            publishedAt: parseFeedDate(entry.published ?? entry.updated ?? entry.dc?.dates?.[0]),
            updatedAt: parseFeedDate(entry.updated),
            enclosures: uniqueByUrl([
              ...(entry.links ?? [])
                .filter((l) => l.rel === 'enclosure')
                .flatMap((l) => enclosure(httpUrl(l.href, base), l.type, l.length)),
              ...mediaEnclosures(media, base),
            ]),
            categories: (entry.categories ?? [])
              .map((c) => (c.label ?? c.term ?? '').trim())
              .filter(Boolean),
            lang: languageTag(
              entry.content?.xml?.lang,
              entry.xml?.lang,
              entry.dc?.languages?.[0],
              feed.xml?.lang,
              feed.dc?.languages?.[0],
            ),
          };
        }),
      };
    }
    case 'rdf': {
      const feed = parsed.feed;
      const siteUrl = httpUrl(feed.link, feedUrl);
      return {
        format: 'rdf',
        title: text(feed.title),
        siteUrl,
        ttlSeconds: ttlSeconds(undefined, feed.sy),
        entries: (feed.items ?? []).map((item) => ({
          guid: item.rdf?.about?.trim() || item.link?.trim() || null,
          link: httpUrl(item.link, siteUrl ?? feedUrl),
          commentsUrl: null,
          title: text(item.title),
          author: item.dc?.creators?.[0] ?? null,
          content: item.content?.encoded ?? item.description ?? null,
          publishedAt: parseFeedDate(item.dc?.dates?.[0]),
          updatedAt: null,
          enclosures: mediaEnclosures(item.media, siteUrl ?? feedUrl),
          categories: item.dc?.subjects ?? [],
          lang: languageTag(item.dc?.languages?.[0], feed.dc?.languages?.[0]),
        })),
      };
    }
    case 'json': {
      const feed = parsed.feed;
      const siteUrl = httpUrl(feed.home_page_url, feedUrl);
      return {
        format: 'json',
        title: text(feed.title),
        siteUrl,
        ttlSeconds: null,
        entries: (feed.items ?? []).map((item) => ({
          guid: item.id?.trim() || null,
          link: httpUrl(item.url ?? item.external_url, siteUrl ?? feedUrl),
          commentsUrl: null,
          title: text(item.title),
          author: item.authors?.[0]?.name ?? feed.authors?.[0]?.name ?? null,
          content: item.content_html ?? item.content_text ?? item.summary ?? null,
          publishedAt: parseFeedDate(item.date_published ?? item.date_modified),
          updatedAt: parseFeedDate(item.date_modified),
          enclosures: (item.attachments ?? []).flatMap((a) =>
            enclosure(httpUrl(a.url, siteUrl ?? feedUrl), a.mime_type, a.size_in_bytes),
          ),
          categories: item.tags ?? [],
          lang: languageTag(item.language, feed.language),
        })),
      };
    }
  }
}
