import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PAGES_SOURCE_URL } from '../core/feeds/pages.ts';
import { createDb, type Db } from '../db/client.ts';
import { entries, feedSources, userEntries } from '../db/schema.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { FakeFetcher } from '../test/fake-fetcher.ts';
import { RecordingRealtime } from '../test/fakes.ts';
import { createTestServices } from '../test/services.ts';
import { type ApiServices, buildApp } from './app.ts';

let database: TestDatabase;
let db: Db;
let app: ReturnType<typeof buildApp>;
let services: ApiServices;
let alice: { id: number; headers: Record<string, string> };
let bob: { id: number; headers: Record<string, string> };
const realtime = new RecordingRealtime();

const article = (title: string, text: string) =>
  `<html lang="en"><head><title>${title}</title></head><body><nav>Home · About</nav><article><h1>${title}</h1>${`<p>${text} with <a href="/more">a relative link</a> and enough words to count as an article body for extraction.</p>`.repeat(8)}</article></body></html>`;

const fetcher = new FakeFetcher()
  .set('https://news.example/story', {
    body: article('Big story', 'Story text'),
    contentType: 'text/html',
  })
  .set('https://news.example/other', {
    body: article('Other story', 'Other text'),
    contentType: 'text/html',
  });

async function signIn(login: string) {
  const user = await services.users.create(login, `${login} password`);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login, password: `${login} password` },
  });
  return {
    id: user.id,
    headers: {
      cookie: `rss_session=${res.cookies.find((c) => c.name === 'rss_session')?.value ?? ''}`,
      'x-csrf-token': res.json<{ csrfToken: string }>().csrfToken,
    },
  };
}

interface Saved {
  id: number;
  title: string;
  link: string;
  unread: boolean;
  saved: boolean;
  published: boolean;
  note: string | null;
  subscriptionId: number | null;
  feedTitle: string;
}

const save = (who: { headers: Record<string, string> }, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: '/api/v1/pages', headers: who.headers, payload });

const patch = (who: { headers: Record<string, string> }, id: number, payload: object) =>
  app.inject({
    method: 'PATCH',
    url: `/api/v1/entries/${String(id)}`,
    headers: who.headers,
    payload,
  });

async function listed(who: { headers: Record<string, string> }, query: string) {
  const res = await app.inject({ url: `/api/v1/entries?${query}`, headers: who.headers });
  expect(res.statusCode).toBe(200);
  return res.json<{ entries: { id: number }[] }>().entries.map((e) => e.id);
}

async function savedCount(who: { headers: Record<string, string> }) {
  const res = await app.inject({ url: '/api/v1/counters', headers: who.headers });
  return res.json<{ special: { saved: number } }>().special.saved;
}

/** The stored page behind one of the user's entries. */
async function stored(userEntryId: number) {
  const [row] = await db
    .select({ entry: entries, ue: userEntries, source: feedSources.url })
    .from(userEntries)
    .innerJoin(entries, eq(entries.id, userEntries.entryId))
    .innerJoin(feedSources, eq(feedSources.id, entries.feedSourceId))
    .where(eq(userEntries.id, userEntryId));
  if (!row) throw new Error(`No user entry ${String(userEntryId)}`);
  return row;
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb(database.pool);
  services = createTestServices(db, fetcher, { realtime });
  app = buildApp({
    logger: pino({ level: 'silent' }),
    healthChecks: {},
    services,
    publicUrl: 'https://reader.example',
  });
  alice = await signIn('alice');
  bob = await signIn('bob');
});

beforeEach(() => {
  fetcher.requested.length = 0;
  realtime.published.length = 0;
});

afterAll(async () => {
  await app.close();
  await database.drop();
});

