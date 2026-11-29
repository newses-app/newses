import type { ServerInfo } from '@newses/shared';
import { API_VERSION, PRODUCT_NAME } from '@newses/shared/client';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { withSetup } from '../test/mount.ts';
import { useSortOrders } from './useSortOrders.ts';

const serverInfo = vi.hoisted(() => vi.fn<() => Promise<Partial<ServerInfo>>>());
vi.mock('../api.ts', () => ({ api: { serverInfo } }));

const server = (minor: number) => ({ product: PRODUCT_NAME, apiVersion: { major: 1, minor } });

describe('useSortOrders', () => {
  it('offers score order only to servers that take it, and every order until one answers', async () => {
    serverInfo.mockReturnValue(new Promise(() => {}));
    expect(withSetup(() => useSortOrders()).result.value).toContain('score');

    serverInfo.mockResolvedValue(server(17));
    const older = withSetup(() => useSortOrders()).result;
    await flushPromises();
    expect(older.value).toEqual(['newest', 'oldest', 'title']);

    serverInfo.mockResolvedValue(server(API_VERSION.minor));
    const current = withSetup(() => useSortOrders()).result;
    await flushPromises();
    expect(current.value).toEqual(['newest', 'oldest', 'title', 'score']);
  });
});
