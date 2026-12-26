import { randomBytes } from 'node:crypto';
import type { GeneratedFeed, GeneratedFeedStream, Stream } from '@newses/shared';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { accessKeys } from '../../db/schema.ts';
import { DomainError } from '../errors.ts';

/** What an access key opens: the published feed, or a generated feed of one stream. */
export type AccessKeyPurpose = 'published' | 'stream';

/** What a key resolves to: its owner, and for a generated feed its stream. */
export type ResolvedKey =
  | { userId: number; purpose: 'published' }
  | { userId: number; purpose: 'stream'; stream: Stream; title: string | null };

const newKey = () => randomBytes(32).toString('base64url');

/** `access_keys` target columns of a generated feed's stream; Uncategorised is a special. */
interface Target {
  subscriptionId: number | null;
  categoryId: number | null;
  labelId: number | null;
  special: string | null;
}

function toTarget(stream: GeneratedFeedStream): Target {
  return {
    subscriptionId: stream.subscriptionId ?? null,
    categoryId: stream.categoryId || null,
    labelId: stream.labelId ?? null,
    special: stream.categoryId === 0 ? 'uncategorized' : (stream.special ?? null),
  };
}

/** The stream of a `stream` key's target columns; null for a row no stream matches. */
export function targetStream(target: Target): GeneratedFeedStream | null {
  if (target.subscriptionId !== null) return { subscriptionId: target.subscriptionId };
  if (target.categoryId !== null) return { categoryId: target.categoryId };
  if (target.labelId !== null) return { labelId: target.labelId };
  switch (target.special) {
    case 'uncategorized':
      return { categoryId: 0 };
    case 'all':
    case 'fresh':
    case 'starred':
    case 'recentlyRead':
      return { special: target.special };
    default:
      return null;
  }
}

interface FeedRow extends Record<string, unknown> {
  id: number;
  key: string;
  subscription_id: number | null;
  category_id: number | null;
  label_id: number | null;
  special: string | null;
  title: string | null;
  created_at: string;
}

/**
 * Secret keys for public URLs: one per user for the published feed, created on first use, and
 * one per stream for generated feeds, created when the user asks for the stream's feed.
 */
