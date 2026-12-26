import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.ts';
import { daysAgo, FakeFetcher, rss } from '../test/fake-fetcher.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createTestServices } from '../test/services.ts';
import { type ApiServices, buildApp } from './app.ts';

const fetcher = new FakeFetcher().set('https://food.example/rss', {
  body: rss('Food', 'https://food.example/', [
    {
      guid: '1',
      // Stored as `Fish & <Chips>`, which pages and feeds must escape.
      title: 'Fish &amp;amp; &amp;lt;Chips&amp;gt;',
      link: 'https://food.example/fish',
      description: '<p>Crispy</p><img src="https://img.example/fish.png">',
      pubDate: daysAgo(2),
    },
    {
      guid: '2',
      title: 'Soup',
      description: 'Hot',
      pubDate: daysAgo(1),
      comments: 'https://talk.example/soup?a=1&amp;b=2',
    },
  ]),
});

let database: TestDatabase;
let services: ApiServices;
let app: ReturnType<typeof buildApp>;
let alice: { id: number; headers: Record<string, string> };
let bob: { id: number; headers: Record<string, string> };
let fish: number;
let soup: number;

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

beforeAll(async () => {
  database = await createTestDatabase();
  services = createTestServices(createDb(database.pool), fetcher);
  app = buildApp({
    logger: pino({ level: 'silent' }),
    healthChecks: {},
    services,
    publicUrl: 'https://reader.example',
  });
  alice = await signIn('alice');
  bob = await signIn('bob');
  await app.inject({
    method: 'POST',
    url: '/api/v1/subscriptions',
    headers: alice.headers,
    payload: { url: 'https://food.example/rss' },
  });
  const list = await app.inject({ url: '/api/v1/entries', headers: alice.headers });
  const entries = list.json<{ entries: { id: number; title: string }[] }>().entries;
  fish = entries.find((e) => e.title.startsWith('Fish'))?.id ?? 0;
  soup = entries.find((e) => e.title === 'Soup')?.id ?? 0;
});

afterAll(async () => {
  await app.close();
  await database.drop();
});

