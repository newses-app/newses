import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../db/client.ts';
import {
  categories,
  enclosures,
  entries,
  feedSources,
  subscriptions,
  userEntries,
  userPrefs,
  users,
} from '../../db/schema.ts';
import { createTestDatabase, type TestDatabase } from '../../test/database.ts';
import { syncedEntry } from '../../test/sync.ts';
import { RecordingRealtime } from '../../test/fakes.ts';
import { pagesSourceId } from '../feeds/pages.ts';
import { EntryService } from './entries.ts';
import { createEntryServices, type EntryServices } from './index.ts';
import { excerpt } from './text.ts';

let database: TestDatabase;
let db: Db;
let realtime: RecordingRealtime;
let services: EntryServices;
let alice: number;
let bob: number;
let ids: Record<string, number>;
let subs: Record<string, number>;
let cats: Record<string, number>;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000);

async function seed() {
  const [a, b] = await db
    .insert(users)
    .values([
      { login: 'alice', passwordHash: 'x' },
      { login: 'bob', passwordHash: 'x' },
    ])
    .returning();
  alice = a?.id ?? 0;
  bob = b?.id ?? 0;
  const [tech] = await db.insert(categories).values({ userId: alice, title: 'Tech' }).returning();
  const [web] = await db
    .insert(categories)
    .values({ userId: alice, title: 'Web', parentId: tech?.id ?? null })
    .returning();
  cats = { tech: tech?.id ?? 0, web: web?.id ?? 0 };
  const sources = await db
    .insert(feedSources)
    .values([
      { url: 'https://one.example/rss', title: 'One' },
      { url: 'https://two.example/rss', title: 'Two' },
      { url: 'https://three.example/rss', title: 'Three' },
    ])
    .returning();
  const [one, two, three] = sources.map((s) => s.id);
  const subRows = await db
    .insert(subscriptions)
    .values([
      { userId: alice, feedSourceId: one ?? 0, categoryId: cats.tech ?? null },
      { userId: alice, feedSourceId: two ?? 0, categoryId: cats.web ?? null, title: 'Custom two' },
      { userId: alice, feedSourceId: three ?? 0 },
      { userId: bob, feedSourceId: one ?? 0 },
    ])
    .returning();
  subs = { one: subRows[0]?.id ?? 0, two: subRows[1]?.id ?? 0, three: subRows[2]?.id ?? 0 };
  const bobSub = subRows[3]?.id ?? 0;

  const spec = [
    {
      key: 'apple',
      source: one,
      sub: subs.one,
      title: 'Apple pie recipe',
      hours: 1,
      content: '<p>Bake the <b>apple</b> pie &amp; serve.</p>',
    },
    {
      key: 'banana',
      source: one,
      sub: subs.one,
      title: 'Banana bread',
      hours: 30,
      content: '<p>Bread with banana</p>',
    },
    {
      key: 'cherry',
      source: two,
      sub: subs.two,
      title: 'Cherry tart',
      hours: 2,
      content: '<p>apple and cherry</p>',
    },
    {
      key: 'date',
      source: three,
      sub: subs.three,
      title: 'Date squares',
      hours: 48,
      content: null,
    },
  ];
  ids = {};
  for (const s of spec) {
    const [entry] = await db
      .insert(entries)
      .values({
        feedSourceId: s.source ?? 0,
        guid: s.key,
        title: s.title,
        link: `https://example/${s.key}`,
        content: s.content,
        contentHash: s.key,
        publishedAt: hoursAgo(s.hours),
      })
      .returning();
    const [ue] = await db
      .insert(userEntries)
      .values({
        userId: alice,
        entryId: entry?.id ?? 0,
        subscriptionId: s.sub ?? null,
        sortAt: hoursAgo(s.hours),
      })
      .returning();
    ids[s.key] = ue?.id ?? 0;
    if (s.key === 'apple') {
      await db.insert(enclosures).values({ entryId: entry?.id ?? 0, url: 'https://example/a.mp3' });
      await db.insert(userEntries).values({
        userId: bob,
        entryId: entry?.id ?? 0,
        subscriptionId: bobSub,
        sortAt: hoursAgo(1),
      });
    }
  }
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb(database.pool);
});

beforeEach(async () => {
  await db.delete(users);
  await db.delete(feedSources);
  realtime = new RecordingRealtime();
  services = createEntryServices(db, realtime);
  await seed();
});

afterAll(async () => {
  await database.drop();
});

const titles = (list: { title: string | null }[]) => list.map((e) => e.title);

describe('excerpt', () => {
  it('strips markup, decodes entities, collapses whitespace, and truncates', () => {
    expect(excerpt('<p>A&amp;B&#33;\n <i>c</i>&nbsp;d</p>')).toBe('A&B! c d');
    expect(excerpt('<p>   </p>')).toBeNull();
    expect(excerpt('x'.repeat(300))).toHaveLength(250);
  });
});

