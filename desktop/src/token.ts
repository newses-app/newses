import type { SettingsStore } from './settings.ts';

/** The part of Electron's `safeStorage` the token store uses. */
export interface Encryption {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  getSelectedStorageBackend(): string;
  encryptStringAsync(text: string): Promise<Buffer>;
  decryptStringAsync(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

/**
 * Whether tokens may be kept on disk: only encrypted with an OS key store. On Linux without a
 * keyring (`basic_text`), Electron would encrypt with a fixed key, so tokens are not kept.
 */
export const canKeepToken = async (encryption: Encryption, platform: NodeJS.Platform) =>
  (await encryption.isAsyncEncryptionAvailable()) &&
  !(platform === 'linux' && encryption.getSelectedStorageBackend() === 'basic_text');

/** Each profile's session token: encrypted in settings when it can be kept, else in memory until quit. */
export function createTokenStore(
  settings: SettingsStore,
  encryption: Encryption,
  platform: NodeJS.Platform,
) {
  let keeping: Promise<boolean> | undefined;
  const keep = () => (keeping ??= canKeepToken(encryption, platform));
  const memory = new Map<string, string>();

  const encrypt = async (token: string) =>
    (await encryption.encryptStringAsync(token)).toString('base64');

  async function decrypt(stored: string | undefined) {
    if (!stored) return null;
    try {
      return await encryption.decryptStringAsync(Buffer.from(stored, 'base64'));
    } catch {
      // Encrypted by another user or key: sign in again.
      return null;
    }
  }

  return {
    async get(id: string): Promise<string | null> {
      if (!(await keep())) return memory.get(id) ?? null;
      const stored = settings.get().tokens?.[id];
      const decrypted = await decrypt(stored);
      if (!decrypted?.shouldReEncrypt) return decrypted?.result ?? null;
      // The key has rotated: keep the token under the new one, unless it changed meanwhile.
      const encrypted = await encrypt(decrypted.result);
      const tokens = settings.get().tokens;
      if (tokens?.[id] === stored)
        await settings.update({ tokens: { ...tokens, [id]: encrypted } });
      return decrypted.result;
    },
    async set(id: string, token: string): Promise<void> {
      memory.set(id, token);
      if (!(await keep())) return;
      const encrypted = await encrypt(token);
      await settings.update({ tokens: { ...settings.get().tokens, [id]: encrypted } });
    },
    async clear(id: string): Promise<void> {
      memory.delete(id);
      const tokens = settings.get().tokens;
      if (tokens?.[id] === undefined) return;
      const { [id]: _removed, ...rest } = tokens;
      await settings.update({ tokens: rest });
    },
    /** The token kept before profiles, when it can be read. */
    async legacy(): Promise<string | null> {
      return (await keep()) ? ((await decrypt(settings.get().token))?.result ?? null) : null;
    },
  };
}

export type TokenStore = ReturnType<typeof createTokenStore>;
