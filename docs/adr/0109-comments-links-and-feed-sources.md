# 0109. Comments links on entries, and a feed's site as its public source

- Status: Accepted
- Date: 2026-12-26

## Context
Feeds of link sites (Hacker News, Lobsters) give each article the address of its discussion, which Newses dropped, so neither its readers nor sites built on the published feed could link to it. The published feed did not say which feed an article came from either. RSS defines `<source url>` as the feed's own address, which can hold a private token; untitled feeds already showed theirs on share pages.

## Decision
- `entries.comments_url` stores the link from RSS `comments`, or Atom's `replies` link to an HTML page. The newest link given wins, and one no longer given stays.
- It is outside the content hash: gaining a link is not an update of the article, and offline clients keep the text they stored. A trigger still passes it on through sync. The archive gains the column too.
- `commentsUrl` is on entries and archived entries (API 1.22), plugin events (plugin API 0.1.6), TTRSS's `comments_link`, and `<comments>` in published and generated feeds. The apps, share pages, and emails show it unless it is the article's own link.
- `<source>` in those feeds has the feed's name and its site's address, without login, query, or fragment; never the feed's address. Public pages and emails never name a feed by its address.
- `import-ttrss --comments-only` adds links to articles imported before, and changes nothing else.

## Consequences
- Entries already stored get their link when their feed next changes and still lists them.
- `<source url>` departs from RSS: a reader cannot subscribe to the original feed from it.
- Comment counts and feeds of comments are not read. Articles already in the archive keep no link.
