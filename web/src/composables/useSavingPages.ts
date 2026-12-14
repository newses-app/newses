import { SAVED_PAGES_API_MINOR } from '@newses/shared/client';
import { useQuery } from '@tanstack/vue-query';
import { computed } from 'vue';
import { api } from '../api.ts';
import { supportsApiMinor } from '../lib/server-url.ts';

/**
 * Whether the server saves pages to read later; false before its API minor. Until the server
 * answers, it is taken to.
 */
export function useSavingPages() {
  const serverInfo = useQuery({
    queryKey: ['server-info'],
    queryFn: () => api.serverInfo(),
    staleTime: Infinity,
  });
  return computed(() => {
    const info = serverInfo.data.value;
    return !info || supportsApiMinor(info, SAVED_PAGES_API_MINOR);
  });
}
