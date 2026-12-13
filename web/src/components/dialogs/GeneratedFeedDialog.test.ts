import type { GeneratedFeed } from '@newses/shared';
import { QueryClient } from '@tanstack/vue-query';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withoutIsolates } from '../../lib/message-params.ts';
import { generatedFeedUrl } from '../../lib/sharing.ts';
import { i18n } from '../../plugins/i18n.ts';
import { useUiStore } from '../../stores/ui.ts';
import { mountInApp, overlay, testRouter } from '../../test/mount.ts';
import GeneratedFeedDialog from './GeneratedFeedDialog.vue';

const api = vi.hoisted(() => ({
  generatedFeeds: {
    list: vi.fn<() => Promise<GeneratedFeed[]>>(),
    get: vi.fn<(stream: object) => Promise<GeneratedFeed>>(),
    regenerate: vi.fn<(id: number) => Promise<GeneratedFeed>>(),
    remove: vi.fn<(id: number) => Promise<void>>(),
  },
}));
vi.mock('../../api.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api,
}));

enableAutoUnmount(afterEach);
const { t } = i18n.global;

const FEED: GeneratedFeed = {
  id: 9,
  key: 'secret-key',
  stream: { categoryId: 4 },
  title: 'Cooking',
  createdAt: '2026-12-01T00:00:00.000Z',
};

async function opened(q: string | null = null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { pinia } = mountInApp(GeneratedFeedDialog, {
    queryClient,
    router: await testRouter('/c4'),
  });
  const ui = useUiStore(pinia);
  ui.generatedFeed = { stream: { categoryId: 4 }, title: 'Cooking', q };
  await flushPromises();
  return ui;
}

const dialogText = () => withoutIsolates(overlay().text());
const button = (label: string) =>
  overlay()
    .findAll('button')
    .find((b) => b.text() === label);
const address = () => (overlay().get('input[readonly]').element as HTMLInputElement).value;

beforeEach(() => {
  api.generatedFeeds.list.mockReset().mockResolvedValue([]);
  api.generatedFeeds.get.mockReset().mockResolvedValue(FEED);
  api.generatedFeeds.regenerate.mockReset();
  api.generatedFeeds.remove.mockReset().mockResolvedValue();
});

describe('GeneratedFeedDialog', () => {
  it('creates an address only when asked', async () => {
    await opened();
    expect(dialogText()).toContain('Cooking');
    expect(dialogText()).toContain(t('generatedFeeds.none'));
    expect(api.generatedFeeds.get).not.toHaveBeenCalled();
    await button(t('generatedFeeds.create'))?.trigger('click');
    await flushPromises();
    expect(api.generatedFeeds.get).toHaveBeenCalledWith({ categoryId: 4 });
    expect(address()).toBe(generatedFeedUrl('secret-key'));
  });

  it("shows the stream's address, with the search when chosen, and stops it", async () => {
    api.generatedFeeds.list.mockResolvedValue([FEED]);
    await opened('soup');
    expect(address()).toBe(generatedFeedUrl('secret-key'));
    await overlay().get('input[type="checkbox"]').setValue(true);
    expect(address()).toBe(generatedFeedUrl('secret-key', 'soup'));

    await button(t('sharing.revoke'))?.trigger('click');
    await flushPromises();
    expect(api.generatedFeeds.remove).toHaveBeenCalledWith(9);
    expect(dialogText()).toContain(t('generatedFeeds.none'));
  });

  it('offers no search choice without a search', async () => {
    api.generatedFeeds.list.mockResolvedValue([FEED]);
    await opened();
    expect(overlay().find('input[type="checkbox"]').exists()).toBe(false);
  });
});