describe('share links', () => {
  it('shares an entry as a public page until the link is revoked', async () => {
    const share = await app.inject({
      method: 'PUT',
      url: `/api/v1/entries/${String(fish)}/share`,
      headers: alice.headers,
    });
    const { shareId } = share.json<{ shareId: string }>();
    const again = await app.inject({
      method: 'PUT',
      url: `/api/v1/entries/${String(fish)}/share`,
      headers: alice.headers,
    });
    expect(again.json()).toEqual({ shareId });
    const shares = await app.inject({ url: '/api/v1/shares', headers: alice.headers });
    expect(shares.json<{ id: number; shareId: string }[]>()).toMatchObject([{ id: fish, shareId }]);

    const page = await app.inject({ url: `/public/share/${shareId}` });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['content-security-policy']).not.toContain('script-src');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['x-robots-tag']).toBe('noindex');
    expect(page.headers.vary).toMatch(/accept-language/i);
    expect(page.body).toContain('<html lang="en" dir="ltr">');
    expect(page.body).toContain('<title>Fish &amp; &lt;Chips&gt;</title>');
    expect(page.body).toContain('<p>Crispy</p>');
    expect(page.body).toContain('href="https://food.example/fish"');
    expect(page.body).toContain('src="https://img.example/fish.png"');

    await services.prefs.update(alice.id, { proxyImages: true });
    const proxied = await app.inject({ url: `/public/share/${shareId}` });
    expect(proxied.body).toMatch(/src="\/api\/v1\/images\/[^"]+"/);
    await services.prefs.update(alice.id, { proxyImages: false });

    const viewers = await app.inject({
      url: `/public/share/${shareId}`,
      headers: { 'accept-language': 'es-MX,es;q=0.9' },
    });
    expect(viewers.body).toContain('<html lang="es" dir="ltr">');
    await services.prefs.update(alice.id, { language: 'es' });
    const owners = await app.inject({ url: `/public/share/${shareId}` });
    expect(owners.body).toContain('<html lang="es" dir="ltr">');
    const viewerFirst = await app.inject({
      url: `/public/share/${shareId}`,
      headers: { 'accept-language': 'it' },
    });
    expect(viewerFirst.body).toContain('<html lang="it" dir="ltr">');
    await services.prefs.update(alice.id, { language: null });

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/v1/entries/${String(fish)}/share`,
      headers: alice.headers,
    });
    expect(revoked.statusCode).toBe(204);
    const gone = await app.inject({ url: `/public/share/${shareId}` });
    expect(gone.statusCode).toBe(404);
    expect(gone.headers['content-security-policy']).toContain("default-src 'none'");
    const nowhere = await app.inject({ url: '/public/share/not-a-uuid' });
    expect(nowhere.statusCode).toBe(404);
    expect(nowhere.headers.vary).toMatch(/accept-language/i);
  });

  it('shares only the owner’s entries and hides those of disabled users', async () => {
    const theirs = await app.inject({
      method: 'PUT',
      url: `/api/v1/entries/${String(soup)}/share`,
      headers: bob.headers,
    });
    expect(theirs.statusCode).toBe(404);
    expect((await app.inject({ url: '/api/v1/shares' })).statusCode).toBe(401);

    const share = await app.inject({
      method: 'PUT',
      url: `/api/v1/entries/${String(soup)}/share`,
      headers: alice.headers,
    });
    const { shareId } = share.json<{ shareId: string }>();
    await services.users.update(alice.id, { disabled: true });
    expect((await app.inject({ url: `/public/share/${shareId}` })).statusCode).toBe(404);
    await services.users.update(alice.id, { disabled: false });
    alice = { ...alice, ...(await reSignIn('alice')) };
    expect((await app.inject({ url: `/public/share/${shareId}` })).statusCode).toBe(200);
  });
});

async function reSignIn(login: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login, password: `${login} password` },
  });
  return {
    headers: {
      cookie: `rss_session=${res.cookies.find((c) => c.name === 'rss_session')?.value ?? ''}`,
      'x-csrf-token': res.json<{ csrfToken: string }>().csrfToken,
    },
  };
}

describe('published feed', () => {
  it('serves published entries as RSS at a secret, regenerable URL', async () => {
    const keyRes = await app.inject({ url: '/api/v1/published-feed', headers: alice.headers });
    const { key } = keyRes.json<{ key: string }>();
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(
      (await app.inject({ url: '/api/v1/published-feed', headers: alice.headers })).json(),
    ).toEqual({ key });

    const empty = await app.inject({ url: `/public/feeds/${key}` });
    expect(empty.statusCode).toBe(200);
    expect(empty.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(empty.body).not.toContain('<item>');

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/entries/${String(fish)}`,
      headers: alice.headers,
      payload: { published: true },
    });
    const feed = await app.inject({ url: `/public/feeds/${key}` });
    expect(feed.body).toContain('<title>Published articles</title>');
    expect(feed.body).not.toContain('<language>');
    expect(feed.body).toContain(`href="https://reader.example/public/feeds/${key}"`);
    expect(feed.body.match(/<item>/g)).toHaveLength(1);
    expect(feed.body).toContain('<![CDATA[Fish & <Chips>]]>');
    expect(feed.body).toContain('<link>https://food.example/fish</link>');

    const etag = feed.headers.etag;
    expect(etag).toMatch(/^W\/"/);
    const unchanged = await app.inject({
      url: `/public/feeds/${key}`,
      headers: { 'if-none-match': String(etag) },
    });
    expect(unchanged.statusCode).toBe(304);

    await services.prefs.update(alice.id, { proxyImages: true });
    const proxied = await app.inject({ url: `/public/feeds/${key}` });
    expect(proxied.body).toContain('https://reader.example/api/v1/images/');
    expect(proxied.headers.etag).not.toBe(etag);
    await services.prefs.update(alice.id, { proxyImages: false });

    await services.prefs.update(alice.id, { language: 'es' });
    const spanish = await app.inject({
      url: `/public/feeds/${key}`,
      headers: { 'accept-language': 'it' },
    });
    expect(spanish.body).toContain('<title>Artículos publicados</title>');
    expect(spanish.body).not.toContain('<language>');
    await services.prefs.update(alice.id, { language: null });

    const regenerated = await app.inject({
      method: 'POST',
      url: '/api/v1/published-feed/regenerate',
      headers: alice.headers,
    });
    const next = regenerated.json<{ key: string }>().key;
    expect(next).not.toBe(key);
    expect((await app.inject({ url: `/public/feeds/${key}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/public/feeds/${next}` })).statusCode).toBe(200);

    const bobs = await app.inject({ url: '/api/v1/published-feed', headers: bob.headers });
    const bobFeed = await app.inject({
      url: `/public/feeds/${bobs.json<{ key: string }>().key}`,
    });
    expect(bobFeed.body).not.toContain('<item>');

    await services.users.update(alice.id, { disabled: true });
    expect((await app.inject({ url: `/public/feeds/${next}` })).statusCode).toBe(404);
    await services.users.update(alice.id, { disabled: false });
  });
});

