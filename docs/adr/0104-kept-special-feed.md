# 0104. Kept: a special feed of kept entries outside any subscription

- Status: Accepted
- Date: 2026-11-29

## Context
Unsubscribing, changing a feed's login, and the TTRSS import's archived feeds leave kept entries (starred, published, noted, labelled, or shared) with no subscription. They showed only in Starred, Published, labels, or search, and TTRSS clients' Archived articles (feed `0`) was always empty. The Archived feed waited in Later, and "Archived" would sit beside the Archive of past articles.

## Decision
- A Kept phase takes the feed from Later, named Kept.
- The special feed `kept` (API 1.19) lists the user's kept entries (`KEPT_ENTRY`) with no subscription, pages included, at every score. Entries there stop being kept before purge deletes them, so an entry unkept there leaves the list at once.
- It has no unread count, as Recently read, so the counters stay as they are.
- A partial index on `user_entries (user_id, sort_at DESC, id DESC) WHERE subscription_id IS NULL` serves it.
- TTRSS feed `0` lists it. The apps offer it against API 1.19 or later.

## Consequences
- Entries of feeds the user left stay readable where they are expected, in the apps and TTRSS clients.
- Offline lists apply the same condition to stored entries, which hold the flags it needs.
- Pages published from outside any feed show in Kept as well as Published.
