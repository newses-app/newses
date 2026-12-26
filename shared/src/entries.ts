import { z } from 'zod';
import { emailAddressSchema } from './auth.ts';
import { categorySchema, subscriptionSchema } from './feeds.ts';
import { labelSchema } from './labels.ts';
import {
  GENERATED_FEED_SPECIALS,
  MAX_CONTENTS_IDS,
  MAX_EMAIL_NOTE_LENGTH,
  MAX_EMAIL_RECIPIENTS,
  MAX_NOTE_LENGTH,
  MAX_PAGE_TEXT_LENGTH,
  MAX_PAGE_TITLE_LENGTH,
  MAX_PAGE_URL_LENGTH,
  MAX_SCORE,
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_ENTRY,
} from './limits.ts';
import { headlineOrderSchema, viewModeSchema } from './prefs.ts';
import { isTimeZone } from './time-zone.ts';

/**
 * `kept` (API 1.19): kept entries outside any subscription, of feeds left and pages. `saved`
 * (API 1.21): pages the user saved to read later.
 */
export const specialFeedSchema = z.enum([
  'all',
  'fresh',
  'starred',
  'published',
  'recentlyRead',
  'kept',
  'saved',
]);

/**
 * One of `subscriptionId`, `categoryId` (0 = uncategorised; includes subcategories), `labelId`,
 * `tag` (normalised), or `special`.
 */
export const streamSchema = z.object({
  subscriptionId: z.coerce.number().int().optional(),
  categoryId: z.coerce.number().int().optional(),
  labelId: z.coerce.number().int().optional(),
  tag: z.string().min(1).max(MAX_TAG_LENGTH).optional(),
  special: specialFeedSchema.optional(),
});

const singleStream = (stream: z.infer<typeof streamSchema>) =>
  [stream.subscriptionId, stream.categoryId, stream.labelId, stream.tag, stream.special].filter(
    (v) => v !== undefined,
  ).length <= 1;
const ONE_STREAM = {
  message: 'Give at most one of subscriptionId, categoryId, labelId, tag, special',
};

/** IANA time zone a search's dates are read in; UTC when omitted. Since API 1.13. */
export const searchTimeZoneSchema = z
  .string()
  .max(64)
  .refine(isTimeZone, { error: 'Unknown time zone' })
  .optional();

export const entryListQuerySchema = streamSchema
  .extend({
    view: viewModeSchema.default('all'),
    /** `relevance` requires `q`; it is the default when `q` is given. */
    order: z.enum([...headlineOrderSchema.options, 'relevance']).optional(),
    /**
     * Search: full-text over title, content, and the user's note, with operators (`title:`,
     * `author:`, `note:`, `tag:`, `label:`, `unread:`, `star:`, `pub:`, `@date`, `-` to negate)
     * filtering the stream; see `parseSearchQuery`. Operators since API 1.13.
     */
    q: z.string().trim().min(1).max(500).optional(),
    timeZone: searchTimeZoneSchema,
    cursor: z.string().max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    /** Include content and enclosures (combined layout). */
    content: z.stringbool().default(false),
  })
  .refine(singleStream, ONE_STREAM);

export const enclosureSchema = z.object({
  url: z.string(),
  mimeType: z.string().nullable(),
  length: z.number().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationSeconds: z.number().int().nullable(),
  /** An image enclosure's image proxy path, for users who proxy images. */
  proxy: z.string().optional(),
});