describe('generated feeds', () => {
  const items = (body: string) => body.match(/<item>/g)?.length ?? 0;

  async function generate(payload: object, headers = alice.headers) {
    return app.inject({ method: 'PUT', url: '/api/v1/generated-feeds', headers, payload });
  }

  async function keyOf(payload: object) {
    const res = await generate(payload);
    expect(res.statusCode).toBe(200);
    return res.json<{ id: number; key: string; title: string | null }>();
  }

  it('serves a stream as RSS at its own secret URL, until stopped or regenerated', async () => {
    alice = { ...alice, ...(await reSignIn('alice')) };
    const subscriptions = await app.inject({
      url: '/api/v1/subscriptions',
      headers: alice.headers,
    });
    const food = subscriptions
      .json<{ id: number; title: string }[]>()
      .find((s) => s.title === 'Food');
    if (!food) throw new Error('No Food subscription');

    const feed = await keyOf({ subscriptionId: food.id });
    expect(feed.key).toMatch(/^[\w-]{43}$/);
    expect(feed.title).toBe('Food');
    expect(await keyOf({ subscriptionId: food.id })).toEqual(feed);

    const page = await app.inject({ url: `/public/feeds/${feed.key}` });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(page.headers['x-robots-tag']).toBe('noindex');
    expect(page.body).toContain('<title>Food</title>');
    expect(page.body).toContain('Food, from Newses');
    expect(items(page.body)).toBe(2);
    expect(page.body).toContain('<p>Crispy</p>');
    const etag = String(page.headers.etag);
    const unchanged = await app.inject({
      url: `/public/feeds/${feed.key}`,
      headers: { 'if-none-match': etag },
    });
    expect(unchanged.statusCode).toBe(304);

    expect(items((await app.inject({ url: `/public/feeds/${feed.key}?limit=1` })).body)).toBe(1);
    const soupOnly = await app.inject({ url: `/public/feeds/${feed.key}?q=soup` });
    expect(items(soupOnly.body)).toBe(1);
    expect(soupOnly.body).toContain('Soup');
    expect((await app.inject({ url: `/public/feeds/${feed.key}?limit=500` })).statusCode).toBe(400);

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/entries/${String(fish)}`,
      headers: alice.headers,
      payload: { unread: false },
    });
    const unread = await app.inject({ url: `/public/feeds/${feed.key}?view=unread` });
    expect(items(unread.body)).toBe(1);
    expect(unread.body).not.toContain('Crispy');
    // Reading the feed marks nothing read.
    const after = await app.inject({
      url: `/api/v1/entries/${String(soup)}`,
      headers: alice.headers,
    });
    expect(after.json<{ unread: boolean }>().unread).toBe(true);

    const all = await keyOf({ special: 'all' });
    expect(all.title).toBeNull();
    expect((await app.inject({ url: `/public/feeds/${all.key}` })).body).toContain(
      '<title>All articles</title>',
    );
    const uncategorised = await keyOf({ categoryId: 0 });
    const uncategorisedFeed = await app.inject({ url: `/public/feeds/${uncategorised.key}` });
    expect(uncategorisedFeed.body).toContain('<title>Uncategorised</title>');
    expect(items(uncategorisedFeed.body)).toBe(2);

    const list = await app.inject({ url: '/api/v1/generated-feeds', headers: alice.headers });
    expect(list.json<{ id: number; stream: object }[]>()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: feed.id, stream: { subscriptionId: food.id } }),
        expect.objectContaining({ id: all.id, stream: { special: 'all' } }),
        expect.objectContaining({ id: uncategorised.id, stream: { categoryId: 0 } }),
      ]),
    );

    const regenerated = await app.inject({
      method: 'POST',
      url: `/api/v1/generated-feeds/${String(feed.id)}/regenerate`,
      headers: alice.headers,
    });
    const next = regenerated.json<{ id: number; key: string }>();
    expect(next.id).toBe(feed.id);
    expect(next.key).not.toBe(feed.key);
    expect((await app.inject({ url: `/public/feeds/${feed.key}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/public/feeds/${next.key}` })).statusCode).toBe(200);

    await services.users.update(alice.id, { disabled: true });
    expect((await app.inject({ url: `/public/feeds/${next.key}` })).statusCode).toBe(404);
    await services.users.update(alice.id, { disabled: false });
    alice = { ...alice, ...(await reSignIn('alice')) };

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/generated-feeds/${String(feed.id)}`,
      headers: alice.headers,
    });
    expect(removed.statusCode).toBe(204);
    expect((await app.inject({ url: `/public/feeds/${next.key}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/public/feeds/${all.key}` })).statusCode).toBe(200);

    const published = await app.inject({ url: '/api/v1/published-feed', headers: alice.headers });
    const publishedKey = published.json<{ key: string }>().key;
    const stopAll = await app.inject({
      method: 'DELETE',
      url: '/api/v1/generated-feeds',
      headers: alice.headers,
    });
    expect(stopAll.statusCode).toBe(204);
    expect((await app.inject({ url: `/public/feeds/${all.key}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/public/feeds/${publishedKey}` })).statusCode).toBe(200);
    expect(
      (await app.inject({ url: '/api/v1/generated-feeds', headers: alice.headers })).json(),
    ).toEqual([]);
  });

  it('follows categories and labels until they are deleted', async () => {
    const category = await app.inject({
      method: 'POST',
      url: '/api/v1/categories',
      headers: alice.headers,
      payload: { title: 'Meals' },
    });
    const categoryId = category.json<{ id: number }>().id;
    const meals = await keyOf({ categoryId });
    expect(meals.title).toBe('Meals');
    expect((await app.inject({ url: `/public/feeds/${meals.key}` })).body).toContain(
      '<title>Meals</title>',
    );
    const label = await app.inject({
      method: 'POST',
      url: '/api/v1/labels',
      headers: alice.headers,
      payload: { caption: 'Tasty', fgColor: '#000000', bgColor: '#ffffff' },
    });
    const labelId = label.json<{ id: number }>().id;
    const tasty = await keyOf({ labelId });
    expect(tasty.title).toBe('Tasty');

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/categories/${String(categoryId)}`,
      headers: alice.headers,
    });
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/labels/${String(labelId)}`,
      headers: alice.headers,
    });
    expect((await app.inject({ url: `/public/feeds/${meals.key}` })).statusCode).toBe(404);
    expect((await app.inject({ url: `/public/feeds/${tasty.key}` })).statusCode).toBe(404);
  });

  it('leaves out feeds read with a login, and refuses streams it cannot follow', async () => {
    fetcher.set('https://secret.example/rss', {
      body: rss('Secret', 'https://secret.example/', [
        { guid: 's1', title: 'Hidden plans', description: 'Private', pubDate: daysAgo(1) },
      ]),
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/subscriptions',
      headers: alice.headers,
      payload: { url: 'https://secret.example/rss' },
    });
    await database.pool.query(
      `UPDATE feed_sources SET auth_login = 'me' WHERE url = 'https://secret.example/rss'`,
    );
    const subscriptions = await app.inject({
      url: '/api/v1/subscriptions',
      headers: alice.headers,
    });
    const secret = subscriptions
      .json<{ id: number; title: string }[]>()
      .find((s) => s.title === 'Secret');
    if (!secret) throw new Error('No Secret subscription');

    const all = await keyOf({ special: 'all' });
    const allFeed = await app.inject({ url: `/public/feeds/${all.key}` });
    expect(allFeed.body).toContain('Soup');
    expect(allFeed.body).not.toContain('Hidden plans');
    expect((await app.inject({ url: `/public/feeds/${all.key}?q=hidden` })).body).not.toContain(
      '<item>',
    );

    const refused = await generate({ subscriptionId: secret.id });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({
      error: 'invalid_input',
      reason: 'generated_feed_credentials',
    });
    expect((await generate({ subscriptionId: secret.id }, bob.headers)).statusCode).toBe(404);
    for (const payload of [{}, { tag: 'food' }, { special: 'kept' }, { special: 'published' }])
      expect((await generate(payload)).statusCode).toBe(400);
    expect((await generate({ special: 'all', labelId: 1 })).statusCode).toBe(400);
  });
});