describe('saved pages', () => {
  it('saves a page unread, read from the page, privately, under Saved and Kept', async () => {
    const before = await savedCount(alice);
    const response = await save(alice, {
      url: 'https://News.example/story#top',
      note: '  For the weekend ',
    });
    expect(response.statusCode).toBe(200);
    const entry = response.json<Saved>();
    expect(entry).toMatchObject({
      title: 'Big story',
      link: 'https://news.example/story',
      feedTitle: 'news.example',
      subscriptionId: null,
      unread: true,
      saved: true,
      published: false,
      note: 'For the weekend',
    });
    expect(entry).not.toHaveProperty('content');
    expect(fetcher.requested).toEqual(['https://news.example/story']);
    expect(realtime.published).toEqual([{ userId: alice.id, event: { type: 'counters' } }]);

    const page = await stored(entry.id);
    expect(page.source).toBe(PAGES_SOURCE_URL);
    expect(page.entry.content).toContain('Story text with <a href="https://news.example/more"');
    expect(page.ue.readAt).toBeNull();

    expect(await listed(alice, 'special=saved')).toContain(entry.id);
    expect(await listed(alice, 'special=kept')).toContain(entry.id);
    expect(await listed(alice, 'special=all&view=unread')).toContain(entry.id);
    expect(await listed(alice, 'special=published')).not.toContain(entry.id);
    expect(await listed(bob, 'special=saved')).not.toContain(entry.id);
    expect(await savedCount(alice)).toBe(before + 1);

    const { key } = (
      await app.inject({ url: '/api/v1/published-feed', headers: alice.headers })
    ).json<{ key: string }>();
    expect((await app.inject({ url: `/public/feeds/${key}` })).body).not.toContain(
      'news.example/story',
    );
  });

  it('saves again unread at the top, keeping what is stored and the note unless given', async () => {
    const first = (
      await save(alice, { url: 'https://news.example/other', note: 'Keep this note' })
    ).json<Saved>();
    const page = await stored(first.id);
    await patch(alice, first.id, { unread: false });
    fetcher.requested.length = 0;

    const again = (
      await save(alice, { url: 'https://news.example/other', publish: true })
    ).json<Saved>();
    expect(again).toMatchObject({
      id: first.id,
      title: 'Other story',
      unread: true,
      saved: true,
      published: true,
      note: 'Keep this note',
    });
    expect(fetcher.requested).toEqual([]);
    const resaved = await stored(first.id);
    expect(resaved.entry.id).toBe(page.entry.id);
    expect(resaved.ue.sortAt.getTime()).toBeGreaterThan(page.ue.sortAt.getTime());
    expect(await listed(alice, 'special=published')).toContain(first.id);
  });

  it('keeps text published with a page when the page is saved', async () => {
    const published = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/published-feed/pages',
        headers: alice.headers,
        payload: { url: 'https://news.example/story?shared', title: 'Mine', text: 'My words' },
      })
    ).json<Saved>();
    expect(published).toMatchObject({ unread: false, saved: false, published: true });
    const saved = (await save(alice, { url: 'https://news.example/story?shared' })).json<Saved>();
    expect(saved).toMatchObject({ id: published.id, title: 'Mine', saved: true, unread: true });
    expect(fetcher.requested).toEqual([]);
    expect((await stored(saved.id)).entry.content).toBe('<p>My words</p>');
  });

  it('saves pages it cannot read, titled with their address', async () => {
    const entry = (await save(alice, { url: 'https://down.example/gone' })).json<Saved>();
    expect(entry).toMatchObject({ title: 'https://down.example/gone', saved: true });
    expect((await stored(entry.id)).entry.content).toBeNull();
  });

  it('removes a page from Saved and Kept, and finds saved pages by search', async () => {
    const entry = (await save(alice, { url: 'https://down.example/remove-me' })).json<Saved>();
    expect(await listed(alice, `q=${encodeURIComponent('saved:true')}`)).toContain(entry.id);
    expect(await listed(alice, `q=${encodeURIComponent('saved:false')}`)).not.toContain(entry.id);
    const before = await savedCount(alice);
    const res = await patch(alice, entry.id, { saved: false, unread: false });
    expect(res.statusCode).toBe(200);
    expect(await listed(alice, 'special=saved')).not.toContain(entry.id);
    expect(await listed(alice, 'special=kept')).not.toContain(entry.id);
    expect(await savedCount(alice)).toBe(before - 1);
    expect((await patch(alice, entry.id, { saved: true })).statusCode).toBe(200);
    expect(await listed(alice, 'special=saved')).toContain(entry.id);
  });

  it('saves only pages', async () => {
    const [source] = await db
      .insert(feedSources)
      .values({ url: 'https://feed.example/rss' })
      .returning({ id: feedSources.id });
    const [feedEntry] = await db
      .insert(entries)
      .values({
        feedSourceId: source?.id ?? 0,
        guid: 'feed-entry',
        link: 'https://feed.example/1',
        contentHash: 'x',
      })
      .returning({ id: entries.id });
    const [mine] = await db
      .insert(userEntries)
      .values({ userId: alice.id, entryId: feedEntry?.id ?? 0, sortAt: new Date() })
      .returning({ id: userEntries.id });
    const id = mine?.id ?? 0;
    expect((await patch(alice, id, { saved: true })).statusCode).toBe(400);
    const bulk = await app.inject({
      method: 'PATCH',
      url: '/api/v1/entries',
      headers: alice.headers,
      payload: { ids: [id], saved: true },
    });
    expect(bulk.statusCode).toBe(400);
    expect((await stored(id)).ue.saved).toBe(false);
    expect((await patch(alice, id, { saved: false })).statusCode).toBe(200);
  });

  it('refuses addresses that are not web pages, long notes, and requests without CSRF', async () => {
    for (const url of ['javascript:alert(1)', 'ftp://files.example/x', ''])
      expect((await save(alice, { url })).statusCode).toBe(400);
    expect(
      (await save(alice, { url: 'https://a.example/', note: 'x'.repeat(10_001) })).statusCode,
    ).toBe(400);
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/v1/pages',
      headers: { cookie: alice.headers.cookie ?? '' },
      payload: { url: 'https://a.example/' },
    });
    expect(noCsrf.statusCode).toBe(403);
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/pages',
      payload: { url: 'https://a.example/' },
    });
    expect(anonymous.statusCode).toBe(401);
  });
});
