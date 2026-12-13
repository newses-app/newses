# 0107. Generated feeds: one secret address per stream

- Status: Accepted
- Date: 2026-12-13

## Context
TTRSS turns any feed, category, label, or special feed into an RSS feed at a secret address, and users follow those addresses in other readers. Newses had only the published feed (ADR 0040), so the TTRSS import dropped those keys and their addresses stopped working at cut-over. The feature waited in Later.

## Decision
- A Generated feeds phase takes the feature from Later.
- `access_keys` holds a `stream` key per user and stream beside the `published` key: one target column of `subscription_id`, `category_id`, `label_id` (deleted with their target), or `special` (`all`, `fresh`, `starred`, `recentlyRead`, `uncategorized`). A key exists only once the user asks for the stream's address, and each is regenerated or stopped on its own, or all at once.
- `/public/feeds/<key>` serves both kinds; the key decides. Generated feeds take `q`, `view=unread`, and `limit` (at most 200), as TTRSS's did.
- Entries of feed sources with credentials are left out, and subscriptions with credentials get no key, so an address never bypasses a feed's login.
- `/public.php?op=rss&key=…` redirects for any TTRSS feed id, carrying `q`, `view-mode=unread`, and `limit`; the import keeps the keys of feeds, categories, labels, and specials it imported.
- API 1.20 adds `/generated-feeds`; the apps offer "Show as feed" against it.

## Consequences
- A leaked address exposes one stream, not every stream of the user.
- Generated feeds of Starred or a label can include kept entries of feeds the user left.
- A database leak exposes stream keys too, which open only those streams.
