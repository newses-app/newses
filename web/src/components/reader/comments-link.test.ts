import type { ArchivedEntry, Entry } from '@newses/shared';
import { QueryClient } from '@tanstack/vue-query';
import { enableAutoUnmount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { LABELS_KEY } from '../../composables/useLabels.ts';
import { SUBSCRIPTIONS_KEY } from '../../composables/useFeeds.ts';
import { SESSION_KEY } from '../../composables/useSession.ts';
import { mountInApp, testRouter } from '../../test/mount.ts';
import ArchivedArticle from './ArchivedArticle.vue';
import EntryArticle from './EntryArticle.vue';

enableAutoUnmount(afterEach);

const LINK = 'https://news.example/a';

const shared = {
  subscriptionId: 1,
  feedTitle: 'News',
  title: 'A',
  link: LINK,
  author: null,
  publishedAt: '2026-11-01T12:00:00.000Z',
  sortAt: '2026-11-01T12:00:00.000Z',
  excerpt: null,
  content: '<p>Text</p>',
  enclosures: [],
};

const entry: Entry = {
  ...shared,
  id: 1,
  unread: true,
  starred: false,
  published: false,
  score: 0,
  note: null,
  labels: [],
  tags: [],
  shareId: null,
  readAt: null,
  contentVersion: 'v',
};

const archived: ArchivedEntry = { ...shared, key: 'k', archived: true };

/** The href of the article's Comments button, or undefined without one. */
async function commentsHref(kind: 'entry' | 'archived', commentsUrl?: string | null) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  queryClient.setQueryData(SESSION_KEY, { user: { id: 1 }, csrfToken: null, iconsPath: '/i' });
  queryClient.setQueryData(SUBSCRIPTIONS_KEY, []);
  queryClient.setQueryData(LABELS_KEY, []);
  queryClient.setQueryData(['prefs'], {});
  const options = { queryClient, router: await testRouter() };
  const given = commentsUrl === undefined ? {} : { commentsUrl };
  const { wrapper } =
    kind === 'entry'
      ? mountInApp(EntryArticle, { props: { entry: { ...entry, ...given } }, ...options })
      : mountInApp(ArchivedArticle, {
          props: { entry: { ...archived, ...given }, restoring: false },
          ...options,
        });
  const links = wrapper.findAll('a');
  expect(links.some((a) => a.text() === 'Open original')).toBe(true);
  const link = links.find((a) => a.text() === 'Comments');
  if (link)
    expect(link.attributes()).toMatchObject({ target: '_blank', rel: 'noopener noreferrer' });
  return link?.attributes('href');
}

describe.each(['entry', 'archived'] as const)('the Comments button of an %s article', (kind) => {
  it('opens the comments', async () => {
    expect(await commentsHref(kind, 'https://talk.example/1')).toBe('https://talk.example/1');
  });

  it('is left out without comments, or when the article is its own discussion', async () => {
    expect(await commentsHref(kind)).toBeUndefined();
    expect(await commentsHref(kind, null)).toBeUndefined();
    expect(await commentsHref(kind, LINK)).toBeUndefined();
    expect(await commentsHref(kind, 'javascript:alert(1)')).toBeUndefined();
  });
});
