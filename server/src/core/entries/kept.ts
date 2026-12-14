import { sql } from 'drizzle-orm';

/** User entries (`ue`) that purge and unsubscribe never delete. */
export const KEPT_ENTRY = sql`(ue.starred OR ue.published OR ue.saved OR ue.note IS NOT NULL
  OR ue.share_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM entry_labels el WHERE el.user_entry_id = ue.id))`;

/**
 * Ids of entries some user keeps, as KEPT_ENTRY says, in a form the kept-entry indexes serve; a
 * parenthesised subquery.
 */
export const KEPT_ENTRY_IDS = sql`(SELECT ue.entry_id FROM user_entries ue
  WHERE ue.starred OR ue.published OR ue.saved OR ue.note IS NOT NULL OR ue.share_id IS NOT NULL
  UNION SELECT ue.entry_id FROM entry_labels el JOIN user_entries ue ON ue.id = el.user_entry_id)`;
