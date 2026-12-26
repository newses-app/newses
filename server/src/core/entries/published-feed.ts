import type { Entry } from '@newses/shared';
import { generateRssFeed } from 'feedsmith';
import type { PublicSource } from './entries.ts';

export const PUBLISHED_FEED_LENGTH = 50;

/**
 * RSS 2.0 of entries for a public feed (the published feed, or a generated feed), titled in the
 * owner's language; its `<language>` stays unset, as that is no language of the articles.
 * `content` is the sanitised HTML, already pointed at the image proxy when the owner uses it;
 * `self` is the feed's own public URL. `sources` says where each entry is from: its `<source>` has
 * the site's address, not the feed's as RSS defines it, since that can be private.
 */
export function publicFeedXml(
  entries: Entry[],
  sources: ReadonlyMap<number, PublicSource>,
  text: { title: string; description: string },
  urls: { site: string; self: string },
): string {
  return generateRssFeed({
    title: text.title,
    link: urls.site,
    description: text.description,
    lastBuildDate: new Date(),
    atom: { links: [{ href: urls.self, rel: 'self', type: 'application/rss+xml' }] },
    items: entries.map((entry) => {
      const source = sources.get(entry.id);
      return {
        ...(entry.title && { title: entry.title }),
        ...(entry.link && { link: entry.link }),
        ...(entry.commentsUrl && { comments: entry.commentsUrl }),
        ...((entry.content ?? entry.excerpt) && {
          description: entry.content ?? entry.excerpt ?? '',
        }),
        ...(entry.author && { authors: [{ name: entry.author }] }),
        pubDate: new Date(entry.publishedAt ?? entry.sortAt),
        guid: entry.link
          ? { value: entry.link, isPermaLink: true }
          : { value: `${urls.self}#${String(entry.id)}`, isPermaLink: false },
        enclosures: (entry.enclosures ?? []).map((e) => ({
          url: e.url,
          length: e.length ?? 0,
          type: e.mimeType ?? 'application/octet-stream',
        })),
        ...(source?.name && source.url && { source: { title: source.name, url: source.url } }),
      };
    }),
  });
}
