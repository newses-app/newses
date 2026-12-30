# Upgrade Vuetify 4.4, electron-vite 6, and Capacitor 9 (#223, #12, #222)

## Context

Three upgrades were blocked on upstream releases. All three blockers are now cleared, including Capacitor, whose last blocker shipped on 2026-12-24. The plan does all three on `feat/update-deps`, removes the Dependabot ignores they needed, and closes the issues.

| Issue | Was waiting for | Now | Verdict | Status |
|---|---|---|---|---|
| #223 Vuetify | `undefined` accepted by optional props | Fixed in 4.4.2 (vuetifyjs/vuetify#23486, your report); covers props, listeners, and slots | Ready, small | Done |
| #12 electron-vite | A stable release with Vite 8 | 6.0.0, peer `vite ^6 \|\| ^7 \|\| ^8` | Ready, medium; three gaps to handle (step 2) | Done |
| #222 Capacitor 9 | `@aparajita/capacitor-secure-storage` for 9 | 9.0.0, peer `@capacitor/core >=9`; core is at 9.2.1 and every official plugin we use has a 9.x | Ready, largest: Android toolchain majors, and Android 7 is dropped | Done, awaiting commit and phone test |

These verdicts come from release notes, published packages, and source. All three have since been installed, built, and tested; Capacitor 9 has not yet run on a phone.

**Decided:** compile against SDK 37 but keep `targetSdk` 36, so servers on the home network stay reachable without Android 17's new permission.

Work in this order, stopping after each step for your review and commit.

## 1. Vuetify 4.4.2 (#223)

- `web/package.json`: `vuetify` to `^4.4.2`; install.
- `.github/dependabot.yml`: remove the `vuetify` `4.4.x` ignore and its comment.
- No call-site changes expected: the 13 failing bindings should typecheck as they are.
- Look at what 4.4 changed in behaviour: tooltips open on long press on touch, field and label opacity, overlay focus and back-button handling, combobox ARIA on `VSelect` and `VMenu` inputs (may affect e2e selectors).

Commit: `build(deps): Vuetify 4.4.2, whose optional props accept undefined again (#223)`

## 2. electron-vite 6 (#12)

New `desktop/electron.vite.config.ts` with `main` and `preload` only:

- Output `out/main.cjs` and `out/preload.cjs`, so `package.json` `main` and the `__dirname` paths in `desktop/src/main.ts` don't change. Set format `cjs`, `.cjs` file names, target `node24`, and source maps explicitly: the package is `"type": "module"`, so electron-vite would default to ES modules.
- `emptyOutDir: false` in both. They share `out/` with `out/web`, and Vite would otherwise empty it. `build.ts` keeps clearing it first.
- `externalizeDeps: false`, which keeps `electron-updater` bundled.
- A licence plugin in place of the esbuild metafile, following `thirdPartyLicenses()` in `web/vite.config.ts` (chunk `moduleIds` into `packageLicenses`, `mergeLicenses`, and `checkLicenses`), plus Electron's own entry. It writes the same `PLATFORM_LICENSES_FILE`.

**The scripts shrink but stay.** This differs from the issue's checklist:

- `desktop/scripts/build.ts` still builds and copies the web app and icons; its esbuild call becomes `electron-vite build`. The `package.json` scripts, `docker/apps-build.sh`, and the buildspecs keep calling it.
- `desktop/scripts/dev.ts` still starts the web app's Vite server and unsets `ELECTRON_RUN_AS_NODE`, then runs `electron-vite dev --watch`.

Three gaps to handle:

1. **Electron's binary.** electron-vite fails with "Electron uninstall" when it isn't downloaded, and this repo skips that install on purpose. `dev.ts` runs `install-electron` first. Builds don't need it.
2. **Preload changes.** electron-vite only reloads its own renderer, which we don't have. A small dev-only plugin makes the main build watch `out/preload.cjs`, so a rebuilt preload restarts the app. Confirm that it doesn't loop or restart twice at launch.
3. **Stale Windows builds.** Open issue alex8088/electron-vite#936 reports old module code in Windows bundles, on version 2.3 with Vite 5. Not confirmed on 6; our release builds use a fresh checkout, so the risk is low.

Also:

- `desktop/package.json`: add `electron-vite` and `vite`, remove `esbuild`. Add the config to `desktop/tsconfig.json`.
- `docs/architecture.md`: the Stack row, the "Desktop app" section, and the licences table. Update the esbuild comment in `infra/src/release/sbom.ts`.
- `docs/adr/0110-electron-vite.md`: a stack change, so it needs an ADR.

