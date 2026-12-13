import { createHash } from 'node:crypto';
import { type GeneratedFeedStream, MAX_NOTE_LENGTH } from '@newses/shared';
import { sql } from 'drizzle-orm';
import { importGeneratedFeedKey } from '../../core/entries/access-keys.ts';
import { accessKeys } from '../../db/schema.ts';
import type { ImportContext, ImportStep } from '../importer.ts';
import { importedUsers } from './common.ts';
import { CATEGORIES } from './categories.ts';
import { USER_ENTRIES } from './entries.ts';
import { FEEDS } from './feeds.ts';
import { LABELS } from './labels.ts';

/** A UUID derived from `seed`, so a replaced share link stays the same across re-runs. */
export function stableUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex');
  const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Keys usable in `/public/feeds/<key>` as they are. */
const KEY = /^[A-Za-z0-9_-]{1,100}$/;
/** TTRSS's Published feed, whose key is the published feed's here. */
const PUBLISHED_FEED = -2;
/** TTRSS's special feeds a generated feed can follow here. */
const SPECIALS: Record<number, GeneratedFeedStream['special']> = {
  [-1]: 'starred',
  [-3]: 'fresh',
  [-4]: 'all',
  [-6]: 'recentlyRead',
};
/** TTRSS's feed id of label `n` is `LABEL_BASE - n`. */
const LABEL_BASE = -1025;

/** What a TTRSS access key's feed is: TTRSS's id of a feed, category, or label, or a special. */
type KeyTarget =
  | { kind: 'published' }
  | { kind: 'feed'; id: number }
  | { kind: 'category'; id: number }
  | { kind: 'label'; id: number }
  | { kind: 'stream'; stream: GeneratedFeedStream }
  | null;

export function keyTarget(feedId: string, isCat: boolean): KeyTarget {
  if (!/^-?\d+$/.test(feedId)) return null;
  const id = Number(feedId);
  if (isCat) {
    if (id === 0) return { kind: 'stream', stream: { categoryId: 0 } };
    return id > 0 ? { kind: 'category', id } : null;
  }
  if (id > 0) return { kind: 'feed', id };
  if (id === PUBLISHED_FEED) return { kind: 'published' };
  if (id <= LABEL_BASE) return { kind: 'label', id: LABEL_BASE - id };
  const special = SPECIALS[id];
  return special ? { kind: 'stream', stream: { special } } : null;
}

interface SourceNoteRow {
  id: number;
  note: string | null;
  uuid: string;
}

interface SourceKeyRow {
  id: number;
  access_key: string;
  feed_id: string;
  is_cat: boolean;
}

/**
 * Notes, share links, and the published feed's key. Share links keep their UUID, so old links
 * keep working through the legacy URL redirect; others get a new one. Re-runs replace notes and
 * share links on imported entries.
 */