export const entrySchema = z.object({
  id: z.number().int(),
  /** Null once the feed has been unsubscribed and the entry kept (starred, published, saved, noted, labelled, or shared), and for pages. */
  subscriptionId: z.number().int().nullable(),
  feedTitle: z.string().nullable(),
  title: z.string().nullable(),
  link: z.string().nullable(),
  /** The page with the article's comments, when its feed gives one; absent before API 1.22. */
  commentsUrl: z.string().nullable().optional(),
  author: z.string().nullable(),
  /** Language tag of the article, when its feed gives one; absent before API 1.7. */
  lang: z.string().nullable().optional(),
  publishedAt: z.iso.datetime().nullable(),
  /** Headline sort time: publication time, else fetch time. */
  sortAt: z.iso.datetime(),
  unread: z.boolean(),
  starred: z.boolean(),
  published: z.boolean(),
  /** A page the user saved to read later; absent before API 1.21. */
  saved: z.boolean().optional(),
  /** The user's score; lists highlight entries above and hide entries below the user's thresholds. */
  score: z.number().int(),
  /** The user's plain-text note; null when there is none. */
  note: z.string().nullable(),
  /** Ids of the user's labels on the entry. */
  labels: z.array(z.number().int()),
  /** The user's tags on the entry, normalised and sorted. */
  tags: z.array(z.string()),
  /** Public share link id (`/public/share/<id>`); null when not shared. */
  shareId: z.uuid().nullable(),
  /** When the user last read the entry; null while unread. */
  readAt: z.iso.datetime().nullable(),
  /** Opaque; changes when the title, link, content, or extracted full text does. */
  contentVersion: z.string(),
  /** Plain-text start of the content. */
  excerpt: z.string().nullable(),
  /** Sanitised HTML; present on single entries and when requested in lists. */
  content: z.string().nullable().optional(),
  /** Readability extraction of the linked page, sanitised; present with content once extracted. */
  fullContent: z.string().nullable().optional(),
  enclosures: z.array(enclosureSchema).optional(),
});

export const entryListResponseSchema = z.object({
  entries: z.array(entrySchema),
  /** Pass back as `cursor` for the next page; null on the last page. */
  cursor: z.string().nullable(),
  /** The view applied; `adaptive` resolves to `unread` or `all`. */
  view: z.enum(['all', 'unread']),
});

const scoreSchema = z.number().int().min(-MAX_SCORE).max(MAX_SCORE);

/** `saved` (API 1.21) sets only on pages; it clears on any entry. */
const entryFlagsSchema = z
  .object({
    unread: z.boolean(),
    starred: z.boolean(),
    published: z.boolean(),
    saved: z.boolean(),
    score: scoreSchema,
  })
  .partial();

export const entryStateSchema = entryFlagsSchema.refine((s) => Object.keys(s).length > 0, {
  error: 'Set at least one flag',
});

/**
 * The values a client saw before changing them. A flag whose current value is neither this nor the
 * target was changed elsewhere since, so it is left as it is and reported.
 */
const expectSchema = entryFlagsSchema.optional();

export const entryStateRequestSchema = entryFlagsSchema
  .extend({ expect: expectSchema })
  .refine(
    (s) =>
      s.unread !== undefined ||
      s.starred !== undefined ||
      s.published !== undefined ||
      s.saved !== undefined ||
      s.score !== undefined,
    { error: 'Set at least one flag' },
  );

export const bulkEntryStateRequestSchema = z
  .object({
    ids: z.array(z.number().int()).min(1).max(1000),
    unread: z.boolean().optional(),
    starred: z.boolean().optional(),
    published: z.boolean().optional(),
    saved: z.boolean().optional(),
    score: scoreSchema.optional(),
    expect: expectSchema,
  })
  .refine(
    (s) =>
      s.unread !== undefined ||
      s.starred !== undefined ||
      s.published !== undefined ||
      s.saved !== undefined ||
      s.score !== undefined,
    { error: 'Set at least one flag' },
  );

/**
 * Null or blank text clears the note. With `expected` (the note the client saw), a note changed
 * elsewhere since is kept and the request answered `409 conflict`.
 */
export const entryNoteRequestSchema = z.object({
  note: z.string().max(MAX_NOTE_LENGTH).nullable(),
  expected: z.string().max(MAX_NOTE_LENGTH).nullable().optional(),
});

/** Replaces the entry's tags; they are normalised and blank ones dropped. */
export const entryTagsRequestSchema = z.object({
  tags: z.array(z.string().max(200)).max(MAX_TAGS_PER_ENTRY),
});

/** Adds and removes tags, keeping the others, so changes from several devices merge. */
export const entryTagsChangeSchema = z.object({
  add: z.array(z.string().max(200)).max(MAX_TAGS_PER_ENTRY).default([]),
  remove: z.array(z.string().max(200)).max(MAX_TAGS_PER_ENTRY).default([]),
});

/** A flag change refused because the entry changed elsewhere, with the entry's values now. */
export const stateConflictSchema = z.object({
  id: z.number().int(),
  current: z.object({
    unread: z.boolean(),
    starred: z.boolean(),
    published: z.boolean(),
    /** Absent before API 1.21. */
    saved: z.boolean().optional(),
    score: z.number().int(),
  }),
});