describe('EntryService.list', () => {
  const list = (options: Partial<Parameters<EntryServices['entries']['list']>[1]> = {}) =>
    services.entries.list(alice, {
      stream: {},
      view: 'all',
      limit: 50,
      content: false,
      ...options,
    });

  it('lists the user’s entries newest first with feed titles and excerpts', async () => {
    const { entries: page, cursor, view } = await list();
    expect(titles(page)).toEqual([
      'Apple pie recipe',
      'Cherry tart',
      'Banana bread',
      'Date squares',
    ]);
    expect(page[0]).toMatchObject({
      feedTitle: 'One',
      excerpt: 'Bake the apple pie & serve.',
      unread: true,
    });
    expect(page[1]?.feedTitle).toBe('Custom two');
    expect(page[0]?.content).toBeUndefined();
    expect({ cursor, view }).toEqual({ cursor: null, view: 'all' });
  });

  it('shows the site of a page from outside any feed as its feed title', async () => {
    const pages = await pagesSourceId(db);
    for (const [guid, link] of [
      ['page:a', 'https://me@blog.example:8080/post?x=1'],
      ['page:b', null],
    ] as const) {
      const [entry] = await db
        .insert(entries)
        .values({ feedSourceId: pages, guid, title: guid, link, contentHash: guid })
        .returning();
      await db
        .insert(userEntries)
        .values({ userId: alice, entryId: entry?.id ?? 0, sortAt: new Date(), published: true });
    }
    const { entries: page } = await list({ stream: { special: 'published' } });
    expect(page.map((e) => [e.title, e.feedTitle, e.subscriptionId])).toEqual([
      ['page:b', 'Web pages', null],
      ['page:a', 'blog.example', null],
    ]);
  });

  it('paginates with a keyset cursor in every order', async () => {
    for (const order of ['newest', 'oldest', 'title'] as const) {
      const all = titles((await list({ order })).entries);
      const first = await list({ order, limit: 3 });
      const second = await list({ order, limit: 3, cursor: first.cursor ?? '' });
      expect([...titles(first.entries), ...titles(second.entries)]).toEqual(all);
      expect(second.cursor).toBeNull();
    }
    expect(titles((await list({ order: 'title' })).entries)[0]).toBe('Apple pie recipe');
  });

  it('sorts by score, then newest, across pages, refusing a cursor of another order', async () => {
    for (const [key, score] of [
      ['banana', 5],
      ['cherry', 5],
    ] as const)
      await db
        .update(userEntries)
        .set({ score })
        .where(eq(userEntries.id, ids[key] ?? 0));
    const order = 'score';
    const pages: (string | null)[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ order, limit: 1, cursor });
      pages.push(...titles(page.entries));
      cursor = page.cursor ?? undefined;
    } while (cursor);
    expect(pages).toEqual(['Cherry tart', 'Banana bread', 'Apple pie recipe', 'Date squares']);
    const byTitle = await list({ order: 'title', limit: 1 });
    await expect(list({ order, cursor: byTitle.cursor ?? '' })).rejects.toMatchObject({
      code: 'invalid_input',
    });
  });

  it('sorts titles by ICU root collation, accents beside their letters, across pages', async () => {
    const three = await db
      .select({ id: feedSources.id })
      .from(feedSources)
      .where(eq(feedSources.url, 'https://three.example/rss'));
    for (const title of ['Zoo', 'Éclair', 'eclair', 'Ångström', 'apple']) {
      const [entry] = await db
        .insert(entries)
        .values({ feedSourceId: three[0]?.id ?? 0, guid: title, title, contentHash: title })
        .returning();
      await db.insert(userEntries).values({
        userId: alice,
        entryId: entry?.id ?? 0,
        subscriptionId: subs.three,
        sortAt: new Date(),
      });
    }
    const pages: (string | null)[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({
        stream: { subscriptionId: subs.three },
        order: 'title',
        limit: 2,
        cursor,
      });
      pages.push(...titles(page.entries));
      cursor = page.cursor ?? undefined;
    } while (cursor);
    expect(pages).toEqual(['Ångström', 'apple', 'Date squares', 'eclair', 'Éclair', 'Zoo']);
  });

  it('selects subscriptions, categories with subcategories, uncategorised, and special feeds', async () => {
    expect(titles((await list({ stream: { subscriptionId: subs.one } })).entries)).toEqual([
      'Apple pie recipe',
      'Banana bread',
    ]);
    expect((await list({ stream: { categoryId: cats.tech } })).entries).toHaveLength(3);
    expect(titles((await list({ stream: { categoryId: cats.web } })).entries)).toEqual([
      'Cherry tart',
    ]);
    expect(titles((await list({ stream: { categoryId: 0 } })).entries)).toEqual(['Date squares']);
    expect(titles((await list({ stream: { special: 'fresh' } })).entries)).toEqual([
      'Apple pie recipe',
      'Cherry tart',
    ]);
    await db.insert(userPrefs).values({ userId: alice, key: 'freshMaxAgeHours', value: 36 });
    expect((await list({ stream: { special: 'fresh' } })).entries).toHaveLength(3);
  });

  it('lists in Kept the kept entries outside any subscription, whatever their score', async () => {
    // Banana left its feed kept, at a score All would hide; Date left it unkept, as purge
    // finds it; Apple is starred in its feed.
    await db
      .update(userEntries)
      .set({ subscriptionId: null, note: 'Keep', score: -1_000_000 })
      .where(eq(userEntries.id, ids.banana ?? 0));
    await db
      .update(userEntries)
      .set({ subscriptionId: null })
      .where(eq(userEntries.id, ids.date ?? 0));
    await db
      .update(userEntries)
      .set({ starred: true })
      .where(eq(userEntries.id, ids.apple ?? 0));
    expect(titles((await list({ stream: { special: 'kept' } })).entries)).toEqual(['Banana bread']);
    await db
      .update(userEntries)
      .set({ starred: true })
      .where(eq(userEntries.id, ids.date ?? 0));
    expect(titles((await list({ stream: { special: 'kept' } })).entries)).toEqual([
      'Banana bread',
      'Date squares',
    ]);
    expect(
      (
        await services.entries.list(bob, {
          stream: { special: 'kept' },
          view: 'all',
          limit: 50,
          content: false,
        })
      ).entries,
    ).toEqual([]);
  });

  it('applies unread and adaptive views', async () => {
    await services.entries.setState(alice, [ids.banana ?? 0, ids.apple ?? 0], { unread: false });
    expect(
      titles((await list({ stream: { subscriptionId: subs.one }, view: 'unread' })).entries),
    ).toEqual([]);
    const adaptive = await list({ stream: { subscriptionId: subs.one }, view: 'adaptive' });
    expect(adaptive.view).toBe('all');
    expect(adaptive.entries).toHaveLength(2);
    expect((await list({ view: 'adaptive' })).view).toBe('unread');
  });

  it('includes content and enclosures on request', async () => {
    const { entries: page } = await list({ stream: { subscriptionId: subs.one }, content: true });
    expect(page[0]?.content).toContain('<b>apple</b>');
    expect(page[0]?.enclosures).toMatchObject([{ url: 'https://example/a.mp3' }]);
    expect(page[1]?.enclosures).toEqual([]);
  });

  it('ends pages with content early once they reach the size budget', async () => {
    const small = new EntryService(db, realtime, { pageContentBytes: 1 });
    const options = { stream: {}, view: 'all', limit: 50, content: true } as const;
    const first = await small.list(alice, options);
    expect(first.entries).toHaveLength(1);
    const second = await small.list(alice, { ...options, cursor: first.cursor ?? '' });
    expect(second.entries[0]?.id).not.toBe(first.entries[0]?.id);
    expect((await small.list(alice, { ...options, content: false })).entries).toHaveLength(4);
  });

  it('returns contents in the order asked, deferring those past the size budget', async () => {
    const options = { stream: {}, view: 'all', limit: 50, content: false } as const;
    const [newest, next] = (await services.entries.list(alice, options)).entries.map((e) => e.id);
    const ids = [next ?? 0, newest ?? 0, next ?? 0, 999_999];
    const all = await services.entries.contents(alice, ids);
    expect(all.entries.map((e) => e.id)).toEqual([next, newest]);
    expect(all.entries[0]?.content).toBeDefined();
    expect(all).toMatchObject({ missing: [999_999], deferred: [] });
    const small = new EntryService(db, realtime, { pageContentBytes: 1 });
    expect(await small.contents(alice, ids)).toMatchObject({
      entries: [{ id: next }],
      missing: [999_999],
      deferred: [newest],
    });
    expect((await services.entries.contents(bob, ids)).entries).toEqual([]);
  });

  it.each([
    ['selective', 20_000],
    ['common', 0],
  ])('searches title and content, ranked, within the stream (%s terms)', async (_, threshold) => {
    const search = new EntryService(db, realtime, { selectiveMatches: threshold });
    const list = (options: Partial<Parameters<EntryService['list']>[1]>) =>
      search.list(alice, { stream: {}, view: 'all', limit: 50, content: false, ...options });
    const ranked = await list({ q: 'apple' });
    expect(titles(ranked.entries)).toEqual(['Apple pie recipe', 'Cherry tart']);
    const paged = await list({ q: 'apple', limit: 1 });
    const rest = await list({ q: 'apple', limit: 1, cursor: paged.cursor ?? '' });
    expect([...titles(paged.entries), ...titles(rest.entries)]).toEqual(titles(ranked.entries));
    expect(titles((await list({ q: 'apple', stream: { categoryId: cats.web } })).entries)).toEqual([
      'Cherry tart',
    ]);
    expect(titles((await list({ q: 'apple -pie', order: 'newest' })).entries)).toEqual([
      'Cherry tart',
    ]);
    const byTitle = await list({ q: 'apple', order: 'title', limit: 1 });
    const byTitleRest = await list({ q: 'apple', order: 'title', cursor: byTitle.cursor ?? '' });
    expect([...titles(byTitle.entries), ...titles(byTitleRest.entries)]).toEqual([
      'Apple pie recipe',
      'Cherry tart',
    ]);
    await db
      .update(userEntries)
      .set({ score: 3 })
      .where(eq(userEntries.id, ids.cherry ?? 0));
    const byScore = await list({ q: 'apple', order: 'score', limit: 1 });
    const byScoreRest = await list({ q: 'apple', order: 'score', cursor: byScore.cursor ?? '' });
    expect([...titles(byScore.entries), ...titles(byScoreRest.entries)]).toEqual([
      'Cherry tart',
      'Apple pie recipe',
    ]);
    await expect(list({ order: 'relevance' })).rejects.toMatchObject({ code: 'invalid_input' });

    // The user's own notes match too; another user's notes do not.
    await services.entries.setNote(alice, ids.date ?? 0, 'Grandma’s zucchini variant');
    const [bobsApple] = await db
      .select({ id: userEntries.id })
      .from(userEntries)
      .where(eq(userEntries.userId, bob));
    await services.entries.setNote(bob, bobsApple?.id ?? 0, 'zucchini');
    expect(titles((await list({ q: 'zucchini' })).entries)).toEqual(['Date squares']);
    expect(titles((await list({ q: 'zucchini', order: 'newest' })).entries)).toEqual([
      'Date squares',
    ]);
    expect(titles((await list({ q: 'zucchini OR cherry', order: 'oldest' })).entries)).toEqual([
      'Date squares',
      'Cherry tart',
    ]);
  });

  it.each([
    ['selective', 20_000],
    ['common', 0],
  ])('filters by search operators, alone or with words (%s terms)', async (_, threshold) => {
    const search = new EntryService(db, realtime, { selectiveMatches: threshold });
    const find = async (q: string, options: Partial<Parameters<EntryService['list']>[1]> = {}) =>
      titles(
        (
          await search.list(alice, {
            stream: {},
            view: 'all',
            limit: 50,
            content: false,
            q,
            ...options,
          })
        ).entries,
      );
    await db.update(entries).set({ author: 'Jane Doe' }).where(eq(entries.guid, 'banana'));
    await services.entries.setState(alice, [ids.apple ?? 0], { unread: false, starred: true });
    await services.entries.setState(alice, [ids.cherry ?? 0], { published: true });
    await services.entries.setNote(alice, ids.date ?? 0, 'Try with walnuts');
    await services.tags.setEntryTags(alice, ids.banana ?? 0, ['Baking']);
    const later = await services.labels.create(alice, {
      caption: 'Read Later',
      fgColor: '#000000',
      bgColor: '#ffffff',
    });
    await services.labels.setEntryLabels(alice, ids.cherry ?? 0, [later.id]);

    // Operators alone list newest first.
    expect(await find('title:PIE')).toEqual(['Apple pie recipe']);
    expect(await find('-title:pie')).toEqual(['Cherry tart', 'Banana bread', 'Date squares']);
    expect(await find('author:"jane doe"')).toEqual(['Banana bread']);
    expect(await find('star:true')).toEqual(['Apple pie recipe']);
    expect(await find('unread:false')).toEqual(['Apple pie recipe']);
    expect(await find('-unread:false star:false')).toEqual([
      'Cherry tart',
      'Banana bread',
      'Date squares',
    ]);
    expect(await find('pub:true')).toEqual(['Cherry tart']);
    expect(await find('note:true')).toEqual(['Date squares']);
    expect(await find('note:walnut')).toEqual(['Date squares']);
    expect(await find('note:false').then((t) => t.length)).toBe(3);
    expect(await find('tag:baking')).toEqual(['Banana bread']);
    expect(await find('-tag:baking').then((t) => t.includes('Banana bread'))).toBe(false);
    expect(await find('label:"read later"')).toEqual(['Cherry tart']);
    expect(await find('label:Nope')).toEqual([]);
    // With words, ranked; and within the stream.
    expect(await find('apple -star:true')).toEqual(['Cherry tart']);
    expect(await find('apple unread:true', { stream: { categoryId: cats.tech } })).toEqual([
      'Cherry tart',
    ]);
    expect(await find('apple', { stream: { subscriptionId: subs.one }, view: 'unread' })).toEqual(
      [],
    );
    expect(await find('apple', { order: 'relevance' })).toEqual([
      'Apple pie recipe',
      'Cherry tart',
    ]);
    expect(await find('star:true', { order: 'relevance' })).toEqual(['Apple pie recipe']);
    // Unknown operators are words.
    expect(await find('unread:maybe')).toEqual([]);
  });

  it('finds words whatever their accents, and their forms in the languages of the feeds', async () => {
    const find = async (q: string, userId = alice) =>
      titles(
        (
          await services.entries.list(userId, {
            stream: {},
            view: 'all',
            limit: 50,
            content: false,
            q,
            order: 'newest',
          })
        ).entries,
      );
    // No feed gives a language yet: words match as written, folded, unless the app has one.
    expect(await find('APPLE', bob)).toEqual(['Apple pie recipe']);
    expect(await find('pies', bob)).toEqual([]);
    await db.insert(userPrefs).values({ userId: bob, key: 'language', value: 'en' });
    expect(await find('pies', bob)).toEqual(['Apple pie recipe']);
    expect(await find('pies')).toEqual([]);

    await db.update(entries).set({ lang: 'en-GB' }).where(eq(entries.guid, 'apple'));
    await db
      .update(entries)
      .set({ lang: 'es', title: 'Los artículos de la canción' })
      .where(eq(entries.guid, 'date'));
    await services.entries.setNote(alice, ids.banana ?? 0, 'Café crème');
    const spanish = 'Los artículos de la canción';
    expect(await find('cancion')).toEqual([spanish]);
    expect(await find('ARTICULO')).toEqual([spanish]);
    expect(await find('"articulos de la"')).toEqual([spanish]);
    expect(await find('pies')).toEqual(['Apple pie recipe']);
    expect(await find('recipes OR canciones')).toEqual(['Apple pie recipe', spanish]);
    expect(await find('apple -pies')).toEqual(['Cherry tart']);
    expect(await find('cafe')).toEqual(['Banana bread']);
    expect(await find('title:articulos')).toEqual([spanish]);
    expect(await find('note:creme')).toEqual(['Banana bread']);
  });

  it('filters by the day an entry is sorted on, in the given time zone', async () => {
    const at = (iso: string) => new Date(iso);
    await db
      .update(userEntries)
      .set({ sortAt: at('2024-05-01T23:30:00Z') })
      .where(eq(userEntries.id, ids.apple ?? 0));
    await db
      .update(userEntries)
      .set({ sortAt: at('2024-05-02T08:00:00Z') })
      .where(eq(userEntries.id, ids.banana ?? 0));
    // Hours ago can be yesterday just after midnight.
    await db
      .update(userEntries)
      .set({ sortAt: new Date() })
      .where(eq(userEntries.id, ids.cherry ?? 0));
    const find = async (q: string, timeZone?: string) =>
      titles(
        (
          await services.entries.list(alice, {
            stream: {},
            view: 'all',
            limit: 50,
            content: false,
            q,
            timeZone,
          })
        ).entries,
      );
    expect(await find('@2024-05-01')).toEqual(['Apple pie recipe']);
    expect(await find('@2024-05-02', 'Asia/Tokyo')).toEqual(['Banana bread', 'Apple pie recipe']);
    expect(await find('@2024-05-01', 'Asia/Tokyo')).toEqual([]);
    expect(await find('@today')).toEqual(['Cherry tart']);
    expect(await find('-@today -@2024-05-01 -@2024-05-02')).toEqual(['Date squares']);
  });

  it('hides entries scored below the user’s threshold, except where the user picked them out', async () => {
    await services.entries.setState(alice, [ids.apple ?? 0], { score: -501, starred: true });
    await services.entries.setState(alice, [ids.banana ?? 0], { score: -500 });
    expect(titles((await list({ stream: { subscriptionId: subs.one } })).entries)).toEqual([
      'Banana bread',
    ]);
    expect(titles((await list()).entries)).not.toContain('Apple pie recipe');
    expect(titles((await list({ stream: { categoryId: cats.tech } })).entries)).not.toContain(
      'Apple pie recipe',
    );
    expect(titles((await list({ stream: { special: 'fresh' } })).entries)).toEqual(['Cherry tart']);
    expect(titles((await list({ q: 'apple' })).entries)).toEqual(['Cherry tart']);
    expect(titles((await list({ stream: { special: 'starred' } })).entries)).toEqual([
      'Apple pie recipe',
    ]);

    // Adaptive view falls back to all when only hidden entries are unread.
    await services.entries.setState(alice, [ids.banana ?? 0], { unread: false });
    const adaptive = await list({ stream: { subscriptionId: subs.one }, view: 'adaptive' });
    expect({ view: adaptive.view, titles: titles(adaptive.entries) }).toEqual({
      view: 'all',
      titles: ['Banana bread'],
    });

    await db.insert(userPrefs).values({ userId: alice, key: 'scoreHideBelow', value: -1000 });
    expect((await list({ stream: { subscriptionId: subs.one } })).entries).toHaveLength(2);
  });

  it('leaves subscriptions hidden from All out of All, Fresh, and search in All only', async () => {
    await db
      .update(subscriptions)
      .set({ hideFromAll: true })
      .where(eq(subscriptions.id, subs.two ?? 0));
    expect(titles((await list()).entries)).not.toContain('Cherry tart');
    expect(titles((await list({ stream: { special: 'all' } })).entries)).toHaveLength(3);
    expect(titles((await list({ stream: { special: 'fresh' } })).entries)).toEqual([
      'Apple pie recipe',
    ]);
    expect(titles((await list({ q: 'cherry' })).entries)).toEqual([]);
    expect(titles((await list({ stream: { categoryId: cats.web } })).entries)).toEqual([
      'Cherry tart',
    ]);
    expect(titles((await list({ stream: { subscriptionId: subs.two } })).entries)).toEqual([
      'Cherry tart',
    ]);
    await services.entries.setState(alice, [ids.cherry ?? 0], { starred: true });
    expect(titles((await list({ stream: { special: 'starred' } })).entries)).toEqual([
      'Cherry tart',
    ]);

    expect(await services.entries.markRead(alice, { special: 'all' }, {})).toBe(3);
    const [cherry] = await db
      .select({ unread: userEntries.unread })
      .from(userEntries)
      .where(eq(userEntries.id, ids.cherry ?? 0));
    expect(cherry?.unread).toBe(true);
  });

  it('rejects malformed cursors', async () => {
    await expect(list({ cursor: 'nonsense' })).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('EntryService state', () => {
  it('gets one entry with content, only for its owner', async () => {
    expect(await services.entries.get(alice, ids.apple ?? 0)).toMatchObject({
      title: 'Apple pie recipe',
      content: expect.stringContaining('apple') as string,
      enclosures: [{ url: 'https://example/a.mp3' }],
    });
    await expect(services.entries.get(bob, ids.apple ?? 0)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('sets flags, records read time, skips no-op rows, and signals counters', async () => {
    const id = ids.apple ?? 0;
    expect(await services.entries.setState(alice, [id], { unread: false, starred: true })).toBe(1);
    const [row] = await db.select().from(userEntries).where(eq(userEntries.id, id));
    expect(row).toMatchObject({ unread: false, starred: true });
    expect(row?.readAt).not.toBeNull();
    expect(await services.entries.setState(alice, [id], { unread: false })).toBe(0);
    expect(await services.entries.setState(bob, [id], { unread: true })).toBe(0);
    expect(realtime.published).toEqual([{ userId: alice, event: { type: 'counters' } }]);
    expect(
      titles(
        (
          await services.entries.list(alice, {
            stream: { special: 'recentlyRead' },
            view: 'all',
            limit: 10,
            content: false,
          })
        ).entries,
      ),
    ).toEqual(['Apple pie recipe']);
  });

  it('sets scores, skipping entries that already have them', async () => {
    const id = ids.apple ?? 0;
    expect((await services.entries.get(alice, id)).score).toBe(0);
    expect(await services.entries.setState(alice, [id, ids.banana ?? 0], { score: 250 })).toBe(2);
    expect((await services.entries.get(alice, id)).score).toBe(250);
    expect(await services.entries.setState(alice, [id], { score: 250 })).toBe(0);
    expect(realtime.published).toHaveLength(1);
  });

  it('sets and clears notes, only on the user’s own entries', async () => {
    const id = ids.apple ?? 0;
    await services.entries.setNote(alice, id, '  Try with pears \n');
    expect((await services.entries.get(alice, id)).note).toBe('Try with pears');
    await services.entries.setNote(alice, id, '   ');
    expect((await services.entries.get(alice, id)).note).toBeNull();
    await services.entries.setNote(alice, id, 'x');
    await services.entries.setNote(alice, id, null);
    expect((await services.entries.get(alice, id)).note).toBeNull();
    await expect(services.entries.setNote(bob, id, 'mine')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('catches up a stream, optionally by age or up to an id', async () => {
    expect(
      await services.entries.markRead(alice, { categoryId: cats.tech }, { olderThanDays: 1 }),
    ).toBe(1);
    expect(
      await services.entries.markRead(alice, { special: 'all' }, { maxId: ids.apple ?? 0 }),
    ).toBe(1);
    const unread = await db
      .select({ id: userEntries.id })
      .from(userEntries)
      .where(and(eq(userEntries.userId, alice), eq(userEntries.unread, true)));
    expect(unread.map((r) => r.id).sort()).toEqual([ids.cherry, ids.date].sort());
  });
});

describe('CounterService', () => {
  it('counts unread per subscription, category tree, and special feed', async () => {
    await services.entries.setState(alice, [ids.cherry ?? 0], { starred: true });
    const counters = await services.counters.get(alice);
    expect(counters.special).toEqual({ all: 4, fresh: 2, starred: 1, published: 0, saved: 0 });
    expect(counters.subscriptions).toEqual(
      expect.arrayContaining([
        { id: subs.one, unread: 2 },
        { id: subs.two, unread: 1 },
        { id: subs.three, unread: 1 },
      ]),
    );
    expect(counters.categories).toEqual(
      expect.arrayContaining([
        { id: 0, unread: 1 },
        { id: cats.tech, unread: 3 },
        { id: cats.web, unread: 1 },
      ]),
    );
    expect((await services.counters.get(bob)).special.all).toBe(1);
  });

  it('leaves entries hidden by their score out of feed, category, All, and Fresh counts', async () => {
    await services.entries.setState(alice, [ids.apple ?? 0], { score: -600, starred: true });
    const counters = await services.counters.get(alice);
    expect(counters.special).toEqual({ all: 3, fresh: 1, starred: 1, published: 0, saved: 0 });
    expect(counters.subscriptions).toContainEqual({ id: subs.one, unread: 1 });
    expect(counters.categories).toContainEqual({ id: cats.tech, unread: 2 });
  });

  it('leaves subscriptions hidden from All out of the All and Fresh counts only', async () => {
    await db
      .update(subscriptions)
      .set({ hideFromAll: true })
      .where(eq(subscriptions.id, subs.two ?? 0));
    await services.entries.setState(alice, [ids.cherry ?? 0], { starred: true });
    const counters = await services.counters.get(alice);
    expect(counters.special).toEqual({ all: 3, fresh: 1, starred: 1, published: 0, saved: 0 });
    expect(counters.subscriptions).toContainEqual({ id: subs.two, unread: 1 });
    expect(counters.categories).toContainEqual({ id: cats.web, unread: 1 });
  });
});

describe('LabelService', () => {
  const red = { fgColor: '#ffffff', bgColor: '#b00020' };

  it('creates, renames, recolours, lists, and deletes labels per user', async () => {
    const work = await services.labels.create(alice, { caption: 'Work', ...red });
    await services.labels.create(alice, { caption: 'cooking', ...red });
    await services.labels.create(bob, { caption: 'Work', ...red });
    await expect(services.labels.create(alice, { caption: 'WORK', ...red })).rejects.toMatchObject({
      code: 'conflict',
      detail: { reason: 'label_name_taken', params: { name: 'WORK' } },
    });
    expect((await services.labels.list(alice)).map((l) => l.caption)).toEqual(['cooking', 'Work']);

    const renamed = await services.labels.update(alice, work.id, {
      caption: 'Job',
      bgColor: '#000000',
    });
    expect(renamed).toMatchObject({ caption: 'Job', fgColor: '#ffffff', bgColor: '#000000' });
    expect(await services.labels.update(alice, work.id, {})).toMatchObject({ caption: 'Job' });
    await expect(services.labels.update(bob, work.id, { caption: 'x' })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(services.labels.delete(bob, work.id)).rejects.toMatchObject({ code: 'not_found' });
    await services.labels.delete(alice, work.id);
    expect((await services.labels.list(alice)).map((l) => l.caption)).toEqual(['cooking']);
  });

  it('assigns labels, lists label streams, and counts their unread entries', async () => {
    const work = await services.labels.create(alice, { caption: 'Work', ...red });
    const later = await services.labels.create(alice, { caption: 'Later', ...red });
    const bobs = await services.labels.create(bob, { caption: 'Bob', ...red });
    const apple = ids.apple ?? 0;
    const date = ids.date ?? 0;

    await services.labels.setEntryLabels(alice, apple, [work.id, later.id, work.id]);
    await services.labels.setEntryLabels(alice, date, [work.id]);
    expect((await services.entries.get(alice, apple)).labels).toEqual(
      [work.id, later.id].sort((a, b) => a - b),
    );
    await expect(services.labels.setEntryLabels(alice, apple, [bobs.id])).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(services.labels.setEntryLabels(bob, apple, [bobs.id])).rejects.toMatchObject({
      code: 'not_found',
    });

    const stream = { labelId: work.id };
    const page = await services.entries.list(alice, {
      stream,
      view: 'all',
      limit: 1,
      content: false,
    });
    const rest = await services.entries.list(alice, {
      stream,
      view: 'all',
      limit: 1,
      content: false,
      cursor: page.cursor ?? '',
    });
    expect(titles([...page.entries, ...rest.entries])).toEqual([
      'Apple pie recipe',
      'Date squares',
    ]);

    await services.entries.setState(alice, [date], { unread: false });
    expect((await services.counters.get(alice)).labels).toEqual(
      expect.arrayContaining([
        { id: work.id, unread: 1 },
        { id: later.id, unread: 1 },
      ]),
    );
    expect(await services.entries.markRead(alice, stream)).toBe(1);

    // Replacing with a subset removes the rest; an unchanged set does not signal counters.
    await services.labels.setEntryLabels(alice, apple, [later.id]);
    expect((await services.entries.get(alice, apple)).labels).toEqual([later.id]);
    realtime.published.length = 0;
    await services.labels.setEntryLabels(alice, apple, [later.id]);
    await services.labels.setEntryLabels(alice, ids.banana ?? 0, [later.id]);
    expect(realtime.published).toEqual([{ userId: alice, event: { type: 'counters' } }]);
    await services.labels.setEntryLabels(alice, apple, []);
    expect((await services.entries.get(alice, apple)).labels).toEqual([]);
  });

  it('syncs labels, label deletions, and entries whose labels changed', async () => {
    const work = await services.labels.create(alice, { caption: 'Work', ...red });
    const full = await services.sync.changes(alice, undefined, 100);
    expect(full.labels.map((l) => l.caption)).toEqual(['Work']);

    await services.labels.setEntryLabels(alice, ids.cherry ?? 0, [work.id]);
    const assigned = await syncedEntry(services.sync, alice, ids.cherry ?? 0, full.next);
    expect(assigned.result.entries.map((e) => [e.id, e.labels])).toEqual([[ids.cherry, [work.id]]]);
    expect(assigned.result.labels).toEqual([]);

    await services.labels.delete(alice, work.id);
    // The cascade removed the label from the entry, which is a change.
    const removed = await syncedEntry(services.sync, alice, ids.cherry ?? 0, assigned.next);
    expect(removed.result.deleted.labels).toEqual([work.id]);
    expect(removed.entry.labels).toEqual([]);
  });
});

describe('TagService', () => {
  it('sets normalised tags, counts them, and lists tag streams', async () => {
    const apple = ids.apple ?? 0;
    expect(await services.tags.setEntryTags(alice, apple, ['Baking', ' Fruit ', 'baking'])).toEqual(
      ['baking', 'fruit'],
    );
    await services.tags.setEntryTags(alice, ids.banana ?? 0, ['baking']);
    expect((await services.entries.get(alice, apple)).tags).toEqual(['baking', 'fruit']);
    expect(await services.tags.list(alice)).toEqual([
      { tag: 'baking', count: 2 },
      { tag: 'fruit', count: 1 },
    ]);
    expect(await services.tags.list(bob)).toEqual([]);
    await expect(services.tags.setEntryTags(bob, apple, ['x'])).rejects.toMatchObject({
      code: 'not_found',
    });

    const stream = { tag: 'baking' };
    const options = { stream, view: 'all', limit: 1, content: false } as const;
    const page = await services.entries.list(alice, options);
    const rest = await services.entries.list(alice, { ...options, cursor: page.cursor ?? '' });
    expect(titles([...page.entries, ...rest.entries])).toEqual([
      'Apple pie recipe',
      'Banana bread',
    ]);
    expect((await services.entries.list(bob, { ...options, limit: 10 })).entries).toEqual([]);

    await services.tags.setEntryTags(alice, apple, ['fruit']);
    expect((await services.entries.get(alice, apple)).tags).toEqual(['fruit']);
    await services.tags.setEntryTags(alice, apple, []);
    expect((await services.entries.get(alice, apple)).tags).toEqual([]);
  });

  it('syncs entries whose tags changed', async () => {
    const full = await services.sync.changes(alice, undefined, 100);
    await services.tags.setEntryTags(alice, ids.cherry ?? 0, ['tart']);
    const tagged = await syncedEntry(services.sync, alice, ids.cherry ?? 0, full.next);
    expect(tagged.result.entries.map((e) => [e.id, e.tags])).toEqual([[ids.cherry, ['tart']]]);
    await services.tags.setEntryTags(alice, ids.cherry ?? 0, []);
    const untagged = await syncedEntry(services.sync, alice, ids.cherry ?? 0, tagged.next);
    expect(untagged.entry.tags).toEqual([]);
  });
});
