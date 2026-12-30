# 0110. electron-vite bundles the desktop app

- Status: Accepted
- Date: 2026-12-28

## Context
esbuild bundled the desktop app's main process and preload from a script, and `pnpm dev` built them once: a change to either needed a manual restart. electron-vite 6 supports Vite 8, which the web app already uses.

## Decision
- electron-vite bundles the main process and the preload, each as one CommonJS file in `desktop/out`, with electron-updater inside. It has no renderer: the web app stays its own package and build, served or copied as before.
- `pnpm dev` runs it in watch mode, which restarts Electron on a change. Upstream only reloads its own renderer for a preload change, so the main build also watches the preload bundle.
- `desktop/scripts/build.ts` and `dev.ts` stay, for the web build, the icons, and the web app's dev server; `dev.ts` downloads Electron's binary, which installs skip and electron-vite needs.
- The third-party notices come from the bundles' modules instead of esbuild's metafile, with the same licence check.

## Consequences
- The desktop and web apps share a bundler (Vite, Rolldown). esbuild stays for the mobile bridge and the Lambda bundles.
- electron-vite pins its own Rolldown and declares the Vite majors it supports, so a new Vite major waits for it.
