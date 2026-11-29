import { KEPT_API_MINOR } from '@newses/shared/client';
import { useQuery } from '@tanstack/vue-query';
import { computed } from 'vue';
import { api } from '../api.ts';
import { supportsApiMinor } from '../lib/server-url.ts';
import { SPECIAL_FEEDS } from '../lib/streams.ts';

/**
 * The special feeds to offer, in the tree's order: Kept is left out against a server before its
 * API minor, which would refuse it; until the server answers, all show.
 */
export function useSpecialFeeds() {
  const serverInfo = useQuery({
    queryKey: ['server-info'],
    queryFn: () => api.serverInfo(),
    staleTime: Infinity,
  });
  return computed(() => {
    const info = serverInfo.data.value;
    return !info || supportsApiMinor(info, KEPT_API_MINOR)
      ? SPECIAL_FEEDS
      : SPECIAL_FEEDS.filter((feed) => feed.special !== 'kept');
  });
}
