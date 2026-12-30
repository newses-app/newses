import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../db/client.ts';
import {
  feedSources,
  hostFetchStatsHourly,
  jobStatsHourly,
  opsAlerts,
  opsState,
  pluginSettings,
  requestStatsHourly,
  subscriptions,
  users,
} from '../../db/schema.ts';
import { createTestDatabase, type TestDatabase } from '../../test/database.ts';
import { silentLogger, TEST_OPS_SETTINGS } from '../../test/fakes.ts';
import type { AlertNotice, Notifier } from '../ports.ts';
import {
  describeNotices,
  type Finding,
  OpsChecker,
  type QueueBacklog,
  recordRefusedPlugins,
} from './check.ts';

let database: TestDatabase;
let db: Db;
let notices: AlertNotice[][];
let backlog: QueueBacklog[];
let checker: OpsChecker;

const notifier: Notifier = {
  notify(batch) {
    notices.push(batch);
    return Promise.resolve();
  },
};

/** What each rule keeps for the web app to word its sentence with (`web/src/lib/ops-text.ts`). */
const detailsByRule = (findings: Finding[]) =>
  Object.fromEntries(findings.map((finding) => [finding.rule, finding.details]));

const thisHour = sql`date_trunc('hour', now())`;

async function fetches(host: string, outcome: string, requests: number) {
  await db.insert(hostFetchStatsHourly).values({
    hour: thisHour,
    host,
    purpose: 'feed',
    outcome,
    requests,
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = createDb(database.pool);
});

beforeEach(async () => {
  for (const table of [
    hostFetchStatsHourly,
    jobStatsHourly,
    requestStatsHourly,
    opsAlerts,
    opsState,
    pluginSettings,
    feedSources,
    users,
  ])
    await db.delete(table);
  notices = [];
  backlog = [];
  checker = new OpsChecker({
    db,
    logger: silentLogger,
    notifier,
    settings: { ...TEST_OPS_SETTINGS, hostHourlyBudget: 50 },
    backlog: () => Promise.resolve(backlog),
  });
});

afterAll(async () => {
  await database.drop();
});

describe('OpsChecker', () => {
  it('finds nothing in a quiet system', async () => {
    await fetches('quiet.example', 'not_modified', 5);
    expect(await checker.run()).toEqual({ open: 0, opened: 0, resolved: 0 });
    expect(notices).toEqual([]);
    expect(await db.select().from(opsState)).toHaveLength(1);
  });

  it('flags hosts that rate limit, exceed the budget, or keep failing', async () => {
    await fetches('limited.example', 'rate_limited', 1);
    await fetches('busy.example', 'ok', 51);
    await fetches('broken.example', 'server_error', 8);
    await fetches('broken.example', 'ok', 2);

    const findings = await checker.evaluate();
    expect(findings.map((f) => `${f.rule} ${f.subject}`).sort()).toEqual([
      'host.failing broken.example',
      'host.over_budget busy.example',
      'host.rate_limited limited.example',
    ]);
    expect(detailsByRule(findings)).toEqual({
      'host.failing': { requests: 10, failures: 8 },
      'host.over_budget': { peakHourRequests: 51, budget: 50 },
      'host.rate_limited': { rateLimited: 1 },
    });
  });

  it('flags failing jobs, backlogs, and API errors', async () => {
    await db
      .insert(jobStatsHourly)
      .values({ hour: thisHour, job: 'feed.fetch', runs: 5, failures: 2 });
    await db
      .insert(jobStatsHourly)
      .values({ hour: thisHour, job: 'feed.favicon', runs: 5, failures: 1 });
    await db.insert(requestStatsHourly).values([
      { hour: thisHour, client: 'web', statusClass: '2xx', requests: 18 },
      { hour: thisHour, client: 'web', statusClass: '5xx', requests: 2 },
    ]);
    backlog = [
      { queue: 'feed.fetch', ready: 100 },
      { queue: 'feed.favicon', ready: 3 },
    ];

    const findings = await checker.evaluate();
    expect(findings.map((f) => `${f.rule} ${f.subject} ${f.severity}`).sort()).toEqual([
      'api.errors all critical',
      'jobs.backlog feed.fetch warning',
      'jobs.failing feed.fetch critical',
    ]);
    expect(detailsByRule(findings)).toEqual({
      'api.errors': { requests: 20, errors: 2 },
      'jobs.backlog': { ready: 100 },
      'jobs.failing': { runs: 5, failures: 2 },
    });
  });

  it('flags feeds long overdue as stalled ingestion', async () => {
    const [user] = await db.insert(users).values({ login: 'alice', passwordHash: 'x' }).returning();
    const [overdue, idle, paused] = await db
      .insert(feedSources)
      .values([
        { url: 'https://a.example/feed', nextFetchAt: sql`now() - interval '3 hours'` },
        { url: 'https://b.example/feed', nextFetchAt: sql`now() - interval '3 hours'` },
        { url: 'https://c.example/feed', nextFetchAt: sql`now() - interval '3 hours'` },
      ])
      .returning();
    // Only feeds with an unpaused subscription are fetched.
    await db.insert(subscriptions).values([
      { userId: user?.id ?? 0, feedSourceId: overdue?.id ?? 0 },
      { userId: user?.id ?? 0, feedSourceId: paused?.id ?? 0, paused: true },
    ]);
    expect(idle).toBeDefined();

    const findings = await checker.evaluate();
    expect(findings.map((f) => [f.rule, f.details.overdue])).toEqual([['ingest.stale', 1]]);
  });

  it('flags plugins turned off after failing, until enabled again', async () => {
    await db.insert(pluginSettings).values([
      { pluginId: 'webhook', failures: 10, lastFailure: 'timeout', disabledReason: 'failures' },
      { pluginId: 'off', failures: 3 },
    ]);
    const findings = await checker.evaluate();
    expect(findings).toEqual([
      {
        rule: 'plugin.disabled',
        subject: 'webhook',
        severity: 'warning',
        summary: 'The plugin webhook was turned off after 10 failed runs in a row (last: timeout)',
        details: { failures: 10, lastFailure: 'timeout' },
      },
    ]);
    await db.update(pluginSettings).set({ enabled: true, disabledReason: null, failures: 0 });
    expect(await checker.evaluate()).toEqual([]);
  });

  it('flags installed plugins the server refused to load, until a deployment loads them', async () => {
    await recordRefusedPlugins(db, [
      { source: 'old@1.0.0', id: 'old', reason: 'incompatible', detail: 'needs plugin API ^0.2' },
      { source: 'broken@1.0.0', id: null, reason: 'invalid', detail: 'x'.repeat(2000) },
    ]);
    const findings = await checker.evaluate();
    expect(findings.map((f) => [f.rule, f.subject, f.severity])).toEqual([
      ['plugin.refused', 'old', 'warning'],
      ['plugin.refused', 'broken@1.0.0', 'warning'],
    ]);
    expect(findings[0]?.summary).toBe(
      'The installed plugin old@1.0.0 was not loaded (incompatible): needs plugin API ^0.2',
    );
    expect(findings[0]?.details).toEqual({
      source: 'old@1.0.0',
      reason: 'incompatible',
      detail: 'needs plugin API ^0.2',
    });
    expect(findings[1]?.details.detail).toHaveLength(1000);
    await recordRefusedPlugins(db, []);
    expect(await checker.evaluate()).toEqual([]);
  });

  it('opens alerts once, keeps them while they hold, and resolves them after', async () => {
    await fetches('limited.example', 'rate_limited', 1);
    expect(await checker.run()).toEqual({ open: 1, opened: 1, resolved: 0 });
    expect(await checker.run()).toEqual({ open: 1, opened: 0, resolved: 0 });
    expect(notices).toEqual([
      [
        expect.objectContaining({
          change: 'opened',
          rule: 'host.rate_limited',
          subject: 'limited.example',
        }),
      ],
    ]);

    await db.delete(hostFetchStatsHourly);
    expect(await checker.run()).toEqual({ open: 0, opened: 0, resolved: 1 });
    expect(notices[1]).toEqual([
      expect.objectContaining({
        change: 'resolved',
        rule: 'host.rate_limited',
        summary: expect.stringContaining('limited.example') as unknown,
      }),
    ]);
    const alerts = await db.select().from(opsAlerts);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.resolvedAt).toBeInstanceOf(Date);

    // A new occurrence opens a new alert.
    await fetches('limited.example', 'rate_limited', 1);
    expect(await checker.run()).toEqual({ open: 1, opened: 1, resolved: 0 });
    expect(await db.select().from(opsAlerts)).toHaveLength(2);
  });
});

describe('describeNotices', () => {
  it('summarises opened and resolved alerts with a link', () => {
    const { subject, text } = describeNotices(
      [
        {
          change: 'opened',
          rule: 'ingest.stale',
          subject: 'all',
          severity: 'critical',
          summary: 'Stalled',
        },
        {
          change: 'resolved',
          rule: 'host.failing',
          subject: 'a.example',
          severity: 'warning',
          summary: 'Failing',
        },
      ],
      'https://reader.example',
    );
    expect(subject).toBe('[Newses] CRITICAL: alerts 1 opened, 1 resolved');
    expect(text).toBe(
      'Opened:\n- [critical] ingest.stale (all): Stalled\n\n' +
        'Resolved:\n- [warning] host.failing (a.example): Failing\n\n' +
        'Operations: https://reader.example/settings/operations\n',
    );
  });
});
