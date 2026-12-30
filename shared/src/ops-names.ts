// The names operations data is kept under, for clients to say in the reader's language (no Zod, so
// browsers can import it). Clients show a name they don't know as it is: servers may be newer, and
// stored rows older.

/** The rules `ops.check` evaluates. */
export const ALERT_RULES = [
  'host.rate_limited',
  'host.over_budget',
  'host.failing',
  'jobs.failing',
  'jobs.backlog',
  'ingest.stale',
  'api.errors',
  'plugin.disabled',
  'plugin.refused',
] as const;
export type AlertRule = (typeof ALERT_RULES)[number];

/** Queue jobs and scheduled tasks. Plugins' hooks also count as jobs, as `plugin:<id>:<hook>`. */
export const JOB_NAMES = [
  'feed.fetch',
  'feed.favicon',
  'entry.extract',
  'plugin.dispatch',
  'digest.send',
  'feeds.dispatch',
  'push.flush',
  'plugins.dispatch',
  'digest.dispatch',
  'images.keep',
  'feeds.purge',
  'auth.prune',
  'ops.check',
  'archive.compact',
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Security events the audit log keeps. */
export const AUDIT_EVENTS = [
  'login',
  'login_failed',
  'login_throttled',
  'login_second_factor_required',
  'logout',
  'csrf_rejected',
  'session_revoked',
  'password_changed',
  'password_change_failed',
  'two_factor_setup_started',
  'two_factor_enabled',
  'two_factor_disabled',
  'two_factor_failed',
  'recovery_codes_regenerated',
  'app_password_created',
  'app_password_create_failed',
  'app_password_revoked',
  'email_change_requested',
  'email_confirmed',
  'email_removed',
  'user_created',
  'user_updated',
  'user_password_reset',
  'user_deleted',
  'user_two_factor_reset',
  'theme_unpublished',
  'site_interval_set',
  'site_interval_cleared',
  'plugin_updated',
  'plugin_removed',
] as const;
export type AuditEventName = (typeof AUDIT_EVENTS)[number];
