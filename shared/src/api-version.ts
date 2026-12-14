// Identifies a Newses server to the desktop and mobile apps (no Zod, so browsers can import it).

export const PRODUCT_NAME = 'newses';
/** Earlier names of the product that servers not yet updated still report. */
export const LEGACY_PRODUCT_NAMES: readonly string[] = ['rss-reader'];

/** Revision of `/api/v1`: a new major breaks existing apps; a new minor adds what apps may require. */
export const API_VERSION = { major: 1, minor: 21 } as const;

/** API minor whose headline lists and `sortOrder` take `score`. */
export const SCORE_ORDER_API_MINOR = 18;

/** API minor with the Kept special feed (`special: 'kept'`). */
export const KEPT_API_MINOR = 19;

/** API minor with generated feeds (`/generated-feeds`). */
export const GENERATED_FEEDS_API_MINOR = 20;

/** API minor with saved pages (`POST /pages`, `special: 'saved'`, the `saved` flag). */
export const SAVED_PAGES_API_MINOR = 21;
