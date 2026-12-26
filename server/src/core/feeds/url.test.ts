import { describe, expect, it } from 'vitest';
import { normalizeFeedUrl, normalizePageUrl, publicSiteUrl } from './url.ts';

describe('normalizeFeedUrl', () => {
  it.each([
    ['newses.invalid/feed', 'https://newses.invalid/feed'],
    ['HTTP://Newses.INVALID:80/a?b=1#frag', 'http://newses.invalid/a?b=1'],
    ['https://newses.invalid:443', 'https://newses.invalid/'],
    ['feed://newses.invalid/rss', 'http://newses.invalid/rss'],
    ['feed:https://newses.invalid/rss', 'https://newses.invalid/rss'],
    ['  https://newses.invalid/x  ', 'https://newses.invalid/x'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeFeedUrl(input)).toBe(expected);
  });

  it.each(['ftp://newses.invalid/x', 'javascript:alert(1)', 'http://', 'not a url at all'])(
    'rejects %s',
    (input) => {
      expect(() => normalizeFeedUrl(input)).toThrow(/URL/);
    },
  );
});

describe('normalizePageUrl', () => {
  it.each([
    ['newses.invalid/post', 'https://newses.invalid/post'],
    ['HTTP://Newses.INVALID:80/a?b=1#frag', 'http://newses.invalid/a?b=1'],
    ['  https://newses.invalid/x  ', 'https://newses.invalid/x'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePageUrl(input)).toBe(expected);
  });

  it.each(['feed://newses.invalid/rss', 'newses:pages', 'javascript:alert(1)', 'http://'])(
    'rejects %s',
    (input) => {
      expect(() => normalizePageUrl(input)).toThrow(/URL/);
    },
  );
});

describe('publicSiteUrl', () => {
  const FEED = 'https://site.invalid/feeds/t0ken.xml?key=s3cret';

  it.each([
    ['https://site.invalid', 'https://site.invalid/'],
    ['https://site.invalid/r/vue/', 'https://site.invalid/r/vue/'],
    ['https://user:pass@site.invalid/blog?key=s3cret#top', 'https://site.invalid/blog'],
    // The feed's own address, however it is written.
    [FEED, 'https://site.invalid/'],
    ['http://site.invalid/feeds/t0ken.xml/', 'http://site.invalid/'],
  ])('%s → %s', (site, expected) => {
    expect(publicSiteUrl(site, FEED)).toBe(expected);
  });

  it('is null without an http(s) site address', () => {
    expect(publicSiteUrl(null, FEED)).toBeNull();
    expect(publicSiteUrl('javascript:alert(1)', FEED)).toBeNull();
  });
});
