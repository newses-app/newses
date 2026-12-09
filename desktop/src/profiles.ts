import type { ProfileStorage } from '@newses/shared/profiles';
import type { SettingsStore } from './settings.ts';
import type { TokenStore } from './token.ts';

/** Profiles in `settings.json`, with their tokens encrypted beside them. */
export function settingsProfileStorage(
  settings: SettingsStore,
  tokens: TokenStore,
): ProfileStorage {
  return {
    load() {
      const { profiles, activeProfile } = settings.get();
      return Promise.resolve(profiles ? { profiles, active: activeProfile ?? null } : null);
    },
    save: ({ profiles, active }) => settings.update({ profiles, activeProfile: active }),
    getToken: (id) => tokens.get(id),
    setToken: (id, token) => tokens.set(id, token),
    removeToken: (id) => tokens.clear(id),
    async loadLegacy() {
      const { serverUrl, token } = settings.get();
      if (serverUrl === undefined && token === undefined) return null;
      return { serverUrl: serverUrl ?? null, token: await tokens.legacy() };
    },
    removeLegacy: () => settings.update({ serverUrl: undefined, token: undefined }),
  };
}
