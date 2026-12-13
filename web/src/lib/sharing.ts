import type { GeneratedFeed, GeneratedFeedStream, Stream } from '@newses/shared';
import { serverOrigin } from '../platform/index.ts';

/** Public pages are on the server's origin (Docker and CloudFront both route `/public`). */
export const shareUrl = (shareId: string) => `${serverOrigin()}/public/share/${shareId}`;
export const publishedFeedUrl = (key: string) =>
  `${serverOrigin()}/public/feeds/${encodeURIComponent(key)}`;

/** A generated feed's address; with `q`, only the entries the search finds. */
export function generatedFeedUrl(key: string, q?: string | null): string {
  const url = publishedFeedUrl(key);
  return q ? `${url}?${new URLSearchParams({ q }).toString()}` : url;
}

export const GENERATED_FEEDS_KEY = ['generated-feeds'] as const;

const GENERATED_SPECIALS = new Set<Stream['special']>(['all', 'fresh', 'starred', 'recentlyRead']);

/** What a generated feed of `stream` follows; null for streams that cannot have one. */
export function generatedFeedStream(stream: Stream): GeneratedFeedStream | null {
  if (stream.subscriptionId !== undefined) return { subscriptionId: stream.subscriptionId };
  if (stream.categoryId !== undefined) return { categoryId: stream.categoryId };
  if (stream.labelId !== undefined) return { labelId: stream.labelId };
  if (stream.tag !== undefined) return null;
  const special = stream.special ?? 'all';
  return GENERATED_SPECIALS.has(special)
    ? { special: special as NonNullable<GeneratedFeedStream['special']> }
    : null;
}

/** The generated feed of `stream` among `feeds`. */
export const findGeneratedFeed = (
  feeds: readonly GeneratedFeed[] | undefined,
  stream: GeneratedFeedStream,
) =>
  feeds?.find(
    (feed) =>
      feed.stream.subscriptionId === stream.subscriptionId &&
      feed.stream.categoryId === stream.categoryId &&
      feed.stream.labelId === stream.labelId &&
      feed.stream.special === stream.special,
  );
