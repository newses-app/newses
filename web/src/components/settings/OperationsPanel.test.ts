import type { AuditEvent, AuditPage, AuditQuery, OpsAlert, OpsJobsResponse } from '@newses/shared';
import { AUDIT_EVENTS } from '@newses/shared/client';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VSelect, VTab } from 'vuetify/components';
import { i18n } from '../../plugins/i18n.ts';
import { mountInApp } from '../../test/mount.ts';
import OperationsPanel from './OperationsPanel.vue';

const ops = vi.hoisted(() => ({
  summary: vi.fn(),
  alerts: vi.fn<() => Promise<OpsAlert[]>>(),
  hosts: vi.fn(),
  jobs: vi.fn<() => Promise<OpsJobsResponse>>(),
  users: vi.fn(),
  audit: vi.fn<(query: AuditQuery) => Promise<AuditPage>>(),
}));
vi.mock('../../api.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: { admin: { ops, sites: { rules: vi.fn() } } },
}));

enableAutoUnmount(afterEach);
const { t } = i18n.global;

const AT = '2026-12-30T10:00:00.000Z';
const alert = (id: number, changes: Partial<OpsAlert>): OpsAlert => ({
  id,
  rule: 'jobs.failing',
  subject: 'feed.fetch',
  severity: 'critical',
  openedAt: AT,
  lastSeenAt: AT,
  resolvedAt: null,
  summary: '2 of 5 feed.fetch runs failed in the last hour',
  details: { runs: 5, failures: 2 },
  ...changes,
});
const event = (id: number, name: string): AuditEvent => ({
  id,
  at: AT,
  event: name,
  userId: 1,
  userLogin: 'alice',
  actorUserId: null,
  actorLogin: null,
  ip: '192.0.2.1',
  userAgent: null,
  details: {},
});

beforeEach(() => {
  ops.summary.mockResolvedValue({
    checkedAt: AT,
    openAlerts: 1,
    activeUsers: 1,
    requests: 1,
    serverErrors: 0,
    slowRequests: 0,
    outbound: { requests: 1, notModified: 0, failures: 0, rateLimited: 0 },
    hosts: 1,
    jobs: { runs: 5, failures: 2 },
  });
  ops.alerts.mockResolvedValue([]);
  ops.jobs.mockResolvedValue({ jobs: [], hourly: [] });
  ops.audit.mockResolvedValue({ events: [], nextBefore: null });
});

async function mountPanel(section?: string) {
  const { wrapper } = mountInApp(OperationsPanel);
  await flushPromises();
  if (section) {
    const tab = wrapper.findAllComponents(VTab).find((item) => item.props('value') === section);
    await tab?.trigger('click');
    await flushPromises();
  }
  return wrapper;
}

describe('OperationsPanel', () => {
  it('says open and resolved alerts from their values, with the rule as a title', async () => {
    ops.alerts.mockResolvedValue([
      alert(1, {}),
      alert(2, {
        rule: 'host.over_budget',
        subject: 'a.example',
        severity: 'warning',
        summary: 'In English',
        details: { peakHourRequests: 60, budget: 50 },
        resolvedAt: AT,
      }),
      alert(3, { rule: 'disk.full', summary: 'The disk is full', details: {} }),
    ]);
    const wrapper = await mountPanel();
    expect(wrapper.text()).toContain('2 of 5 runs of “Feed checks” failed in the last hour');
    expect(wrapper.text()).toContain('60 requests to a.example in one hour (budget 50)');
    expect(wrapper.text()).toContain('The disk is full');
    expect(wrapper.text()).not.toContain('In English');
    expect(wrapper.get('[title="jobs.failing"]').text()).toBe('Job failing');
    expect(wrapper.get('[title="host.over_budget"]').text()).toBe('Over the request budget');
    expect(wrapper.get('[title="disk.full"]').text()).toBe('disk.full');
    // Only text shown as the server sent it finds its own direction.
    expect(wrapper.findAll('[dir="auto"]').map((node) => node.text())).toEqual([
      'The disk is full',
      'disk.full',
    ]);
  });

  it('names jobs, with the identifier as a title', async () => {
    const stats = { runs: 5, failures: 2, avgMs: 10, maxMs: 20 };
    ops.jobs.mockResolvedValue({
      jobs: [
        { job: 'feed.fetch', ...stats },
        { job: 'plugin:webhook:published.changed', ...stats },
      ],
      hourly: [],
    });
    const wrapper = await mountPanel('jobs');
    expect(wrapper.get('[title="feed.fetch"]').text()).toBe('Feed checks');
    expect(wrapper.get('[title="plugin:webhook:published.changed"]').text()).toBe(
      'Plugin webhook: published.changed',
    );
  });

  it('names audit events, and filters by every event the server records', async () => {
    ops.audit.mockResolvedValue({
      events: [event(2, 'login_failed'), event(1, 'passkey_added')],
      nextBefore: null,
    });
    const wrapper = await mountPanel('audit');
    expect(wrapper.get('[title="login_failed"]').text()).toBe('Failed sign-in');
    expect(wrapper.get('[title="passkey_added"]').text()).toBe('passkey_added');

    const filter = wrapper.getComponent(VSelect);
    const items = filter.props('items') as { value: string | null; title: string }[];
    expect(items[0]).toEqual({ value: null, title: t('ops.allEvents') });
    expect(items.slice(1).map((item) => item.value)).toHaveLength(AUDIT_EVENTS.length);
    const titles = items.slice(1).map((item) => item.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b, 'en')));

    filter.vm.$emit('update:modelValue', 'two_factor_failed');
    await flushPromises();
    expect(ops.audit).toHaveBeenLastCalledWith({ event: 'two_factor_failed' });
  });
});
