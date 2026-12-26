import { describe, expect, it } from 'vitest';
import { commentsLink } from './comments.ts';

const link = 'https://news.example/a';

describe('commentsLink', () => {
  it('gives the http(s) address of the comments', () => {
    expect(commentsLink({ link, commentsUrl: 'https://talk.example/1' })).toBe(
      'https://talk.example/1',
    );
    expect(commentsLink({ link: null, commentsUrl: 'https://talk.example/1' })).toBe(
      'https://talk.example/1',
    );
    expect(commentsLink({ link, commentsUrl: 'javascript:alert(1)' })).toBeNull();
    expect(commentsLink({ link, commentsUrl: '/relative' })).toBeNull();
  });

  it('is null without comments, from servers before API 1.22 too', () => {
    expect(commentsLink({ link, commentsUrl: null })).toBeNull();
    expect(commentsLink({ link })).toBeNull();
    expect(commentsLink({ link: null })).toBeNull();
  });

  it('is null when the article is its own discussion', () => {
    expect(commentsLink({ link, commentsUrl: link })).toBeNull();
    expect(
      commentsLink({ link: 'https://talk.example', commentsUrl: 'https://talk.example/' }),
    ).toBeNull();
  });
});
