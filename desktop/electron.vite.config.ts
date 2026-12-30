// Bundles the main process and the preload into out/, beside the native web build that
// scripts/build.ts puts in out/web. There is no renderer here: `web` builds its own.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_LICENSES_FILE, type ThirdPartyLicense } from '@newses/shared/client';
import { checkLicenses, mergeLicenses, packageLicenses } from '@newses/shared/third-party-licenses';
import { defineConfig } from 'electron-vite';
import type { BuildEnvironmentOptions, Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = join(root, 'out');
const PRELOAD = 'preload.cjs';
const LICENSES = `web/${PLATFORM_LICENSES_FILE}`;

/** One CommonJS file, as sandboxed preloads must be; the main process uses the same format. */
const bundle = (
  name: 'main' | 'preload',
): BuildEnvironmentOptions & { externalizeDeps: false } => ({
  outDir,
  // Both bundles and the web build share out/, which scripts/build.ts clears.
  emptyOutDir: false,
  target: 'node24',
  sourcemap: true,
  // Bundles electron-updater: the packaged app has no node_modules.
  externalizeDeps: false,
  rolldownOptions: {
    input: { [name]: join(root, `src/${name}.ts`) },
    output: { format: 'cjs', entryFileNames: '[name].cjs', codeSplitting: false },
  },
});

/**
 * Writes the licences of the packages the bundles contain, and Electron's, for the About tab. The
 * preload's build runs after the main process's and adds its own to the same file. Electron ships
 * its own and Chromium's licence files (LICENSE.electron.txt, LICENSES.chromium.html) beside the
 * app; Help → Licenses opens Chromium's.
 */
function thirdPartyLicenses({ append = false } = {}): Plugin {
  return {
    name: 'newses-third-party-licenses',
    generateBundle(_options, output) {
      const written = append
        ? (JSON.parse(readFileSync(join(outDir, LICENSES), 'utf8')) as ThirdPartyLicense[])
        : packageLicenses([join(root, 'node_modules/electron/package.json')]);
      const bundled = packageLicenses(
        Object.values(output).flatMap((file) => (file.type === 'chunk' ? file.moduleIds : [])),
      );
      this.emitFile({
        type: 'asset',
        fileName: LICENSES,
        source: JSON.stringify(checkLicenses(mergeLicenses(written, bundled))),
      });
    },
  };
}

/**
 * `pnpm dev`: electron-vite restarts Electron when the main bundle is rebuilt, but for the preload
 * only reloads a renderer it serves itself. So the main bundle's build watches the preload bundle.
 */
const restartOnPreload = (): Plugin => ({
  name: 'newses-restart-on-preload',
  buildStart() {
    if (this.meta.watchMode) this.addWatchFile(join(outDir, PRELOAD));
  },
});

/** Leaves an unchanged preload bundle alone, so starting `pnpm dev` does not restart Electron. */
const keepUnchangedPreload = (): Plugin => ({
  name: 'newses-keep-unchanged-preload',
  generateBundle(_options, output) {
    const path = join(outDir, PRELOAD);
    const chunk = output[PRELOAD];
    if (!this.meta.watchMode || chunk?.type !== 'chunk' || !existsSync(path)) return;
    if (readFileSync(path, 'utf8') === chunk.code) Reflect.deleteProperty(output, PRELOAD);
  },
});

export default defineConfig({
  main: { build: bundle('main'), plugins: [thirdPartyLicenses(), restartOnPreload()] },
  preload: {
    build: bundle('preload'),
    plugins: [thirdPartyLicenses({ append: true }), keepUnchangedPreload()],
  },
});