export const bulkEntryStateResponseSchema = z.object({
  updated: z.number().int(),
  /** Only when `expect` was given. */
  conflicts: z.array(stateConflictSchema).optional(),
});

export const shareResponseSchema = z.object({ shareId: z.uuid() });

/**
 * `POST /entries/:id/email` (API 1.14): mails the article from the server, with the sender's
 * confirmed address as `Reply-To`; `content` is the full article, `link` its excerpt and link.
 */
export const emailEntryRequestSchema = z.object({
  to: z.array(emailAddressSchema).min(1).max(MAX_EMAIL_RECIPIENTS),
  note: z.string().max(MAX_EMAIL_NOTE_LENGTH).optional(),
  include: z.enum(['content', 'link']).default('content'),
});

export type EmailEntryRequest = z.input<typeof emailEntryRequestSchema>;

/** The secret key in the user's published feed URL (`/public/feeds/<key>`). */
export const publishedFeedResponseSchema = z.object({ key: z.string() });

/**
 * What a generated feed (API 1.20) follows: exactly one of a subscription, a category (0 =
 * uncategorised; includes subcategories), a label, or a special feed.
 */
export const generatedFeedStreamSchema = z
  .object({
    subscriptionId: z.number().int().optional(),
    categoryId: z.number().int().optional(),
    labelId: z.number().int().optional(),
    special: z.enum(GENERATED_FEED_SPECIALS).optional(),
  })
  .refine(
    (s) =>
      [s.subscriptionId, s.categoryId, s.labelId, s.special].filter((v) => v !== undefined)
        .length === 1,
    { error: 'Give exactly one of subscriptionId, categoryId, labelId, special' },
  );

/**
 * A generated feed (API 1.20): `/public/feeds/<key>` serves the stream's newest entries as RSS,
 * leaving out those of feeds read with credentials. `title` is the subscription's, category's,
 * or label's name; null for special feeds and Uncategorised, which clients name themselves.
 */
