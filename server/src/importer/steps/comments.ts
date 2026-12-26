import { sql } from 'drizzle-orm';
import type { ImportStep } from '../importer.ts';
import { importedUsers } from './common.ts';
import { importedCommentsUrl, USER_ENTRIES } from './entries.ts';

const ITEM = 'comments links';
const BATCH = 1000;

interface SourceCommentsRow {
  /** `ttrss_user_entries.int_id`, as the import map knows a user's article. */
  id: number;
  comments: string;
}

/**
 * Adds the comments links of TTRSS's articles to the entries imported from them that have none,
 * for imports made before links were. Changes nothing else, and no archived article.
 */
export const commentsStep: ImportStep = {
  name: ITEM,
  async run(context) {
    const { source, map, report, write, users } = context;
    const imported = await importedUsers(context);
    for (const { id, login } of users)
      if (!imported.some((user) => user.source.id === id))
        report.skip(login, ITEM, 0, 'the user was not imported');
    for (const { source: user, userId } of imported) {
      const { login } = user;
      let unusable = 0;
      let gone = 0;
      for await (const rows of source.batches<SourceCommentsRow>(
        (after, limit) => `
          SELECT ue.int_id AS id, e.comments
          FROM ttrss_user_entries ue JOIN ttrss_entries e ON e.id = ue.ref_id
          WHERE ue.owner_uid = $1 AND e.comments <> '' AND ue.int_id > ${after}
          ORDER BY ue.int_id LIMIT ${limit}`,
        [user.id],
        BATCH,
      )) {
        const links = rows.flatMap((row) => {
          const url = importedCommentsUrl(row.comments);
          return url ? [{ id: row.id, url }] : [];
        });
        unusable += rows.length - links.length;
        const targets = await map.targets(
          USER_ENTRIES,
          links.map((link) => link.id),
        );
        const mapped = links.flatMap(({ id, url }) => {
          const target = targets.get(id);
          return target === undefined ? [] : [{ target, url }];
        });
        // Both see the entries as they were, so rows of one entry (merged copies) all count.
        const held = await write(async (tx) => {
          const result = await tx.execute<{ n: number }>(sql`
            WITH given AS (
              SELECT ue.entry_id, n.url
              FROM unnest(${sql.param(mapped.map((m) => m.target))}::bigint[],
                ${sql.param(mapped.map((m) => m.url))}::text[]) AS n(id, url)
              JOIN user_entries ue ON ue.id = n.id AND ue.user_id = ${userId}
            ), filled AS (
              UPDATE entries e SET comments_url = given.url
              FROM given WHERE e.id = given.entry_id AND e.comments_url IS NULL
            )
            SELECT count(*)::int AS n FROM given`);
          return result.rows[0]?.n ?? 0;
        });
        gone += links.length - held;
        report.count(login, ITEM, { source: rows.length, imported: held });
      }
      report.skip(login, ITEM, 0, 'cut short by TTRSS, or not a web address', unusable);
      report.skip(login, ITEM, 0, 'its article was not imported, or is no longer here', gone);
    }
  },
};