export const sharingStep: ImportStep = {
  name: 'notes and sharing',
  async run(context) {
    const { source, map, report, write } = context;
    for (const { source: user, userId } of await importedUsers(context)) {
      const { login } = user;
      const rows = await source.query<SourceNoteRow>(
        `SELECT int_id AS id, note, uuid FROM ttrss_user_entries
         WHERE owner_uid = $1 AND (coalesce(note, '') <> '' OR uuid <> '') ORDER BY int_id`,
        [user.id],
      );
      const entryIds = await map.targets(
        USER_ENTRIES,
        rows.map((r) => r.id),
      );
      const notes = new Map<number, string>();
      const shares = new Map<number, string>();
      const seenShares = new Set<string>();
      for (const row of rows) {
        const userEntryId = entryIds.get(row.id);
        const note = row.note?.trim() ?? '';
        if (note) {
          report.count(login, 'notes', { source: 1 });
          if (userEntryId === undefined)
            report.skip(login, 'notes', row.id, 'its entry was not imported');
          else {
            if (note.length > MAX_NOTE_LENGTH)
              report.note(
                login,
                'notes',
                row.id,
                `shortened to ${String(MAX_NOTE_LENGTH)} characters`,
              );
            // Copies merged into one entry keep both notes.
            const current = notes.get(userEntryId);
            notes.set(
              userEntryId,
              (current ? `${current}\n\n${note}` : note).slice(0, MAX_NOTE_LENGTH),
            );
            report.count(login, 'notes', { imported: 1 });
          }
        }
        if (row.uuid) {
          report.count(login, 'share links', { source: 1 });
          if (userEntryId === undefined) {
            report.skip(login, 'share links', row.id, 'its entry was not imported');
            continue;
          }
          if (shares.has(userEntryId)) {
            report.skip(
              login,
              'share links',
              row.id,
              'its entry is already shared at another link',
            );
            continue;
          }
          let shareId = row.uuid.toLowerCase();
          if (!UUID.test(shareId) || seenShares.has(shareId)) {
            shareId = stableUuid(`ttrss share ${String(row.id)} ${row.uuid}`);
            report.note(
              login,
              'share links',
              row.id,
              'given a new link; the old one stops working',
            );
          }
          seenShares.add(shareId);
          shares.set(userEntryId, shareId);
          report.count(login, 'share links', { imported: 1 });
        }
      }

      const keys = await source.query<SourceKeyRow>(
        'SELECT id, access_key, feed_id, is_cat FROM ttrss_access_keys WHERE owner_uid = $1 ORDER BY id',
        [user.id],
      );
      report.count(login, 'access keys', { source: keys.length });
      let publishedKey: string | null = null;
      const targets = keys.map((key) => keyTarget(key.feed_id, key.is_cat));
      const sourceIds = (kind: 'feed' | 'category' | 'label') =>
        targets.flatMap((t) => (t?.kind === kind ? [t.id] : []));
      const [subscriptionIds, categoryIds, labelIds] = await Promise.all([
        map.targets(FEEDS, sourceIds('feed')),
        map.targets(CATEGORIES, sourceIds('category')),
        map.targets(LABELS, sourceIds('label')),
      ]);
      const credentialed = await credentialedSubscriptions(context, [...subscriptionIds.values()]);
      const feeds: { id: number; stream: GeneratedFeedStream; key: string }[] = [];
      for (const [index, key] of keys.entries()) {
        const target = targets[index] ?? null;
        const skip = (reason: string) => {
          report.skip(login, 'access keys', key.id, reason);
        };
        const what = `generated feed of ${key.is_cat ? 'category ' : ''}${key.feed_id}`;
        if (!target) {
          skip(`${what} is not supported`);
          continue;
        }
        if (!KEY.test(key.access_key)) {
          skip(
            target.kind === 'published'
              ? 'the published feed key has characters not allowed here; a new address is made on first use'
              : `the key of ${what} has characters not allowed here`,
          );
          continue;
        }
        if (target.kind === 'published') {
          publishedKey = key.access_key;
          report.count(login, 'access keys', { imported: 1 });
          continue;
        }
        let stream: GeneratedFeedStream;
        if (target.kind === 'stream') stream = target.stream;
        else {
          const mapped = { feed: subscriptionIds, category: categoryIds, label: labelIds }[
            target.kind
          ].get(target.id);
          if (mapped === undefined) {
            skip(`the ${target.kind} of ${what} was not imported`);
            continue;
          }
          if (target.kind === 'feed' && credentialed.has(mapped)) {
            skip(`${what} is of a feed read with a login, which generated feeds leave out`);
            continue;
          }
          stream =
            target.kind === 'feed'
              ? { subscriptionId: mapped }
              : target.kind === 'category'
                ? { categoryId: mapped }
                : { labelId: mapped };
        }
        feeds.push({ id: key.id, stream, key: key.access_key });
      }

      await write(async (tx) => {
        // Source wins: notes and links removed in TTRSS are removed here too.
        await tx.execute(sql`
          UPDATE user_entries ue SET note = NULL, share_id = NULL FROM import_map m
          WHERE m.source_table = ${USER_ENTRIES} AND m.user_id = ${userId} AND ue.id = m.target_id
            AND (ue.note IS NOT NULL OR ue.share_id IS NOT NULL)`);
        const ids = [...new Set([...notes.keys(), ...shares.keys()])];
        if (ids.length > 0)
          await tx.execute(sql`
            UPDATE user_entries ue SET note = v.note, share_id = v.share_id::uuid
            FROM unnest(${sql.param(ids)}::bigint[], ${sql.param(ids.map((id) => notes.get(id) ?? null))}::text[],
              ${sql.param(ids.map((id) => shares.get(id) ?? null))}::text[]) AS v(id, note, share_id)
            WHERE ue.id = v.id AND ue.user_id = ${userId}`);
        for (const feed of feeds) {
          if (await importGeneratedFeedKey(tx, userId, feed.stream, feed.key))
            report.count(login, 'access keys', { imported: 1 });
          else
            report.skip(login, 'access keys', feed.id, 'its key is in use for another feed here');
        }
        if (publishedKey)
          await tx
            .insert(accessKeys)
            .values({ userId, purpose: 'published', key: publishedKey })
            .onConflictDoUpdate({
              target: [
                accessKeys.userId,
                accessKeys.purpose,
                accessKeys.subscriptionId,
                accessKeys.categoryId,
                accessKeys.labelId,
                accessKeys.special,
              ],
              set: { key: publishedKey },
            });
      });
    }
  },
};

/** Those of `ids` (subscriptions) read with credentials. */
async function credentialedSubscriptions(
  { write }: ImportContext,
  ids: number[],
): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const result = await write((tx) =>
    tx.execute<{ id: number }>(sql`
      SELECT s.id FROM subscriptions s JOIN feed_sources fs ON fs.id = s.feed_source_id
      WHERE s.id = ANY(${sql.param(ids)}::int[]) AND fs.auth_login IS NOT NULL`),
  );
  return new Set(result.rows.map((row) => row.id));
}
