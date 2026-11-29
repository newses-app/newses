import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '../core/auth/passwords.ts';
import { createDb, type Db } from '../db/client.ts';
import {
  categories,
  feedSources,
  importMap,
  subscriptions,
  userPrefs,
  users,
} from '../db/schema.ts';
import { createTestDatabase, type TestDatabase } from '../test/database.ts';
import { createTtrssSource } from '../test/ttrss-source.ts';
import { type ImportOptions, importTtrss } from './importer.ts';
import { TtrssSource } from './source.ts';
import { IMPORT_STEPS } from './steps.ts';
import { testFeedCredentials } from '../test/fakes.ts';

let target: TestDatabase;
let sourceDb: TestDatabase;
let db: Db;
let adminHash = '';

const SOURCE_ROWS = `
  -- The admin's TTRSS predates digest preferences: theirs is on in the user's row.
  INSERT INTO ttrss_users (id, login, pwd_hash, access_level, email, email_digest) VALUES
    (1, 'admin', 'x', 10, 'boss@newses.invalid', true), (2, 'pat', 'x', 0, ' pat@newses.invalid ', false),
    (3, 'bad name!', 'x', 0, '', false);
  -- World (10) is listed before its parent News (20).
  INSERT INTO ttrss_feed_categories (id, owner_uid, title, parent_cat, order_id) VALUES
    (20, 2, 'News', NULL, 1), (10, 2, 'World', 20, 2), (30, 2, 'Tech', NULL, 3);
  INSERT INTO ttrss_feeds (id, owner_uid, title, feed_url, site_url, cat_id, update_interval,
      purge_interval, order_id, hide_images, include_in_digest, auth_login, auth_pass,
      auth_pass_encrypted) VALUES
    (1, 2, 'One', 'https://one.example/rss', 'https://one.example/', 10, 60, -1, 5, true, true, '', '', false),
    (2, 2, 'One again', 'HTTPS://One.Example/rss', '', NULL, 0, 0, 0, false, true, '', '', false),
    (3, 2, 'Private', 'https://private.example/rss', '', NULL, 0, 0, 0, false, true, 'me', 'pä:ss', false),
    (4, 2, 'Broken', 'not a url', '', NULL, 0, 0, 0, false, true, '', '', false),
    (5, 2, 'Two', 'https://two.example/rss', '', NULL, -1, 7, 1, false, false, '', '', false),
    (6, 1, 'Mine', 'https://one.example/rss', '', NULL, 5, 0, 0, false, true, '', '', false),
    (7, 2, 'Sealed', 'https://sealed.example/rss', '', NULL, 0, 0, 0, false, true, 'me', 'x', true),
    -- The admin reads the same private feed with credentials of their own.
    (8, 1, 'Theirs', 'https://private.example/rss', '', NULL, 0, 0, 0, false, true, 'boss', 'b', false);
  INSERT INTO ttrss_user_prefs2 (owner_uid, pref_name, profile, value) VALUES
    (2, 'FRESH_ARTICLE_MAX_AGE', NULL, '48'),
    (2, 'COMBINED_DISPLAY_MODE', NULL, 'true'),
    (2, '_DEFAULT_VIEW_MODE', NULL, 'marked'),
    (2, 'USER_TIMEZONE', NULL, 'Asia/Kolkata'),
    (2, 'DIGEST_ENABLE', NULL, 'true'),
    (2, 'DIGEST_PREFERRED_TIME', NULL, '06:45'),
    (2, 'DIGEST_CATCHUP', NULL, 'true'),
    (2, 'USER_LANGUAGE', NULL, 'en_GB'),
    (1, 'USER_LANGUAGE', NULL, 'tlh_KL'),
    (2, 'HIDE_READ_FEEDS', NULL, 'true');`;

async function run(changes: Partial<ImportOptions> = {}) {
  const source = await TtrssSource.open(sourceDb.url);
  try {
    return await importTtrss(
      { db, source, steps: IMPORT_STEPS, purgeDays: 60, feedCredentials: testFeedCredentials() },
      { dryRun: false, force: false, ...changes },
    );
  } finally {
    await source.close();
  }
}

