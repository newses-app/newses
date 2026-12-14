import { KEPT_API_MINOR, SAVED_PAGES_API_MINOR } from '@newses/shared/client';
import { useQuery } from '@tanstack/vue-query';
import { computed } from 'vue';
import { api } from '../api.ts';
import { supportsApiMinor } from '../lib/server-url.ts';
import { SPECIAL_FEEDS } from '../lib/streams.ts';

/**
 * The special feeds to offer, in the tree's order: Kept and Saved are each left out against a
 * server before their API minor, which would refuse them; until the server answers, all show.
 */
export function useSpecialFeeds() {
  const serverInfo = useQuery({
    queryKey: ['server-info'],
    queryFn: () => api.serverInfo(),
    staleTime: Infinity,
  });
  return computed(() => {
    const info = serverInfo.data.value;
    if (!info) return SPECIAL_FEEDS;
    const kept = supportsApiMinor(info, KEPT_API_MINOR);
    const saved = supportsApiMinor(info, SAVED_PAGES_API_MINOR);
    return SPECIAL_FEEDS.filter(
      (feed) => (kept || feed.special !== 'kept') && (saved || feed.special !== 'saved'),
    );
  });
}
