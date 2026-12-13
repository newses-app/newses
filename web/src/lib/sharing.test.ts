import type { GeneratedFeed } from '@newses/shared';
import { describe, expect, it } from 'vitest';
import {
  findGeneratedFeed,
  generatedFeedStream,
  generatedFeedUrl,
  publishedFeedUrl,
  shareUrl,
} from './sharing.ts';

describe('sharing URLs', () => {
  it("are on the server's origin", () => {
    expect(shareUrl('abc')).toBe(`${location.origin}/public/share/abc`);
    expect(publishedFeedUrl('a b/c')).toBe(`${location.origin}/public/feeds/a%20b%2Fc`);
  });

  it('add a search to generated feeds', () => {
    expect(generatedFeedUrl('k')).toBe(`${location.origin}/public/feeds/k`);
    expect(generatedFeedUrl('k', 'title:soup & bread')).toBe(
      `${location.origin}/public/feeds/k?q=title%3Asoup+%26+bread`,
    );
  });
});

describe('generated feed streams', () => {
  it('follow feeds, categories, labels, and the special feeds with entries of their own', () => {
    expect(generatedFeedStream({ subscriptionId: 3 })).toEqual({ subscriptionId: 3 });
    expect(generatedFeedStream({ categoryId: 0 })).toEqual({ categoryId: 0 });
    expect(generatedFeedStream({ labelId: 4 })).toEqual({ labelId: 4 });
    expect(generatedFeedStream({})).toEqual({ special: 'all' });
    for (const special of ['all', 'fresh', 'starred', 'recentlyRead'] as const)
      expect(generatedFeedStream({ special })).toEqual({ special });
    for (const special of ['published', 'kept'] as const)
      expect(generatedFeedStream({ special })).toBeNull();
    expect(generatedFeedStream({ tag: 'news' })).toBeNull();
  });

  it("are found among the user's feeds", () => {
    const feed = (id: number, stream: GeneratedFeed['stream']): GeneratedFeed => ({
      id,
      key: `k${String(id)}`,
      stream,
      title: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    const feeds = [
      feed(1, { categoryId: 0 }),
      feed(2, { categoryId: 5 }),
      feed(3, { special: 'all' }),
    ];
    expect(findGeneratedFeed(feeds, { categoryId: 5 })?.id).toBe(2);
    expect(findGeneratedFeed(feeds, { categoryId: 0 })?.id).toBe(1);
    expect(findGeneratedFeed(feeds, { special: 'fresh' })).toBeUndefined();
    expect(findGeneratedFeed(undefined, { special: 'all' })).toBeUndefined();
  });
});
