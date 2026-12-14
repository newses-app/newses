import { ApiError } from '@newses/shared/client';
import { QueryClient } from '@tanstack/vue-query';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withoutIsolates } from '../../lib/message-params.ts';
import { type SaveDraft, useUiStore } from '../../stores/ui.ts';
import { connectivity } from '../../test/connectivity.ts';
import { mountInApp, overlay, testRouter } from '../../test/mount.ts';
import SaveDialog from './SaveDialog.vue';

const api = vi.hoisted(() => ({
  pages: { save: vi.fn<(body: object) => Promise<object>>() },
}));
vi.mock('../../api.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), api }));
vi.mock('../../offline/connectivity.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('../../test/connectivity.ts')),
}));

enableAutoUnmount(afterEach);

async function open(draft: SaveDraft | null) {
  const router = await testRouter('/all');
  const { pinia } = mountInApp(SaveDialog, { router, queryClient: new QueryClient() });
  const ui = useUiStore(pinia);
  ui.saveDraft = draft;
  ui.saveOpen = true;
  await flushPromises();
  return ui;
}

const field = (selector: string) => overlay().get<HTMLInputElement>(selector);

async function submit() {
  await overlay().get('form').trigger('submit');
  await flushPromises();
}

beforeEach(() => {
  connectivity.value = 'online';
  api.pages.save.mockReset().mockResolvedValue({ id: 3, title: 'Big story', link: null });
});

describe('SaveDialog', () => {
  it('saves the page with what was typed, then closes and says so', async () => {
    const ui = await open(null);
    await field('input[type="url"]').setValue(' https://news.example/story ');
    await field('textarea').setValue(' For later ');
    await submit();
    expect(api.pages.save).toHaveBeenCalledWith({
      url: 'https://news.example/story',
      title: null,
      note: 'For later',
      publish: false,
    });
    expect(ui.saveOpen).toBe(false);
    expect(withoutIsolates(ui.notice?.text ?? '')).toBe('Saved Big story.');
  });

  it('publishes too when asked', async () => {
    await open(null);
    await field('input[type="url"]').setValue('https://news.example/story');
    await field('input[type="checkbox"]').setValue(true);
    await submit();
    expect(api.pages.save).toHaveBeenCalledWith(expect.objectContaining({ publish: true }));
  });

  it('fills in a shared page, and shows why saving failed', async () => {
    const ui = await open({ url: 'https://shared.example/', title: 'Shared', note: 'Quote' });
    expect(field('input[type="url"]').element.value).toBe('https://shared.example/');
    expect(field('textarea').element.value).toBe('Quote');
    expect(ui.saveDraft).toBeNull();
    api.pages.save.mockRejectedValueOnce(new ApiError(400, 'invalid_input', 'Bad', null));
    await submit();
    expect(ui.saveOpen).toBe(true);
    expect(document.querySelector('.v-dialog .v-alert')).not.toBeNull();
  });

  it('closes the window a bookmarklet opened once saved', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    await open({ url: 'https://news.example/story', closeWindow: true });
    await submit();
    expect(close).toHaveBeenCalled();
    close.mockRestore();
  });
});
