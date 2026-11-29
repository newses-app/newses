import { describe, expect, it } from 'vitest';
import { webBridge } from './bridge.ts';
import { createShares, firstUrl, sharedLink } from './share.ts';

describe('firstUrl', () => {
  it('finds the first web address in shared text', () => {
    expect(firstUrl('https://newses.invalid/feed.xml')).toBe('https://newses.invalid/feed.xml');
    expect(firstUrl('A good read https://newses.invalid/post?id=1. Via someone')).toBe(
      'https://newses.invalid/post?id=1',
    );
    expect(firstUrl('(see http://newses.invalid/a)')).toBe('http://newses.invalid/a');
  });

  it('ignores text without one', () => {
    expect(firstUrl('no links here')).toBeNull();
    expect(firstUrl('ftp://newses.invalid/file')).toBeNull();
  });
});

describe('sharedLink', () => {
  it('titles the page by the subject, else by the rest of the text', () => {
    expect(sharedLink('https://newses.invalid/post', 'A good read')).toEqual({
      url: 'https://newses.invalid/post',
      title: 'A good read',
    });
    expect(sharedLink('A good read — https://newses.invalid/post', null)).toEqual({
      url: 'https://newses.invalid/post',
      title: 'A good read',
    });
    expect(sharedLink('https://newses.invalid/post', 'https://newses.invalid/post')).toEqual({
      url: 'https://newses.invalid/post',
      title: null,
    });
    expect(sharedLink('no address', 'https://newses.invalid/x')?.url).toBe(
      'https://newses.invalid/x',
    );
    expect(sharedLink('no address', 'none either')).toBeNull();
  });
});

describe('createShares', () => {
  it('keeps the shared page until it is taken', () => {
    let share: (text: string, subject: string | null) => void = () => undefined;
    const shares = createShares({
      ...webBridge,
      onShare: (handler) => {
        share = handler;
      },
    });
    share('Title https://newses.invalid/', null);
    expect(shares.pending.value).toEqual({ url: 'https://newses.invalid/', title: 'Title' });
    expect(shares.take()).toEqual({ url: 'https://newses.invalid/', title: 'Title' });
    expect(shares.take()).toBeNull();
    share('nothing to subscribe to', null);
    expect(shares.pending.value).toBeNull();
    shares.offer({ url: 'https://newses.invalid/b', title: null });
    expect(shares.take()?.url).toBe('https://newses.invalid/b');
  });

  it('offers a page carried across a reload onto another profile, once', () => {
    const link = { url: 'https://newses.invalid/post', title: 'A good read' };
    createShares(webBridge).carry(link);
    expect(createShares(webBridge).pending.value).toEqual(link);
    expect(createShares(webBridge).pending.value).toBeNull();
    sessionStorage.setItem('newses.share', JSON.stringify({ url: 'javascript:alert(1)' }));
    expect(createShares(webBridge).pending.value).toBeNull();
  });
});
