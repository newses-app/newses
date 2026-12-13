// Why the API refused something, for clients to say in the reader's language (no Zod, so browsers
// can import it).

/**
 * Each reason with the names of its params. Reasons are append-only: apps already installed hold
 * their translations, so a reason whose params change becomes a new reason.
 */
export const ERROR_REASONS = {
  // `fetch_` and a `FetchErrorCode`.
  fetch_invalid_url: ['url'],
  fetch_blocked_address: ['url'],
  fetch_http_status: ['url', 'status'],
  fetch_too_large: ['url'],
  fetch_too_many_redirects: ['url'],
  fetch_timeout: ['url'],
  fetch_network: ['url'],
  fetch_host_blocked: [],
  unsupported_scheme: [],
  no_feed_found: ['url'],
  already_subscribed: [],
  feed_host_paused: [],
  invalid_host: ['host'],
  category_name_taken: ['name'],
  label_name_taken: ['name'],
  theme_name_taken: ['name'],
  login_taken: ['login'],
  app_password_limit: ['max'],
  theme_limit: ['max'],
  too_long: ['max'],
  body_too_large: [],
  opml_invalid: [],
  opml_too_deep: ['max'],
  opml_too_many: ['max'],
  category_into_itself: [],
  note_changed: [],
  article_no_address: [],
  not_a_web_page: [],
  no_article_found: [],
  tag_empty: [],
  invalid_pattern: ['pattern', 'detail'],
  feed_unreadable: [],
  // An HTTP 401: without credentials, and with them (API 1.12).
  fetch_login_required: ['url'],
  fetch_login_refused: ['url'],
  /** The feed's password was sealed under another APP_SECRET. */
  feed_login_unreadable: [],
  /** A discovered feed is on another site than the one the credentials were given for. */
  feed_login_elsewhere: ['url'],
  /** An email confirmation link that expired or was replaced by a newer one (API 1.14). */
  email_link_invalid: [],
  /** Mail that replies come back to needs the sender's confirmed address (API 1.14). */
  email_unconfirmed: [],
  /** Plugin settings the plugin refuses, with its own (English) description (API 1.15). */
  plugin_settings_invalid: ['detail'],
  plugin_setting_unknown: ['name'],
  plugin_host_not_approved: ['host'],
  plugin_hosts_limit: ['max'],
  plugin_settings_too_large: [],
  plugin_no_user_settings: [],
  /** A plugin tested while it is off there, or its saved settings no longer fit it (API 1.16). */
  plugin_off: [],
  /** A test digest asked for when no unread articles came in over the last day (API 1.17). */
  digest_test_empty: [],
  /** A generated feed asked for a feed read with credentials, which they leave out (API 1.20). */
  generated_feed_credentials: [],
} as const;

export type ErrorReason = keyof typeof ERROR_REASONS;
export type ErrorParams = Record<string, string | number>;

/** A reason with the params it declares. */
export type ErrorDetail = {
  [R in ErrorReason]: (typeof ERROR_REASONS)[R] extends readonly []
    ? { reason: R; params?: never }
    : { reason: R; params: Record<(typeof ERROR_REASONS)[R][number], string | number> };
}[ErrorReason];
