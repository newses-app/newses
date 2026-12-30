import { ALERT_RULES, AUDIT_EVENTS, JOB_NAMES } from '@newses/shared/client';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import { i18n, setLocale } from '../plugins/i18n.ts';
import { alertRuleName, alertText, auditEventName, jobName } from './ops-text.ts';

const composer = i18n.global;

/** The dotted paths of the messages under a node of `en.json`. */
const paths = (node: object, path = ''): string[] =>
  Object.entries(node).flatMap(([key, value]: [string, string | object]) =>
    typeof value === 'string' ? [`${path}${key}`] : paths(value, `${path}${key}.`),
  );

const alert = (rule: string, subject: string, details: Record<string, unknown>) => ({
  rule,
  subject,
  summary: 'From the server',
  details: { summary: 'From the server', ...details },
});
const text = (...args: Parameters<typeof alert>) =>
  alertText(composer, alert(...args), composer.locale.value);

afterEach(() => setLocale('en'));

// The `details` are those `server/src/core/ops/check.ts` stores, which its tests hold it to.
const ALERTS: [string, string, Record<string, unknown>, string][] = [
  [
    'host.rate_limited',
    'a.example',
    { rateLimited: 1 },
    'a.example asked us to slow down (429, or 503 with Retry-After)',
  ],
  [
    'host.over_budget',
    'a.example',
    { peakHourRequests: 1200, budget: 500 },
    '1,200 requests to a.example in one hour (budget 500)',
  ],
  [
    'host.failing',
    'a.example',
    { requests: 10, failures: 8 },
    '80% of 10 requests to a.example failed in 6 hours',
  ],
  [
    'jobs.failing',
    'feed.fetch',
    { runs: 5, failures: 2 },
    '2 of 5 runs of “Feed checks” failed in the last hour',
  ],
  [
    'jobs.backlog',
    'feed.fetch',
    { ready: 100 },
    '100 jobs of “Feed checks” are waiting for a worker',
  ],
  [
    'ingest.stale',
    'all',
    { overdue: 1, oldestDue: '2026-12-30 10:00:00+00' },
    '1 feed is long overdue; feed checks may have stalled',
  ],
  [
    'api.errors',
    'all',
    { requests: 20, errors: 2 },
    '10% of 20 API requests failed with a server error in the last hour',
  ],
  [
    'plugin.disabled',
    'webhook',
    { failures: 10, lastFailure: 'timeout' },
    'The plugin webhook was turned off after 10 failed runs in a row, the last out of time',
  ],
  [
    'plugin.refused',
    'old',
    { source: 'old@1.0.0', reason: 'incompatible', detail: 'needs plugin API ^0.2' },
    'The installed plugin old@1.0.0 was not loaded because it does not fit this server: needs plugin API ^0.2',
  ],
];

describe('alertText', () => {
  it.each(ALERTS)('says %s from its values', (rule, subject, details, expected) => {
    expect(text(rule, subject, details)).toBe(expected);
  });

  it('covers every rule', () => {
    expect(ALERTS.map(([rule]) => rule).sort()).toEqual([...ALERT_RULES].sort());
  });

  it('counts several overdue feeds', () => {
    expect(text('ingest.stale', 'all', { overdue: 3 })).toBe(
      '3 feeds are long overdue; feed checks may have stalled',
    );
  });

  it("is in the reader's language, with its number format and job names", async () => {
    await setLocale('de');
    expect(text('host.over_budget', 'a.example', { peakHourRequests: 1200, budget: 500 })).toBe(
      '1.200 Anfragen an a.example in einer Stunde (Budget: 500)',
    );
    expect(text('jobs.failing', 'feed.fetch', { runs: 5, failures: 2 })).toBe(
      '2 von 5 Läufen von „Feed-Abruf“ sind in der letzten Stunde fehlgeschlagen',
    );
  });

  it.each([
    ['a rule this app does not know', 'disk.full', {}],
    ['a missing value', 'jobs.failing', { runs: 5 }],
    ['a value of another type', 'jobs.backlog', { ready: '100' }],
    ['a share of nothing', 'api.errors', { requests: 0, errors: 0 }],
    ['an unknown failure', 'plugin.disabled', { failures: 10, lastFailure: null }],
    ['an unknown reason', 'plugin.refused', { source: 'a@1', reason: 'expired', detail: 'x' }],
  ])("keeps the server's summary for %s", (_case, rule, details) => {
    expect(text(rule, 'feed.fetch', details)).toBe('From the server');
  });
});

describe('names', () => {
  it('are in the locale file for everything the server records, and nothing else', () => {
    expect(paths(en.ops.alertRules).sort()).toEqual([...ALERT_RULES].sort());
    expect(paths(en.ops.jobNames).sort()).toEqual([...JOB_NAMES].sort());
    expect(paths(en.ops.auditEvents).sort()).toEqual([...AUDIT_EVENTS].sort());
  });

  it('tell jobs and events apart', () => {
    for (const names of [
      JOB_NAMES.map((job) => jobName(composer, job)),
      AUDIT_EVENTS.map((event) => auditEventName(composer, event)),
    ])
      expect(new Set(names).size).toBe(names.length);
  });

  it("give a plugin's hook with its plugin", () => {
    expect(jobName(composer, 'plugin:webhook:published.changed')).toBe(
      'Plugin webhook: published.changed',
    );
  });

  it('show names this app does not know as they are', () => {
    expect(alertRuleName(composer, 'disk.full')).toBe('disk.full');
    expect(jobName(composer, 'feed.unknown')).toBe('feed.unknown');
    expect(auditEventName(composer, 'passkey_added')).toBe('passkey_added');
  });
});