export const generatedFeedSchema = z.object({
  id: z.number().int(),
  key: z.string(),
  stream: generatedFeedStreamSchema,
  title: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * A page from outside the user's feeds to publish. Text is plain text. A missing title or text
 * is taken from the page; publishing the same address again updates and republishes it.
 */
export const publishPageRequestSchema = z.object({
  url: z.string().trim().min(1).max(MAX_PAGE_URL_LENGTH),
  title: z.string().max(MAX_PAGE_TITLE_LENGTH).nullish(),
  text: z.string().max(MAX_PAGE_TEXT_LENGTH).nullish(),
});

/**
 * A page from outside the user's feeds to save to read later (API 1.21), unread; its title and
 * text are read from the page unless given. Saving the same address again updates it and brings
 * it back unread. `note` becomes the user's note on it; with `publish`, it is published too.
 */
export const savePageRequestSchema = z.object({
  url: z.string().trim().min(1).max(MAX_PAGE_URL_LENGTH),
  title: z.string().max(MAX_PAGE_TITLE_LENGTH).nullish(),
  note: z.string().max(MAX_NOTE_LENGTH).nullish(),
  publish: z.boolean().optional(),
});

export const tagCountSchema = z.object({ tag: z.string(), count: z.number().int() });

export const markReadRequestSchema = streamSchema
  .extend({
    /** Only entries older than this many days. */
    olderThanDays: z.number().int().min(1).max(3650).optional(),
    /** Only entries with an id up to this one, so entries that arrived since the view loaded stay unread. */
    maxId: z.number().int().optional(),
  })
  .refine(singleStream, ONE_STREAM);

export const updatedCountSchema = z.object({ updated: z.number().int() });

export const countersSchema = z.object({
  subscriptions: z.array(z.object({ id: z.number().int(), unread: z.number().int() })),
  /** Totals include subcategories; id 0 is uncategorised. */
  categories: z.array(z.object({ id: z.number().int(), unread: z.number().int() })),
  labels: z.array(z.object({ id: z.number().int(), unread: z.number().int() })),
  /** Unread counts of the special feeds. */
  special: z.object({
    all: z.number().int(),
    fresh: z.number().int(),
    starred: z.number().int(),
    published: z.number().int(),
    /** Absent before API 1.21. */
    saved: z.number().int().optional(),
  }),
});

export const syncQuerySchema = z.object({
  /** `next` from the previous response; omitted for a full sync. */
  since: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});

/** A sync token at the present: load current state from the lists, then follow changes from it. */
export const syncTokenResponseSchema = z.object({ next: z.string() });

export const syncResponseSchema = z.object({
  categories: z.array(categorySchema),
  subscriptions: z.array(subscriptionSchema),
  labels: z.array(labelSchema),
  /** Changed or new entries, without content. */
  entries: z.array(entrySchema),
  deleted: z.object({
    categories: z.array(z.number().int()),
    subscriptions: z.array(z.number().int()),
    labels: z.array(z.number().int()),
    entries: z.array(z.number().int()),
  }),
  /** Token for the next call. */
  next: z.string(),
  /** More changes are waiting; call again with `next` straight away. */
  more: z.boolean(),
});

export type SpecialFeed = z.infer<typeof specialFeedSchema>;
export type Stream = z.infer<typeof streamSchema>;
/** List query as clients send it (`content` as a boolean; the API reads `true`/`false`). */
export type EntryListQuery = Omit<z.input<typeof entryListQuerySchema>, 'content'> & {
  content?: boolean | undefined;
};
export type Enclosure = z.infer<typeof enclosureSchema>;
export type Entry = z.infer<typeof entrySchema>;
export type EntryListResponse = z.infer<typeof entryListResponseSchema>;
export type EntryState = z.infer<typeof entryStateSchema>;
export type BulkEntryStateRequest = z.infer<typeof bulkEntryStateRequestSchema>;
export type EntryStateRequest = z.infer<typeof entryStateRequestSchema>;
export type BulkEntryStateResponse = z.infer<typeof bulkEntryStateResponseSchema>;
export type StateConflict = z.infer<typeof stateConflictSchema>;
export type EntryTagsChange = z.input<typeof entryTagsChangeSchema>;
export type EntryNoteRequest = z.infer<typeof entryNoteRequestSchema>;
export type TagCount = z.infer<typeof tagCountSchema>;
export type ShareResponse = z.infer<typeof shareResponseSchema>;
export type PublishedFeedResponse = z.infer<typeof publishedFeedResponseSchema>;
export type GeneratedFeedStream = z.infer<typeof generatedFeedStreamSchema>;
export type GeneratedFeed = z.infer<typeof generatedFeedSchema>;
export type PublishPageRequest = z.infer<typeof publishPageRequestSchema>;
export type SavePageRequest = z.infer<typeof savePageRequestSchema>;
export type MarkReadRequest = z.infer<typeof markReadRequestSchema>;
export type Counters = z.infer<typeof countersSchema>;
export type SyncResponse = z.infer<typeof syncResponseSchema>;
export type SyncTokenResponse = z.infer<typeof syncTokenResponseSchema>;

export const fullTextResponseSchema = z.object({ content: z.string() });
export type FullTextResponse = z.infer<typeof fullTextResponseSchema>;

export const entryContentsRequestSchema = z.object({
  /** In order of priority; those past the response's size budget come back in `deferred`. */
  ids: z.array(z.number().int()).min(1).max(MAX_CONTENTS_IDS),
});

export const entryContentSchema = z.object({
  id: z.number().int(),
  contentVersion: z.string(),
  /** Sanitised HTML as stored; image URLs are not rewritten for the proxy. */
  content: z.string().nullable(),
  fullContent: z.string().nullable(),
  enclosures: z.array(enclosureSchema),
  /** Images in the content and full text (at most 30), each with its server-relative proxy path. */
  images: z.array(z.object({ url: z.string(), proxy: z.string() })),
});

export const entryContentsResponseSchema = z.object({
  entries: z.array(entryContentSchema),
  /** Ids the user does not hold. */
  missing: z.array(z.number().int()),
  /** Ids left out to keep the response small; ask again. */
  deferred: z.array(z.number().int()),
});

export type EntryContent = z.infer<typeof entryContentSchema>;
export type EntryContentsResponse = z.infer<typeof entryContentsResponseSchema>;
