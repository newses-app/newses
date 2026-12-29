// Builds the desktop app into out/: the native web build, the main process and preload bundles
// with the licences of what they and Electron add to it (electron.vite.config.ts), and the window
// icon. `--skip-web` keeps the web build out (the dev server serves it instead).
import { spawnSync } from 'node:child_process';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}out`;
const web = fileURLToPath(new URL('../../web/', import.meta.url));
const shell = process.platform === 'win32';

/** Runs a pnpm command in the desktop package, ending the build when it fails. */
function pnpm(...args: string[]) {
  const { status } = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', shell });
  if (status !== 0) process.exit(status ?? 1);
}

await rm(out, { recursive: true, force: true });
await mkdir(`${root}build`, { recursive: true });

if (!process.argv.includes('--skip-web')) {
  pnpm('--filter', '@newses/web', 'build:native');
  await cp(`${web}dist-native`, `${out}/web`, { recursive: true });
}

// electron-vite would otherwise warn that there is no renderer.
pnpm('exec', 'electron-vite', 'build', '--ignoreConfigWarning');

// The window icon, and electron-builder's source for the Linux icons. Windows uses the committed
// resources/icon.ico; regenerate it when the icon changes:
//   convert web/public/icon-512.png -define icon:auto-resize=256,128,64,48,32,16 desktop/resources/icon.ico
await cp(`${web}public/icon-512.png`, `${out}/icon.png`);
await cp(`${web}public/icon-512.png`, `${root}build/icon.png`);
