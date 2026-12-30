// Alerts, jobs, and audit events in the reader's language, for the operations page
// (components/settings/OperationsPanel.vue). Servers may be newer than this app and send names it
// doesn't know, which show as they are. Known names come from the lists in `shared`, so one not yet
// translated shows in English.
import type { OpsAlert } from '@newses/shared';
import {
  ALERT_RULES,
  type AlertRule,
  AUDIT_EVENTS,
  type AuditEventName,
  JOB_NAMES,
  type JobName,
} from '@newses/shared/client';
import type { Translator } from './error-text.ts';
import { formatShare } from './ops-format.ts';

type Translate = Pick<Translator, 't'>;

const isRule = (name: string) => ALERT_RULES.includes(name as AlertRule);
const isJob = (name: string) => JOB_NAMES.includes(name as JobName);
const isAuditEvent = (name: string) => AUDIT_EVENTS.includes(name as AuditEventName);

/** What kind of alert a rule raises. */
export const alertRuleName = ({ t }: Translate, rule: string) =>
  isRule(rule) ? t(`ops.alertRules.${rule}`, {}) : rule;

export const auditEventName = ({ t }: Translate, event: string) =>
  isAuditEvent(event) ? t(`ops.auditEvents.${event}`, {}) : event;

/** A job, a scheduled task, or a plugin's hook (`plugin:<id>:<hook>`), which has no translation. */
export function jobName({ t }: Translate, job: string): string {
  if (isJob(job)) return t(`ops.jobNames.${job}`, {});
  const [, plugin, hook] = /^plugin:([^:]+):(.+)$/.exec(job) ?? [];
  return plugin && hook ? t('ops.pluginJob', { plugin, hook }) : job;
}

const FAILURES = ['error', 'timeout', 'invalid'];
const REFUSALS = ['invalid', 'incompatible', 'duplicate'];

/** The message and params of an alert; a param is undefined where `details` lacks its value. */
interface Sentence {
  key?: string;
  params: Record<string, string | number | undefined>;
}

/** Reads an alert's `details`, which the API leaves untyped. */
function reader(details: OpsAlert['details'], locale: string) {
  const number = (name: string) => {
    const value = details[name];
    return typeof value === 'number' ? value : undefined;
  };
  const text = (name: string) => {
    const value = details[name];
    return typeof value === 'string' ? value : undefined;
  };
  const share = (part: string, whole: string) => {
    const [some, all] = [number(part), number(whole)];
    return some === undefined || !all ? undefined : formatShare(some, all, locale);
  };
  return { number, text, share };
}

const SENTENCES: Record<
  AlertRule,
  (subject: string, details: ReturnType<typeof reader>, i18n: Translate) => Sentence
> = {
  'host.rate_limited': (host) => ({ params: { host } }),
  'host.over_budget': (host, { number }) => ({
    params: { host, count: number('peakHourRequests'), budget: number('budget') },
  }),
  'host.failing': (host, { number, share }) => ({
    params: { host, share: share('failures', 'requests'), count: number('requests') },
  }),
  'jobs.failing': (job, { number }, i18n) => ({
    params: { job: jobName(i18n, job), failures: number('failures'), count: number('runs') },
  }),
  'jobs.backlog': (queue, { number }, i18n) => ({
    params: { job: jobName(i18n, queue), count: number('ready') },
  }),
  'ingest.stale': (_all, { number }) => ({ params: { count: number('overdue') } }),
  'api.errors': (_all, { number, share }) => ({
    params: { share: share('errors', 'requests'), count: number('requests') },
  }),
  'plugin.disabled': (plugin, { number, text }, { t }) => {
    const failure = text('lastFailure') ?? '';
    return {
      params: {
        plugin,
        count: number('failures'),
        failure: FAILURES.includes(failure) ? t(`plugins.failure.${failure}`, {}) : undefined,
      },
    };
  },
  'plugin.refused': (_plugin, { text }) => {
    const reason = text('reason') ?? '';
    return {
      ...(REFUSALS.includes(reason) && { key: `plugin.refused.${reason}` }),
      params: {
        source: text('source'),
        detail: REFUSALS.includes(reason) ? text('detail') : undefined,
      },
    };
  },
};

/**
 * What an alert says: this app's sentence for its rule, or the server's summary, in English, for a
 * rule this app doesn't know or `details` without the values its sentence needs.
 */
export function alertText(
  i18n: Translate,
  alert: Pick<OpsAlert, 'rule' | 'subject' | 'summary' | 'details'>,
  locale: string,
): string {
  if (!isRule(alert.rule)) return alert.summary;
  const rule = alert.rule as AlertRule;
  const { key = rule, params } = SENTENCES[rule](
    alert.subject,
    reader(alert.details, locale),
    i18n,
  );
  const complete: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined) return alert.summary;
    complete[name] = value;
  }
  return i18n.t(`ops.alertSummaries.${key}`, complete);
}
