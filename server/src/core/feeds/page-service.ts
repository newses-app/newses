import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { plainTextToHtml } from '../entries/text.ts';
import {
  MAX_NOTE_LENGTH,
  MAX_PAGE_TEXT_LENGTH,
  MAX_PAGE_TITLE_LENGTH,
  MAX_PAGE_URL_LENGTH,
} from '@newses/shared';
import { assertMaxLength, DomainError } from '../errors.ts';
import type { Logger, Realtime } from '../ports.ts';
import type { UserRateLimiter } from '../rate-limit.ts';
import { type Article, fetchPage, readArticle } from './fulltext.ts';
import type { Fetcher } from './http.ts';
import { sha256 } from './ingest.ts';
import { pageGuid, pagesSourceId } from './pages.ts';
import { sanitizeContent, sanitizeTitle } from './sanitize.ts';
import { hostOf, normalizePageUrl } from './url.ts';

export interface PublishPageInput {
  url: string;
  title?: string | null | undefined;
  /** Plain text. */
  text?: string | null | undefined;
}

export interface SavePageInput {
  url: string;
  title?: string | null | undefined;
  /** Plain text; becomes the user's note on the page. */
  note?: string | null | undefined;
  /** Publishes it too. */
  publish?: boolean | undefined;
}

export interface PageDeps {
  db: Db;
  /** Polite: within the per-host limits and host pauses. */
  fetcher: Fetcher;
  realtime: Realtime;
  logger: Logger;
  /** Rate limits reading pages for users; past the limit, pages are added without being read. */
  limits: UserRateLimiter;
}

interface Stored extends Record<string, unknown> {
  title: string | null;
  content: string | null;
  author: string | null;
  lang: string | null;
}

/** How a page joins the user's entries. */
interface Placement {
  /** Saved to read later, unread; else read. */
  save: boolean;
  publish: boolean;
  /** Plain text; replaces the user's note. */
  note: string | null;
}

/**
 * Pages from outside the user's feeds, saved to read later or published to the published feed.
 * Each is the user's own entry in the pages source (see `pages.ts`), with no subscription.
 */
export class PageService {
  readonly #deps: PageDeps;

  constructor(deps: PageDeps) {
    this.#deps = deps;
  }

