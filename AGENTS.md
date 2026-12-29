# AGENTS.md

Newses: a self-hosted RSS reader replacing Tiny Tiny RSS. TypeScript monorepo: Node server + worker (PostgreSQL), Vue 3 + Vuetify web app, Electron and Capacitor shells. Deploys via Docker (self-hosted) or serverless AWS.

## Commands

<!-- #region commands -->
| Command | Does |
|---|---|
| `nvm use` | Switch to Node 24 (`.nvmrc`) |
| `pnpm install` | Install and link workspace packages |
| `pnpm check` | Lint, typecheck, format check, tests (run before every commit; the AWS pipeline runs the same) |
| `pnpm locales:status` | The messages each language has yet to translate, by package |
| `pnpm credits` | Rewrite `CREDITS.md` from `shared/src/credits.ts` |
| `pnpm lint` / `pnpm typecheck` / `pnpm test` / `pnpm format` | Individual steps |
| `pnpm test:coverage` | The tests once with v8 coverage, then each package's and the overall coverage (`pnpm coverage:status`); `coverage/` holds `lcov.info`, the HTML report, and `summary.md`. Reports only, never fails on coverage; not part of `pnpm check` |
| `pnpm --filter @newses/server db:generate` | Generate a SQL migration from `server/src/db/schema.ts` changes (`--name x`; add `--custom` for hand-written SQL) |
| `DATABASE_URL=… pnpm --filter @newses/server db:migrate` | Apply migrations |
| `docker compose -f docker/compose.yaml -f docker/compose.apps.yaml --profile apps run --rm apps` | Builds the checkout's Linux, Windows, and Android apps (linux/amd64) into the `downloads` volume, which the server serves at `/downloads/`; `RELEASE_TAG`, `PUBLIC_URL` (https), `APPS_PLATFORMS`, and the Android and Windows signing values from `docker/.env` |
| `cd docker && docker compose -f compose.yaml build && docker compose up -d --build` | Rebuilds the local stack from the checkout and starts it as `docker/.env` describes: its override files in `COMPOSE_FILE` (such as `compose.yaml:compose.plugins.yaml`) and optional services in `COMPOSE_PROFILES` (`backup`, `observability`, `ntfy`); with `observability`, Grafana, Tempo, Loki, and Prometheus are on `127.0.0.1:3000`, given `OTEL_EXPORTER_OTLP_ENDPOINT=http://lgtm:4318` |
| `pnpm --filter @newses/server feeds:auth` | Test feeds behind HTTP Basic auth on `0.0.0.0:8090` (`--port`, `--every` minutes per item), listing their URLs and logins; from the Docker stack via `host.docker.internal`, with `FETCH_ALLOW_PRIVATE_NETWORKS=true` |
| `pnpm --filter @newses/web dev` | Web app with hot reload; proxies `/api` to a server on `localhost:8080` |
| `pnpm --filter @newses/web build:native` | Web app for the desktop and mobile apps, in `web/dist-native` |
| `pnpm --filter @newses/desktop dev` | Desktop app against the web app's dev server, with hot reload; restarts when the main process or preload changes |
| `pnpm --filter @newses/desktop build:linux` / `build:win` | Unsigned desktop packages in `desktop/release` (AppImage and deb; NSIS installer, built on Windows) |
| `pnpm --filter @newses/desktop build:win:signed` | Signed NSIS installer (on Windows), with the values in `desktop/electron-builder.env` |
| `scripts/windows-signing-setup.sh` | Creates the release pipeline's Azure app registration and signer role on the existing Artifact Signing profile; writes `desktop/electron-builder.env`, `docker/.env`'s signing values with `--docker`, and SSM parameters with `--ssm` (`--help`) |
| `pnpm --filter @newses/mobile build:apk` / `install:apk` | Unsigned debug APK in `mobile/release` (needs JDK 21 and the Android SDK); `install:apk` also installs it with `adb` |
| `pnpm --filter @newses/mobile build:apk:release` | Release APK in `mobile/release`, signed with the values in `mobile/android-signing.env` (unsigned without them) |
| `scripts/android-signing-setup.sh --backup DIR` | Generates the Android release keystore in an offline backup folder (or reuses it there); writes `mobile/android-signing.env`, `docker/.env`'s signing values with `--docker`, and SSM parameters with `--ssm` (`--help`) |
| `scripts/image-registry-setup.sh` | Creates the ECR Public repository the release pipelines publish the server image to, or updates its gallery listing, and the KMS key they sign it with; prints its URI for the stages' `imageRepository` in the deploy config, and the public key (`--help`) |
| `scripts/github-repo-setup.sh OWNER/REPO...` | Gives GitHub repositories the project's settings: `dev` as default, squash merges, security features, Actions allowlist, the `branches` and `release-tags` rulesets with CI's `check` required once it has passed on `dev`; `--npm 'v*'` (plugins) or `--npm 'plugin-api-v*'` (this repository) adds the `npm` environment for those tags, `--status` shows each repository's settings; prints its calls unless `--apply`, and `--help` lists the steps for a new plugin repository |
| `pnpm --filter @newses/web test:e2e` | Playwright tests against a running deployment, signed in as an admin with subscriptions (checked before the tests run; its sessions are signed out before and after): `E2E_BASE_URL`, `E2E_LOGIN`, and `E2E_PASSWORD`, from the environment or `playwright.env` at the repository root; not part of `pnpm check` |
| `pnpm --filter @newses/infra cdk synth` | Synthesise the AWS stacks and pipelines (build `web` first, and install the stages' plugins); deployments run through the pipelines |
| `pnpm --filter @newses/infra plugins:install` | Install each AWS stage's `plugins` from the deployment config into `server/.plugins/<stage>`, audited, for synth to bundle (the pipelines run it) |
| `node plugin-api/src/publish.ts` | Build `@newses/plugin-api` for npm in `plugin-api/dist`, versioned `PLUGIN_API_VERSION`, and list its files; `--check` (in CI) fails when its declarations differ from the published `PLUGIN_API_VERSION`'s, so a contract change raises the version |
| `git tag plugin-api-v0.1.5-rc.1 origin/dev && git push origin plugin-api-v0.1.5-rc.1` | Publish a release candidate of `PLUGIN_API_VERSION` 0.1.5 to npm's `next` dist-tag, with provenance, through the `Publish plugin API` workflow; `plugin-api-v0.1.5`, on a commit on `main`, publishes it to `latest`. Refused for a version that isn't `PLUGIN_API_VERSION` (or its `-rc.N`), that npm has, or a candidate of a version npm has |
| `node server/src/plugins/install.ts --dir DIR NAME@VERSION\|./FILE.tgz...` | Install plugins into DIR and write their list: npm packages, or files from `npm pack` under the current folder (`--no-audit`, `--link` to point `#installed-plugins` at it; `docker/compose.plugins.yaml` runs it, with `docker/plugins/` for packed ones) |
| `scripts/store-deploy-config.sh` | Checks the AWS deployment config (`infra/deploy.config.json`, gitignored; copy `infra/deploy.config.example.json`) against its schema and shows how it differs from the copy the pipelines' synth reads, SSM `/<prefix>/deploy-config`, and each stage's plugin changes; `--apply` stores it there, `--release dev\|prod` then starts the stage's deploy pipeline (`--help`). The file is needed by `cdk` and the AWS scripts locally too |
| `git tag v1.2.3-rc.1 && git push origin v1.2.3-rc.1` | Release the apps to the dev stage (prerelease tags) or, with `v1.2.3`, to prod; the stage's release pipeline builds, signs, and publishes to `/downloads/`, and the server image to the stage's `imageRepository`. Prereleases must be `-rc.1` to `-rc.98`, each a higher Android versionCode than the last and below the release |
| `scripts/reset-stage.sh dev\|prod` | Empties an AWS stage (`--dry-run` shows what it would delete): drops the database schema, re-runs `migrate` (admin `adminLogin`, password from SSM `admin-password`), empties the blob bucket, purges the queues; keeps SSM parameters and downloads; snapshots prod first (`--help`) |
| `scripts/export-instance.sh DIR [--aws dev\|prod]` | Exports a Docker install (the checkout's, or `--compose FILE`) or an AWS stage to a bundle directory: database without sessions or operations data, blobs, `APP_SECRET`; `--freeze` stops the source first for a cut-over, `--archive-only` leaves out re-fetchable blobs (`--help`) |
| `scripts/restore-instance.sh DIR [--aws dev\|prod]` | Replaces a Docker install's (the checkout's, or `--compose FILE`) or an AWS stage's data with a bundle: one-transaction database restore, the target's newer migrations, feed passwords, plugin secrets, and two-factor secrets re-sealed with the target's `APP_SECRET`, blobs; saves the Docker database or snapshots prod first (`--dry-run`, `--help`) |
| `scripts/freeze-stage.sh dev\|prod [--undo]` | Stops an AWS stage's data from changing: `api` and `tick` get no concurrency, the queue-fed functions stop polling; `--undo` restarts them |
| `aws lambda invoke --function-name <prefix>-<stage>-migrate --payload '{"task":"reissue-admin"}' --cli-binary-format raw-in-base64-out /dev/null` | Gives a stage's first admin a new generated password in SSM `admin-password` once theirs has expired; refused while another admin is active |
| `aws sns subscribe --topic-arn arn:aws:sns:<region>:<account>:<prefix>-<stage>-alerts --protocol email --notification-endpoint ADDRESS` | Emails a stage's operations alerts to ADDRESS, once confirmed from the email AWS sends; the topic `<prefix>-budget` carries the project budget's notifications, and `<prefix>-<stage>-pipelines` each result of the stage's deploy and release pipelines |
| `scripts/ses-setup.sh` | The account's SES status (sandbox or production access, quota) and each `mail` stage's domain identity; `--request-production-access` asks AWS to take the account out of the SES sandbox, so those stages can email any address (AWS answers by email), and `--test-recipient ADDRESS` lets them email ADDRESS while in the sandbox; it only shows what it would change unless `--apply` (`--help`) |
| `aws ssm put-parameter --name /<prefix>/<stage>/push-tokens --type SecureString --overwrite --value 'ntfy.<your-domain>=tk_…'` | Gives a stage that sets `pushTokens` the ntfy access tokens it publishes pushes with (`host=token`, comma-separated); functions read it at their next cold start, so a deploy applies it at once |
| `scripts/try-release.sh` | Run the dev release legs on the working tree without a tag; the publish is a dry run unless `--publish` (`--help`) |
| `scripts/sbom.sh` | CycloneDX SBOMs of the server, Docker image, web, desktop, and mobile apps in `sbom/`, validated; `--upload` sends them to Dependency-Track (`DTRACK_URL`, default `http://localhost:8080`, and `DTRACK_API_KEY`, from the environment or `dtrack.env`), `--from URL` a published release's, `--plugins dev\|prod` adds the stage's installed plugins to the server's (`--help`) |
<!-- #endregion commands -->

## Code conventions

<!-- #region conventions -->
- Node runs `.ts` directly: erasable syntax only (no enums, namespaces, parameter properties); relative imports use the `.ts` extension; workspace packages export `./src/index.ts`.
- Tests live next to code as `*.test.ts` (Vitest). Database tests start a Postgres container via Testcontainers, so Docker must be running.
- Migrations are generated, never edited after they are committed; change the schema and generate a new one.
- `web` is bundled by Vite; browser code imports runtime values from `@newses/shared/client` (no Zod) and only types from `@newses/shared`.
- UI strings live in each package's `src/locales/en.json` (`web`, `desktop`, `server`), in vue-i18n's syntax: `web` shows them with vue-i18n, `server` and `desktop` with `formatMessage` (`shared/src/messages.ts`). Write a literal `@`, `|`, or `{` as `{'@'}`.
- A changed meaning takes a new key in `en.json`: nothing else flags a translation gone stale.
- Web layout is logical: `ms-`, `me-`, `ps-`, and `pe-` classes, and `inline-start` and `inline-end` in CSS. Physical sides fail the lint and `web/src/logical-css.test.ts`.
- Text a reader or feed wrote sits in `<bdi>` or has `dir="auto"`, in inputs too; URLs, codes, and patterns have `dir="ltr"`. `t()` isolates parameters itself, so a message that gets stored goes through `withoutIsolates`.
- Third-party work adapted or shipped outside a package (palettes, data, assets), and packages worth naming, are credited in `shared/src/credits.ts`; `pnpm credits` rewrites `CREDITS.md`.
- A new workspace package is a top-level folder, registered in `pnpm-workspace.yaml` and `vitest.config.ts` `projects`.
- No hardcoded deployment URLs (stage domains, downloads, repositories): self-hosters redeploy the app, so they come from the deploy config or the environment, with placeholders in examples. Links to the project site (its documentation and images), and the community files' links to the project's repositories, are the exception.
<!-- #endregion conventions -->

## Commits

- Agents never commit, amend, or push on their own. Leave changes in the working tree for the maintainer's review, and commit only when asked.

## Local Docker stack

- Agents start and rebuild the maintainer's stack only with the rebuild command above, which takes its files and profiles from `docker/.env`: never with other `-f` files or `--profile` added (except `apps`), and never stop it, bring it down, or run it with `--remove-orphans`. Checks that need a stack of their own run as another project (`-p`). Say which of its services changed state.

## Docs map

| Doc | Owns |
|---|---|
| `docs/requirements.md` | What the product does: features, phases, non-functional requirements, non-goals |
| `docs/architecture.md` | How it is built and deployed: stack, layout, components, data model concepts, APIs, deployment |
| `newses-app/newses.app` | User guides: install, configuration, upgrade, proxy, backup, restore, TTRSS import, using Newses, clients, apps |
| `docs/translations.md` | Adding a language, the translation pass, message rules, pseudo-locales, the glossary |
| `docs/adr/` | Decision history |
| `README.md` | The repository's front page: what Newses is, a screenshot, links to the site |
| `plugin-api/README.md` | The plugin API's npm page: install, a minimal plugin, links to the author guide and template |
| `CONTRIBUTING.md` | The contribution workflow: issues, pull requests, license of contributions |
| `CREDITS.md` | Third-party work the apps ship or adapt (generated from `shared/src/credits.ts`) |
| `CODE_OF_CONDUCT.md`, `.github/` | Code of conduct, security policy, issue forms, pull request template |

Put each new fact in the doc that owns it. Never state the same fact in two places.

## Doc rules

- Current state only. When something changes, edit the doc in place.
- No history, alternatives, rationale narratives, dates, status, or ADR references in docs.
- Tables and bullets. No preambles, summaries, or filler.
- Delete stale content; don't annotate it.
- Code is authoritative once it exists (Drizzle schema, generated OpenAPI). Docs keep only concepts and constraints code doesn't express.
- A change to configuration, deployment, or import behaviour comes with a matching pull request in `newses-app/newses.app`.
- The project site includes this file's `#region commands` and `#region conventions` sections in its contributor page; keep the markers around them.

## ADRs

Write an ADR for decisions that change: stack, architecture, data model concepts, API surface, hosting, security model, or a feature's scope/phase. Not for routine implementation choices.

- File: `docs/adr/NNNN-kebab-title.md`, next sequential number.
- Template: `# NNNN. Title`, then `Status`, `Date`, `Context`, `Decision`, `Consequences`. Keep to ~20 lines.
- Accepted ADRs are immutable. To change a decision, write a new ADR with `Supersedes NNNN` and set the old one's status to `Superseded by NNNN` (the only permitted edit).
- Update affected docs in the same change so they reflect the new current state.

## Tracking

Progress, TODOs, and open questions go in GitHub Issues and milestones, never in docs.
