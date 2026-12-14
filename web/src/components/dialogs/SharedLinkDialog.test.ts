import { QueryClient } from '@tanstack/vue-query';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../../plugins/i18n.ts';
import { useUiStore } from '../../stores/ui.ts';
import { button, mountInApp, overlay, testRouter } from '../../test/mount.ts';
import SharedLinkDialog from './SharedLinkDialog.vue';

const api = vi.hoisted(() => ({ serverInfo: vi.fn<() => Promise<object>>() }));
vi.mock('../../api.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), api }));

enableAutoUnmount(afterEach);
const { t } = i18n.global;

async function open(minor: number) {
  api.serverInfo.mockResolvedValue({ product: 'newses', apiVersion: { major: 1, minor } });
  const router = await testRouter('/all');
  const { pinia } = mountInApp(SharedLinkDialog, { router, queryClient: new QueryClient() });
  const ui = useUiStore(pinia);
  ui.sharedLink = { url: 'https://news.example/story', title: 'Big story' };
  await flushPromises();
  return ui;
}

const labels = () =>
  overlay()
    .findAll('.v-card-actions button')
    .map((b) => b.text());

describe('SharedLinkDialog', () => {
  it('offers to save a shared page, filling in the save dialog', async () => {
    const ui = await open(21);
    expect(labels()).toEqual([
      t('common.cancel'),
      t('sharedLink.subscribe'),
      t('sharedLink.publish'),
      t('sharedLink.save'),
    ]);
    await button(overlay(), t('sharedLink.save')).trigger('click');
    expect(ui.sharedLink).toBeNull();
    expect(ui.saveOpen).toBe(true);
    expect(ui.saveDraft).toEqual({ url: 'https://news.example/story', title: 'Big story' });
  });

  it('offers only subscribing and publishing against servers that cannot save pages', async () => {
    const ui = await open(20);
    expect(labels()).not.toContain(t('sharedLink.save'));
    await button(overlay(), t('sharedLink.publish')).trigger('click');
    expect(ui.publishOpen).toBe(true);
    expect(ui.publishDraft).toEqual({ url: 'https://news.example/story', title: 'Big story' });
  });
});
