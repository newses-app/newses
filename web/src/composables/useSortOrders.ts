import type { Prefs } from '@newses/shared';
import { SCORE_ORDER_API_MINOR } from '@newses/shared/client';
import { useQuery } from '@tanstack/vue-query';
import { computed } from 'vue';
import { api } from '../api.ts';
import { supportsApiMinor } from '../lib/server-url.ts';

const ORDERS: readonly Prefs['sortOrder'][] = ['newest', 'oldest', 'title', 'score'];

/**
 * The headline orders to offer: score is left out against a server before its API minor, which
 * would refuse it; until the server answers, all show.
 */
export function useSortOrders() {
  const serverInfo = useQuery({
    queryKey: ['server-info'],
    queryFn: () => api.serverInfo(),
    staleTime: Infinity,
  });
  return computed(() => {
    const info = serverInfo.data.value;
    return !info || supportsApiMinor(info, SCORE_ORDER_API_MINOR)
      ? ORDERS
      : ORDERS.filter((order) => order !== 'score');
  });
}