  /**
   * Publishes a page, or updates and republishes the user's page at that address; returns the
   * user entry's id. What is given replaces what was stored; a missing title or text is read
   * from the page, else kept. A page that cannot be read is published all the same, titled with
   * its address.
   */
  async publish(userId: number, input: PublishPageInput): Promise<number> {
    assertMaxLength(input.text, MAX_PAGE_TEXT_LENGTH, "A page's text");
    return this.#add(userId, input.url, input.title, input.text, {
      save: false,
      publish: true,
      note: null,
    });
  }

  /**
   * Saves a page to read later, unread, or updates the user's page at that address, saves it
   * again, and brings it back unread; returns the user entry's id. The title, unless given, and
   * the text are read from the page, else kept. A page that cannot be read is saved all the same,
   * titled with its address. A note replaces the user's note on it; `publish` publishes it too.
   */
  async save(userId: number, input: SavePageInput): Promise<number> {
    assertMaxLength(input.note, MAX_NOTE_LENGTH, 'A note');
    return this.#add(userId, input.url, input.title, null, {
      save: true,
      publish: input.publish ?? false,
      note: input.note?.trim() || null,
    });
  }

  async #add(
    userId: number,
    rawUrl: string,
    rawTitle: string | null | undefined,
    rawText: string | null | undefined,
    placement: Placement,
  ): Promise<number> {
    const { db, realtime } = this.#deps;
    assertMaxLength(rawUrl, MAX_PAGE_URL_LENGTH, "A page's address");
    assertMaxLength(rawTitle, MAX_PAGE_TITLE_LENGTH, "A page's title");
    const url = normalizePageUrl(rawUrl);
    const title = sanitizeTitle(rawTitle ?? null);
    const text = rawText ? plainTextToHtml(rawText) : null;
    const content = text ? sanitizeContent(text, url) || null : null;
    const guid = pageGuid(userId, url);
    // Saving keeps what is stored (text the user published, say) and reads only what is missing.
    const kept = placement.save ? await this.#stored(db, guid) : undefined;
    const missing =
      (title ?? kept?.title ?? null) === null || (content ?? kept?.content ?? null) === null;
    const read =
      missing && (await this.#deps.limits.tryTake(userId, 'page')) ? await this.#read(url) : null;

    const id = await db.transaction(async (tx) => {
      const sourceId = await pagesSourceId(tx);
      const stored = await this.#stored(tx, guid, sourceId);
      const first = placement.save ? stored : read;
      const then = placement.save ? read : stored;
      const page = {
        title: title ?? first?.title ?? then?.title ?? url,
        content: content ?? first?.content ?? then?.content ?? null,
        author: first?.author ?? then?.author ?? null,
        lang: first?.lang ?? then?.lang ?? null,
      };
      const hash = sha256(`${page.title}\n${url}\n${page.content ?? ''}`);
      // Bumping last_seen_at keeps a purge running meanwhile from deleting the entry.
      const entry = await tx.execute<{ id: string }>(sql`
        INSERT INTO entries (feed_source_id, guid, link, title, author, content, content_hash, lang,
          published_at, fetched_at, last_seen_at)
        VALUES (${sourceId}, ${guid}, ${url}, ${page.title}, ${page.author}, ${page.content},
          ${hash}, ${page.lang}, now(), now(), now())
        ON CONFLICT (feed_source_id, guid) DO UPDATE SET
          title = excluded.title, author = excluded.author, content = excluded.content,
          content_hash = excluded.content_hash, lang = excluded.lang,
          published_at = now(), last_seen_at = now()
        RETURNING id`);
      const entryId = entry.rows[0]?.id;
      if (entryId === undefined) throw new Error('Page insert returned no row');
      const userEntry = await tx.execute<{ id: string }>(
        placement.save
          ? sql`
            INSERT INTO user_entries (user_id, entry_id, sort_at, unread, published, saved, note)
            VALUES (${userId}, ${entryId}, now(), true, ${placement.publish}, true, ${placement.note})
            ON CONFLICT (user_id, entry_id) DO UPDATE SET saved = true, unread = true,
              read_at = NULL, sort_at = now(),
              published = user_entries.published OR excluded.published,
              note = coalesce(excluded.note, user_entries.note)
            RETURNING id`
          : sql`
            INSERT INTO user_entries (user_id, entry_id, sort_at, unread, read_at, published)
            VALUES (${userId}, ${entryId}, now(), false, now(), true)
            ON CONFLICT (user_id, entry_id) DO UPDATE SET published = true, sort_at = now()
            RETURNING id`,
      );
      const userEntryId = userEntry.rows[0]?.id;
      if (userEntryId === undefined) throw new Error('Page user entry insert returned no row');
      return Number(userEntryId);
    });
    await realtime.publish(userId, { type: 'counters' });
    return id;
  }

  /** The user's page as stored, if any. */
  async #stored(
    executor: Pick<Db, 'execute'>,
    guid: string,
    sourceId?: number,
  ): Promise<Stored | undefined> {
    const source = sourceId ?? (await pagesSourceId(executor));
    const result = await executor.execute<Stored>(sql`
      SELECT title, content, author, lang FROM entries
      WHERE feed_source_id = ${source} AND guid = ${guid}`);
    return result.rows[0];
  }

  /** The page's article, or null when it cannot be fetched or read; adding the page goes ahead. */
  async #read(url: string): Promise<Article | null> {
    const { logger } = this.#deps;
    try {
      const page = await fetchPage(this.#deps, url, 'page');
      return readArticle(page.html, page.url);
    } catch (err) {
      // Page URLs reach the logs only at debug.
      if (!(err instanceof DomainError)) logger.warn({ host: hostOf(url), err }, 'Page not read');
      logger.debug({ url, err: err instanceof Error ? err.message : err }, 'Page not read');
      return null;
    }
  }
}