Commit: `build: bundle the desktop app with electron-vite, restarting on main and preload changes (#12)`

## 3. Capacitor 9 (#222)

**Packages** (`mobile/package.json`): `core`, `android`, and `cli` to `^9.2.1`; `app`, `browser`, `network`, `preferences`, and `share` to `^9.0.3`; `filesystem` and `@aparajita/capacitor-secure-storage` to `^9.0.0`.

**Android project**, by hand from the 9.0 guide. `cap migrate` would also turn on R8 and remove our explicit `targetSdkVersion`.

| File in `mobile/android/` | Change |
|---|---|
| `variables.gradle` | minSdk 26, compileSdk 37, **targetSdk stays 36**; the guide's AndroidX versions, plus `androidxWindowVersion` 1.5.1 |
| `build.gradle` | Android Gradle plugin 9.4.1; CycloneDX plugin to 3.6.1 only if 3.4.1 fails on Gradle 9 |
| `gradle/wrapper/*`, `gradlew*` | Gradle 9.8.2, regenerated with the `wrapper` task |
| `app/build.gradle` | `proguard-android-optimize.txt`; declare the version variables with `def`; remove the Cordova `repositories` and `implementation` lines; keep `targetSdkVersion` and `minifyEnabled false` |
| `settings.gradle` | Remove the Cordova module lines, which otherwise break the build |
| `MainActivity.java` | `EdgeToEdge.enable(this)` after `super.onCreate` |
| `capacitor.settings.gradle`, `app/capacitor.build.gradle` | Regenerated by `cap sync` |

`capacitor.config.json` already sets `insetsHandling: css`, so the safe-area variables in `web/src/styles.css` keep working. A search of our Java code for the main APIs Capacitor 9 removed found none; the build confirms the rest.

**Build images:** install the API 37 platform in `docker/apps.Dockerfile` and `infra/buildspec/release-linux.yml`. Google now names it `platforms;android-37.0`. Update the pinned command-line tools (and checksum) if that version can't install it. JDK 21 and build tools 36.0.0 stay.

**What readers will notice:**

- Android 7 no longer works. Change "Android 7 and later" to "Android 8 and later" in `../newses.app/guide/apps.md` (its own pull request). The app will still offer Android 7 phones an update that won't install.
- Saved logins move to a new encrypted store on first launch. The plugin does this itself, and its key names are unchanged. It is one-way: an older APK can't read them afterwards.

**Dependabot:** remove the `@capacitor/*` major ignore and its comment; the `capacitor` group stays.

Commit: `build(deps): Capacitor 9, on Android 8 and later (#222)`

Follow-up issue for you to open: target SDK 37 with the `ACCESS_LOCAL_NETWORK` permission flow. R8 can be a separate follow-up.

## Dependabot summary

- **This repository:** remove the two ignores above. Everything else is still right, including the `@types/node`, `node`, and `postgres` ignores.
- **Other repositories:** no changes. `newses.app`, Pressroom, and the three plugin repositories use none of these packages, and `channon-web` already allows Vuetify 4.4 without an ignore.
- **Gap, not in this plan:** nothing watches the Gradle dependencies in `mobile/android` (CycloneDX, WorkManager, UnifiedPush). A `gradle` entry could cover them, but would need ignores for the versions Capacitor dictates.

## Verification

Use Node 24 (`nvm use`). Run lint, typecheck, and tests one after another, since the full `pnpm check` has run WSL out of memory. Lighter independent checks run side by side.

| Step | Checks |
|---|---|
| All | `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test`, `pnpm audit --prod --audit-level high` |
| 1 | Web build and native build; Playwright e2e, including accessibility and themes, against a separate stack (`-p`), not your running one |
| 2 | Save the current `out/` first, then compare: same files, same licence list, preload is one CommonJS file requiring only `electron`. `build:linux` and launch the app. In `pnpm dev`, edit main and preload and watch each restart the app |
| 3 | `./gradlew test`, `build:apk`, `build:apk:release`, and the mobile SBOM; merged manifest shows minSdk 26 and targetSdk 36; build the `apps` image |

**Needs you:**

- **Phone:** install the new APK over the current one, signed with the same key. Confirm you stay signed in, a LAN server still connects, and the app bar and navigation bar insets, share sheet, background sync, and push work.
- **Windows:** build and launch the app there.
- **AWS:** run `scripts/try-release.sh` before tagging a release. It exercises the changed buildspec.
