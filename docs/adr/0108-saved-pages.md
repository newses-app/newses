# 0108. Saved pages: private read-later pages under Saved

- Status: Accepted
- Date: 2026-12-13

## Context
Pages from outside the feeds could only be published (0066), which made them public in the published feed, read at once, and purged once unpublished. Users want to keep an article they find elsewhere to read later, privately, as read-later services do. The only way into the app was Publish a page in Settings → Sharing, so nobody found it in the web or desktop app.

## Decision
- A Saved pages phase. Pages stay one entry per user and address in the pages source (0065). A new `user_entries.saved` flag marks the pages a user saved. It is set only on pages and counts as kept.
- `POST /pages` (API 1.21) saves a page unread, reading its title and article as publishing does, with an optional note and `publish`. Saving the same address again keeps what is stored, so text typed when publishing survives, and brings the page back unread at the top.
- `saved` is a flag of `PATCH /entries`, refused (`400`) on entries that are not pages. The special feed `saved` lists saved pages with an unread count; search takes `saved:`.
- The apps offer Save in the drawer's Add menu (with Subscribe and Publish), a `/save` address and bookmarklet, the share dialog for share sheets and pasted or dropped links, and "Remove from Saved", which clears the flag and marks the page read. Against older servers they offer none of these.

## Consequences
- Saved pages are kept (images too) until removed; then they leave Saved and Kept at once, and purge deletes them by age.
- TTRSS and Google Reader clients see saved pages only in All articles and in TTRSS's Archived articles (Kept). Saved has no generated feed.
- Saving a page whose article is in a subscribed feed adds a separate page, as publishing does.