describe('legacy TTRSS public URLs', () => {
  it('redirect the published feed, generated feeds, and share links to their pages here', async () => {
    const feed = await app.inject({ url: '/public.php?op=rss&id=-2&key=abc_D-1&view-mode=all' });
    expect(feed.statusCode).toBe(301);
    expect(feed.headers.location).toBe('/public/feeds/abc_D-1');
    const generated = await app.inject({
      url: '/public.php?op=rss&id=12&is_cat=0&key=abc&q=soup&view-mode=unread&limit=500',
    });
    expect(generated.statusCode).toBe(301);
    expect(generated.headers.location).toBe('/public/feeds/abc?q=soup&view=unread&limit=200');
    const uuid = '0F8FAD5B-D9CB-469F-A165-70867728950E';
    const share = await app.inject({ url: `/public.php?op=share&key=${uuid}` });
    expect(share.statusCode).toBe(301);
    expect(share.headers.location).toBe(`/public/share/${uuid.toLowerCase()}`);
    for (const url of [
      '/public.php?op=rss&id=12',
      '/public.php?op=share&key=not-a-uuid',
      '/public.php?op=login',
      '/public.php',
    ])
      expect((await app.inject({ url })).statusCode).toBe(404);
  });
});

describe('where public articles are from', () => {
  const SECRET = 't0ken';
  const UNTITLED = `https://private.example/feeds/${SECRET}`;
  let carol: typeof alice;
  let key: string;

  const post = (method: 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) =>
    app.inject({
      method,
      url: `/api/v1${url}`,
      headers: carol.headers,
      ...(payload && { payload }),
    });

  async function entryOf(subscriptionId: number) {
    const res = await app.inject({
      url: `/api/v1/entries?subscriptionId=${String(subscriptionId)}`,
      headers: carol.headers,
    });
    return res.json<{ entries: { id: number }[] }>().entries[0]?.id ?? 0;
  }

  async function publishFrom(url: string) {
    const subscription = await post('POST', '/subscriptions', { url });
    const { id } = subscription.json<{ subscription: { id: number } }>().subscription;
    const entry = await entryOf(id);
    await post('PATCH', `/entries/${String(entry)}`, { published: true });
    return { subscription: id, entry };
  }

  const feed = async () => (await app.inject({ url: `/public/feeds/${key}` })).body;

  beforeAll(async () => {
    carol = await signIn('carol');
    const res = await app.inject({ url: '/api/v1/published-feed', headers: carol.headers });
    ({ key } = res.json<{ key: string }>());
    const item = (title: string) => [
      { guid: title, title, link: `https://linked.example/${title}`, pubDate: daysAgo(1) },
    ];
    fetcher
      .set('https://links.example/rss', {
        body: rss('Links &amp; more', 'https://links.example/new?s=1', item('one')),
      })
      // Untitled, and giving its own address as its site's.
      .set(UNTITLED, { body: rss('', UNTITLED, item('two')) });
  });

  it('names the feed, as the user does, and its site in <source>', async () => {
    const { subscription } = await publishFrom('https://links.example/rss');
    expect(await feed()).toMatch(
      /<source url="https:\/\/links\.example\/new">\s*<!\[CDATA\[Links & more\]\]>\s*<\/source>/,
    );
    await post('PATCH', `/subscriptions/${String(subscription)}`, { title: 'My links' });
    expect(await feed()).toContain('<source url="https://links.example/new">My links</source>');

    const generated = await post('PUT', '/generated-feeds', { subscriptionId: subscription });
    const { key: stream } = generated.json<{ key: string }>();
    expect((await app.inject({ url: `/public/feeds/${stream}` })).body).toContain(
      '<source url="https://links.example/new">My links</source>',
    );
  });

  it("links to an article's comments, in the feed and on its share page", async () => {
    const id = await publishFrom('https://food.example/rss').then(({ entry }) => entry);
    const xml = await feed();
    expect(xml.match(/<comments>/g)).toHaveLength(1);
    expect(xml).toMatch(
      /<comments>\s*<!\[CDATA\[https:\/\/talk\.example\/soup\?a=1&b=2\]\]>\s*<\/comments>/,
    );
    const share = await post('PUT', `/entries/${String(id)}/share`);
    const page = await app.inject({
      url: `/public/share/${share.json<{ shareId: string }>().shareId}`,
    });
    expect(page.body).toContain('<a href="https://talk.example/soup?a=1&amp;b=2"');
  });

  it('gives the site of a published page', async () => {
    await post('POST', '/published-feed/pages', {
      url: 'https://blog.example:8443/post?id=1',
      title: 'A page',
      text: 'Text',
    });
    expect(await feed()).toContain(
      '<source url="https://blog.example:8443/">blog.example</source>',
    );
  });

  it('never shows the address of an untitled feed', async () => {
    const { subscription, entry } = await publishFrom(UNTITLED);
    const published = await feed();
    expect(published).toContain('https://linked.example/two');
    expect(published).not.toContain(SECRET);

    const share = await post('PUT', `/entries/${String(entry)}/share`);
    const page = await app.inject({
      url: `/public/share/${share.json<{ shareId: string }>().shareId}`,
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).not.toContain(SECRET);

    const generated = await post('PUT', '/generated-feeds', { subscriptionId: subscription });
    // Its owner still sees which feed it is.
    expect(generated.json()).toMatchObject({ title: UNTITLED });
    const stream = await app.inject({
      url: `/public/feeds/${generated.json<{ key: string }>().key}`,
    });
    expect(stream.body).toContain('<title>(untitled)</title>');
    expect(stream.body).toContain('https://linked.example/two');
    expect(stream.body).not.toContain(SECRET);

    // Named by the user, it has a name to give, and its site's origin only.
    await post('PATCH', `/subscriptions/${String(subscription)}`, { title: 'Mine' });
    const named = await feed();
    expect(named).toContain('<source url="https://private.example/">Mine</source>');
    expect(named).not.toContain(SECRET);
  });
});
