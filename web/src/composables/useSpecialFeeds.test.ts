import type { ServerInfo } from '@newses/shared';
import { API_VERSION, PRODUCT_NAME } from '@newses/shared/client';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { withSetup } from '../test/mount.ts';
import { useSpecialFeeds } from './useSpecialFeeds.ts';

const serverInfo = vi.hoisted(() => vi.fn<() => Promise<Partial<ServerInfo>>>());
vi.mock('../api.ts', () => ({ api: { serverInfo } }));

const server = (minor: number) => ({ product: PRODUCT_NAME, apiVersion: { major: 1, minor } });
const keys = (feeds: readonly { key: string }[]) => feeds.map((feed) => feed.key);

describe('useSpecialFeeds', () => {
  it('offers Kept only to servers that have it, and every feed until one answers', async () => {
    serverInfo.mockReturnValue(new Promise(() => {}));
    expect(keys(withSetup(() => useSpecialFeeds()).result.value)).toContain('kept');

    serverInfo.mockResolvedValue(server(18));
    const older = withSetup(() => useSpecialFeeds()).result;
    await flushPromises();
    expect(keys(older.value)).toEqual(['all', 'fresh', 'starred', 'published', 'read']);

    serverInfo.mockResolvedValue(server(20));
    const kept = withSetup(() => useSpecialFeeds()).result;
    await flushPromises();
    expect(keys(kept.value)).toEqual(['all', 'fresh', 'starred', 'published', 'kept', 'read']);
  });

  it('offers Saved only to servers that save pages', async () => {
    serverInfo.mockReturnValue(new Promise(() => {}));
    expect(keys(withSetup(() => useSpecialFeeds()).result.value)).toContain('saved');

    serverInfo.mockResolvedValue(server(API_VERSION.minor));
    const current = withSetup(() => useSpecialFeeds()).result;
    await flushPromises();
    expect(keys(current.value)).toEqual([
      'all',
      'fresh',
      'starred',
      'saved',
      'published',
      'kept',
      'read',
    ]);
  });
});