export class AccessKeyService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** The published feed's key. */
  async get(userId: number, purpose: 'published'): Promise<string> {
    await this.#db
      .insert(accessKeys)
      .values({ userId, purpose, key: newKey() })
      .onConflictDoNothing();
    const [row] = await this.#db
      .select({ key: accessKeys.key })
      .from(accessKeys)
      .where(and(eq(accessKeys.userId, userId), eq(accessKeys.purpose, purpose)));
    if (!row) throw new Error('Access key insert returned no row');
    return row.key;
  }

  /** Replaces the published feed's key, so URLs with the old one stop working. */
  async regenerate(userId: number, purpose: 'published'): Promise<string> {
    const key = newKey();
    const [row] = await this.#db
      .update(accessKeys)
      .set({ key, createdAt: sql`now()` })
      .where(and(eq(accessKeys.userId, userId), eq(accessKeys.purpose, purpose)))
      .returning({ key: accessKeys.key });
    if (row) return row.key;
    await this.#db.insert(accessKeys).values({ userId, purpose, key }).onConflictDoNothing();
    return this.get(userId, purpose);
  }

  /**
   * The owner of `key`, unless they are disabled, and what it opens. An untitled feed's title is
   * null, not its address: anyone with the key reads it.
   */
  async resolve(key: string): Promise<ResolvedKey | null> {
    const result = await this.#db.execute<FeedRow & { user_id: number; purpose: string }>(sql`
      ${this.#feedSelect(sql`k.key = ${key} AND u.disabled_at IS NULL`, true)}`);
    const row = result.rows[0];
    if (!row) return null;
    if (row.purpose === 'published') return { userId: row.user_id, purpose: 'published' };
    const feed = row.purpose === 'stream' ? toFeed(row) : null;
    return (
      feed && { userId: row.user_id, purpose: 'stream', stream: feed.stream, title: feed.title }
    );
  }

  /** The user's generated feeds, by kind and name. */
  async list(userId: number): Promise<GeneratedFeed[]> {
    const result = await this.#db.execute<FeedRow>(sql`
      ${this.#feedSelect(sql`k.user_id = ${userId}`)}
      ORDER BY (k.special IS NULL), k.special, (k.label_id IS NOT NULL),
        lower(coalesce(s.title, fs.title, c.title, l.caption, '')), k.id`);
    return result.rows.map(toFeed);
  }

  /**
   * The generated feed of `stream`, created on first use. Refuses streams that are not the
   * user's, and subscriptions read with credentials, whose entries generated feeds leave out.
   */
  async getForStream(userId: number, stream: GeneratedFeedStream): Promise<GeneratedFeed> {
    await this.#checkTarget(userId, stream);
    const target = toTarget(stream);
    await this.#db
      .insert(accessKeys)
      .values({ userId, purpose: 'stream', key: newKey(), ...target })
      .onConflictDoNothing();
    const feed = await this.#find(
      sql`k.user_id = ${userId} AND k.purpose = 'stream'
        AND k.subscription_id IS NOT DISTINCT FROM ${target.subscriptionId}::integer
        AND k.category_id IS NOT DISTINCT FROM ${target.categoryId}::integer
        AND k.label_id IS NOT DISTINCT FROM ${target.labelId}::integer
        AND k.special IS NOT DISTINCT FROM ${target.special}::text`,
    );
    if (!feed) throw new Error('Access key insert returned no row');
    return feed;
  }

  /** Gives a generated feed a new key, so URLs with the old one stop working. */
  async regenerateFeed(userId: number, id: number): Promise<GeneratedFeed> {
    const updated = await this.#db
      .update(accessKeys)
      .set({ key: newKey(), createdAt: sql`now()` })
      .where(
        and(eq(accessKeys.id, id), eq(accessKeys.userId, userId), eq(accessKeys.purpose, 'stream')),
      )
      .returning({ id: accessKeys.id });
    const feed = updated.length > 0 ? await this.#find(sql`k.id = ${id}`) : null;
    if (!feed) throw new DomainError('not_found', 'Generated feed not found');
    return feed;
  }

  /** Stops a generated feed: its URL answers 404. */
  async removeFeed(userId: number, id: number): Promise<void> {
    const removed = await this.#db
      .delete(accessKeys)
      .where(
        and(eq(accessKeys.id, id), eq(accessKeys.userId, userId), eq(accessKeys.purpose, 'stream')),
      )
      .returning({ id: accessKeys.id });
    if (removed.length === 0) throw new DomainError('not_found', 'Generated feed not found');
  }

  /** Stops all the user's generated feeds; the published feed keeps its key. */
  async removeAllFeeds(userId: number): Promise<number> {
    const removed = await this.#db
      .delete(accessKeys)
      .where(and(eq(accessKeys.userId, userId), eq(accessKeys.purpose, 'stream')))
      .returning({ id: accessKeys.id });
    return removed.length;
  }

  async #checkTarget(userId: number, stream: GeneratedFeedStream): Promise<void> {
    const { subscriptionId, categoryId, labelId } = stream;
    if (subscriptionId !== undefined) {
      const result = await this.#db.execute<{ credentialed: boolean }>(sql`
        SELECT fs.auth_login IS NOT NULL AS credentialed FROM subscriptions s
        JOIN feed_sources fs ON fs.id = s.feed_source_id
        WHERE s.id = ${subscriptionId} AND s.user_id = ${userId}`);
      const row = result.rows[0];
      if (!row) throw new DomainError('not_found', 'Subscription not found');
      if (row.credentialed)
        throw new DomainError(
          'invalid_input',
          'Feeds read with a login cannot have a generated feed',
          { reason: 'generated_feed_credentials' },
        );
    } else if (categoryId) {
      const result = await this.#db.execute(
        sql`SELECT 1 FROM categories WHERE id = ${categoryId} AND user_id = ${userId}`,
      );
      if (result.rows.length === 0) throw new DomainError('not_found', 'Category not found');
    } else if (labelId !== undefined) {
      const result = await this.#db.execute(
        sql`SELECT 1 FROM labels WHERE id = ${labelId} AND user_id = ${userId}`,
      );
      if (result.rows.length === 0) throw new DomainError('not_found', 'Label not found');
    }
  }

  /** Generated feeds' rows; `anyPurpose` includes published keys too, and the owner. */
  #feedSelect(where: SQL, anyPurpose = false) {
    return sql`
      SELECT k.id, k.key, k.subscription_id, k.category_id, k.label_id, k.special,
        k.user_id, k.purpose,
        coalesce(s.title, fs.title, ${anyPurpose ? sql`` : sql`fs.url,`} c.title, l.caption) AS title,
        to_char(k.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
      FROM access_keys k
      JOIN users u ON u.id = k.user_id
      LEFT JOIN subscriptions s ON s.id = k.subscription_id
      LEFT JOIN feed_sources fs ON fs.id = s.feed_source_id
      LEFT JOIN categories c ON c.id = k.category_id
      LEFT JOIN labels l ON l.id = k.label_id
      WHERE ${anyPurpose ? sql`TRUE` : sql`k.purpose = 'stream'`} AND ${where}`;
  }

  async #find(where: SQL): Promise<GeneratedFeed | null> {
    const result = await this.#db.execute<FeedRow>(this.#feedSelect(where));
    const row = result.rows[0];
    return row ? toFeed(row) : null;
  }
}

function toFeed(row: FeedRow): GeneratedFeed {
  const stream = targetStream({
    subscriptionId: row.subscription_id,
    categoryId: row.category_id,
    labelId: row.label_id,
    special: row.special,
  });
  if (!stream) throw new Error(`Generated feed ${String(row.id)} has no stream`);
  return { id: row.id, key: row.key, stream, title: row.title, createdAt: row.created_at };
}

/**
 * Sets the key of `stream`'s generated feed, for imports that keep a feed's address; false when
 * another feed holds the key.
 */
export async function importGeneratedFeedKey(
  tx: Pick<Db, 'execute'>,
  userId: number,
  stream: GeneratedFeedStream,
  key: string,
): Promise<boolean> {
  const t = toTarget(stream);
  const taken = await tx.execute(sql`
    SELECT 1 FROM access_keys WHERE key = ${key} AND NOT (user_id = ${userId}
      AND purpose = 'stream'
      AND subscription_id IS NOT DISTINCT FROM ${t.subscriptionId}::integer
      AND category_id IS NOT DISTINCT FROM ${t.categoryId}::integer
      AND label_id IS NOT DISTINCT FROM ${t.labelId}::integer
      AND special IS NOT DISTINCT FROM ${t.special}::text)`);
  if (taken.rows.length > 0) return false;
  await tx.execute(sql`
    INSERT INTO access_keys (user_id, purpose, key, subscription_id, category_id, label_id, special)
    VALUES (${userId}, 'stream', ${key}, ${t.subscriptionId}, ${t.categoryId}, ${t.labelId}, ${t.special})
    ON CONFLICT (user_id, purpose, subscription_id, category_id, label_id, special)
      DO UPDATE SET key = EXCLUDED.key`);
  return true;
}