const userNamed = async (login: string) =>
  (await db.select().from(users).where(eq(users.login, login)))[0];

beforeAll(async () => {
  target = await createTestDatabase();
  db = createDb(target.pool);
  sourceDb = await createTtrssSource(151);
  await sourceDb.pool.query(SOURCE_ROWS);
});

beforeEach(async () => {
  await db.delete(users);
  await db.delete(feedSources);
  await db.delete(importMap);
  // The local administrator, who is also TTRSS's admin.
  adminHash = 'local-admin-hash';
  await db.insert(users).values({ login: 'Admin', passwordHash: adminHash, role: 'admin' });
});

afterAll(async () => {
  await sourceDb.drop();
  await target.drop();
});

const DAY_MS = 24 * 60 * 60 * 1000;

describe('TTRSS import steps', () => {
  it('imports users with temporary passwords, adopting a local user with the same login', async () => {
    const report = await run();
    expect(report.reconciled).toBe(true);
    const pat = await userNamed('pat');
    expect(pat).toMatchObject({ role: 'user', passwordChangeRequired: true });
    const note = report.notes('pat').find((n) => n.item === 'users')?.text ?? '';
    const password = /temporary password (\S+)/.exec(note)?.[1] ?? '';
    expect(await verifyPassword(pat?.passwordHash ?? '', password)).toBe(true);
    const expires = pat?.passwordExpiresAt?.toISOString().slice(0, 16).replace('T', ' ') ?? '';
    expect(note).toContain(`expires ${expires} UTC`);
    expect((pat?.passwordExpiresAt?.getTime() ?? 0) - Date.now()).toBeGreaterThan(6 * DAY_MS);
    expect(await userNamed('Admin')).toMatchObject({ passwordHash: adminHash, role: 'admin' });
    expect(report.notes('admin')).toContainEqual(
      expect.objectContaining({ text: 'adopted the existing user with this login' }),
    );
    expect(report.skipped('bad name!')).toEqual([
      expect.objectContaining({
        item: 'users',
        reason: expect.stringContaining('login') as string,
      }),
    ]);
    expect(await db.select().from(users)).toHaveLength(2);
  });

  it('imports email addresses to be confirmed, keeping an adopted user’s own', async () => {
    let report = await run();
    // Nothing is mailed: the address waits for its owner to ask for a link.
    expect(await userNamed('pat')).toMatchObject({
      email: null,
      pendingEmail: 'pat@newses.invalid',
      emailTokenHash: null,
    });
    expect(await userNamed('Admin')).toMatchObject({ pendingEmail: 'boss@newses.invalid' });
    expect(report.notes('pat')).toContainEqual(
      expect.objectContaining({
        text: 'email pat@newses.invalid waits for confirmation in Settings > Account',
      }),
    );

    await db.delete(users);
    await db.delete(importMap);
    await db
      .insert(users)
      .values({ login: 'Admin', passwordHash: adminHash, email: 'own@newses.invalid' });
    await sourceDb.pool.query("UPDATE ttrss_users SET email = 'pat at home' WHERE id = 2");
    try {
      report = await run();
    } finally {
      await sourceDb.pool.query(
        "UPDATE ttrss_users SET email = ' pat@newses.invalid ' WHERE id = 2",
      );
    }
    expect(await userNamed('Admin')).toMatchObject({
      email: 'own@newses.invalid',
      pendingEmail: null,
    });
    expect(await userNamed('pat')).toMatchObject({ pendingEmail: null });
    expect(report.notes('pat')).toContainEqual(
      expect.objectContaining({ text: 'email "pat at home" not imported: not an address' }),
    );
  });

  it('imports nested categories and feeds onto shared sources', async () => {
    const report = await run();
    const pat = (await userNamed('pat'))?.id ?? 0;
    const cats = await db.select().from(categories).where(eq(categories.userId, pat));
    const byTitle = new Map(cats.map((c) => [c.title, c]));
    expect(byTitle.get('World')?.parentId).toBe(byTitle.get('News')?.id);
    expect(byTitle.get('Tech')).toMatchObject({ parentId: null, sortOrder: 3 });

    const all = await db.select().from(feedSources);
    const sources = all.filter((s) => s.authLogin === null);
    expect(sources.map((s) => s.url).sort()).toEqual([
      'https://one.example/rss',
      'https://two.example/rss',
    ]);
    // Each user's private feed gets a source of its own, the password sealed.
    const own = all.filter((s) => s.authLogin !== null);
    expect(own.map((s) => [s.url, s.authLogin]).sort()).toEqual([
      ['https://private.example/rss', 'boss'],
      ['https://private.example/rss', 'me'],
    ]);
    for (const s of own) expect(s.authPassword).toMatch(/^v1\./);
    expect(own.map((s) => testFeedCredentials().open(s)?.password).sort()).toEqual(['b', 'pä:ss']);
    const spread = Date.now() + 31 * 60_000;
    for (const s of sources) expect(s.nextFetchAt.getTime()).toBeLessThan(spread);
    const one = sources.find((s) => s.url === 'https://one.example/rss');
    // Titled by the first feed imported (the admin's); subscriptions keep each user's title.
    expect(one).toMatchObject({ title: 'Mine', siteUrl: 'https://one.example/' });

    const subs = await db.select().from(subscriptions);
    const patSubs = subs.filter((s) => s.userId === pat);
    expect(patSubs).toHaveLength(3);
    expect(patSubs.find((s) => s.feedSourceId === one?.id)).toMatchObject({
      title: 'One',
      categoryId: byTitle.get('World')?.id,
      sortOrder: 5,
      updateIntervalSeconds: 3600,
      purgeDays: 0,
      paused: false,
    });
    // TTRSS "updates disabled" (-1) is paused here.
    const two = sources.find((s) => s.url === 'https://two.example/rss');
    expect(patSubs.find((s) => s.feedSourceId === two?.id)).toMatchObject({
      updateIntervalSeconds: null,
      purgeDays: 7,
      paused: true,
    });
    // The admin's subscription shares the source, with its own title and a raised interval.
    expect(subs.find((s) => s.userId !== pat && s.feedSourceId === one?.id)).toMatchObject({
      feedSourceId: one?.id,
      title: 'Mine',
      updateIntervalSeconds: 15 * 60,
    });

    expect(report.tally('pat', 'feeds')).toEqual({ source: 6, imported: 3 });
    expect(
      report
        .skipped('pat')
        .filter((s) => s.item === 'feeds')
        .map((s) => [s.item, s.sourceId, s.reason]),
    ).toEqual([
      ['feeds', 2, 'same feed as 1'],
      ['feeds', 4, expect.stringContaining('not a url') as string],
      ['feeds', 7, expect.stringContaining('FEED_CRYPT_KEY') as string],
    ]);
    const notes = report.notes('pat').filter((n) => n.item === 'feeds');
    expect(notes).toEqual([
      { item: 'feeds', sourceId: 1, text: 'options not imported: hide_images' },
      { item: 'feeds', sourceId: 5, text: 'options not imported: include_in_digest off' },
    ]);
    expect(report.notes('admin')).toContainEqual(
      expect.objectContaining({ text: 'update interval 5 min changed to 15 min' }),
    );
  });

  it('imports preferences with an equivalent, noting the rest', async () => {
    const report = await run();
    const pat = (await userNamed('pat'))?.id ?? 0;
    const prefs = await db.select().from(userPrefs).where(eq(userPrefs.userId, pat));
    expect(Object.fromEntries(prefs.map((p) => [p.key, p.value]))).toEqual({
      freshMaxAgeHours: 48,
      layout: 'combined',
      hideReadFeeds: true,
      language: 'en',
      timeZone: 'Asia/Kolkata',
      digestFrequency: 'daily',
      // TTRSS's 06:45 UTC is 12:15 in Kolkata.
      digestHour: 12,
      digestMarkRead: true,
    });
    expect(report.tally('pat', 'preferences')).toEqual({ source: 9, imported: 8 });
    expect(report.skipped('pat')).toContainEqual(
      expect.objectContaining({ reason: '_DEFAULT_VIEW_MODE = "marked" has no equivalent value' }),
    );
    expect(report.skipped('admin')).toContainEqual(
      expect.objectContaining({ reason: 'USER_LANGUAGE = "tlh_KL" has no equivalent value' }),
    );
    expect(report.notes('pat')).toContainEqual(
      expect.objectContaining({
        item: 'preferences',
        text: 'digest time 06:45 UTC imported as 12:00 Asia/Kolkata',
      }),
    );
    // Digests on in the user's row come at TTRSS's default time, midnight UTC.
    const admin = (await userNamed('Admin'))?.id ?? 0;
    const adminPrefs = await db.select().from(userPrefs).where(eq(userPrefs.userId, admin));
    expect(Object.fromEntries(adminPrefs.map((p) => [p.key, p.value]))).toEqual({
      digestFrequency: 'daily',
      digestHour: 0,
    });
  });

  it.each(['', 'auto'])(
    'leaves a language never chosen ("%s") unset, unreported',
    async (value) => {
      await sourceDb.pool.query(
        "UPDATE ttrss_user_prefs2 SET value = $1 WHERE pref_name = 'USER_LANGUAGE' AND owner_uid = 1",
        [value],
      );
      try {
        const report = await run();
        expect(report.skipped('admin')).not.toContainEqual(
          expect.objectContaining({ reason: expect.stringContaining('USER_LANGUAGE') as string }),
        );
      } finally {
        await sourceDb.pool.query(
          "UPDATE ttrss_user_prefs2 SET value = 'tlh_KL' WHERE pref_name = 'USER_LANGUAGE' AND owner_uid = 1",
        );
      }
    },
  );

  it('re-runs onto the rows it imported, applying source changes', async () => {
    await run();
    const count = async () => ({
      users: (await db.select().from(users)).length,
      categories: (await db.select().from(categories)).length,
      subscriptions: (await db.select().from(subscriptions)).length,
      sources: (await db.select().from(feedSources)).length,
    });
    const before = await count();
    await sourceDb.pool.query(
      "UPDATE ttrss_feed_categories SET title = 'Technology' WHERE id = 30",
    );
    await sourceDb.pool.query('UPDATE ttrss_feeds SET cat_id = 30 WHERE id = 5');
    // A fetch here followed a permanent redirect, moving the source's URL.
    await db
      .update(feedSources)
      .set({ url: 'https://two.example/feed' })
      .where(eq(feedSources.url, 'https://two.example/rss'));
    try {
      const report = await run();
      expect(report.reconciled).toBe(true);
      expect(report.notes('pat').some((n) => n.text.includes('temporary password'))).toBe(false);
      expect(await count()).toEqual(before);
      const tech = (await db.select().from(categories)).find((c) => c.title === 'Technology');
      const two = (await db.select().from(feedSources)).find((s) => s.url.includes('two'));
      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.feedSourceId, two?.id ?? 0));
      expect(two?.url).toBe('https://two.example/feed');
      expect(sub?.categoryId).toBe(tech?.id);
    } finally {
      await sourceDb.pool.query("UPDATE ttrss_feed_categories SET title = 'Tech' WHERE id = 30");
      await sourceDb.pool.query('UPDATE ttrss_feeds SET cat_id = NULL WHERE id = 5');
    }
  });

  it('reports the same counts in a dry run, writing nothing', async () => {
    const dry = await run({ dryRun: true });
    expect(await db.select().from(users)).toHaveLength(1);
    expect(await db.select().from(subscriptions)).toEqual([]);
    expect(dry.notes('pat')).toContainEqual(
      expect.objectContaining({ text: 'would get a temporary password' }),
    );
    const real = await run();
    for (const item of ['users', 'categories', 'feeds', 'preferences'])
      expect(dry.tally('pat', item)).toEqual(real.tally('pat', item));
  });
});
