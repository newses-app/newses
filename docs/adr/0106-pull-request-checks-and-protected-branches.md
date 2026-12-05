# 0106. Pull request checks in GitHub Actions, and protected branches and tags

- Status: Accepted
- Date: 2026-11-29
- Supersedes 0058

## Context
ADR 0031, carried by 0058, kept GitHub workflows out: the pipelines check each stage's branch only after a push to it. Contributors' and Dependabot's pull requests therefore merged unchecked. Nothing stopped a force-push to `main` or a stray `v*` tag, either of which reaches prod. The default branch was `main`, though pull requests target `dev`. The rest of 0058 stands.

## Decision
- `.github/workflows/ci.yml` runs `pnpm check` and the production audit on every pull request and every push to `dev`. It has read-only contents permission and no AWS credentials, and builds nothing that is deployed. The pipelines still check, build, and deploy.
- `dev` is the default branch.
- Repository rulesets:
  - `dev` and `main` take changes only through pull requests whose `check` passes, and can't be force-pushed or deleted.
  - `v*` tags can't be created, moved, or deleted.
  - Repository admins bypass both. Fast-forwarding `main` to `dev` is still the production approval.
- Pull requests are squash-merged.
- Dependabot opens weekly, grouped version updates against `dev`, for npm, the Docker image and compose files, and the workflow's actions. Security updates are on.
- Actions are pinned by commit SHA.

## Consequences
- Pull requests are checked before they merge, and again by the pipeline after.
- GitHub runs no deployments; the pipelines remain the only path into AWS.
- The rulesets are repository settings, not files in the repository.
