# 0103. Score order, and titles sorted in ICU's root collation

- Status: Accepted
- Date: 2026-11-29

## Context
Title order used the database's default collation, which comes from the platform: `postgres:18-alpine` (musl) sorts accented titles after `z`, and RDS (glibc) may not, while offline lists compared UTF-16 code units. Readers moving from TTRSS also sort by score, which waited in Later.

## Decision
- A Reading order phase takes score sorting from Later.
- Headline lists and the `sortOrder` preference take `score` (API 1.18): highest score first, then as `newest` (reading time in Recently read), then id. The cursor carries the time beside the score and id; a cursor of another order is refused.
- Title order compares lower-cased titles `COLLATE "und-x-icu"`, ICU's root collation, which every PostgreSQL build with ICU has; offline lists compare with `Intl.Collator('en')`, the same collation, as `und` would resolve to the browser's language.
- Neither order gets an index: a page sorts the stream's entries, as title order already did.

## Consequences
- Titles sort the same on Docker, RDS, and offline, accents beside their letters; the order is not tailored to the reader's language.
- The apps offer By score only against API 1.18 or later.
- Score and title order of a large stream cost a sort per page.
