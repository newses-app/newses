#!/usr/bin/env bash
# Applies the project's standard GitHub settings (ADR 0106) to repositories: dev as the default
# branch, squash merges, the security features, the Actions allowlist, the branches and
# release-tags rulesets with CI's `check` required, and an npm environment for publishing tags.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/github-repo-setup.sh [--npm PATTERN] [--status] [--apply] OWNER/REPO...

  --npm PATTERN  Also an `npm` environment that deploys only from tags matching PATTERN, which
                 the release-tags ruleset protects too: 'v*' for a plugin, 'plugin-api-v*' for
                 this repository
  --status       One row per repository: default branch, merge methods, security, rulesets, npm
                 environment tags; changes nothing
  --apply        Make the changes; without it, prints the API calls it would make

Every run can be repeated. CI's `check` becomes required once ci.yml has passed on dev (a
required check that never reported would block every pull request), and a rerun never removes
it. Needs gh, signed in as an owner of the repositories' organization, and jq.

A new plugin repository:
  1. gh repo create OWNER/REPO --public --template newses-app/newses-plugin-template --clone
     (it gets the template's default branch, dev), then: cd REPO && git push origin dev:main
  2. Wait for CI on dev: gh run watch -R OWNER/REPO
  3. scripts/github-repo-setup.sh --npm 'v*' OWNER/REPO, then again with --apply
  4. Publish the first version and add the trusted publisher, as the template's README says
EOF
}

die() {
  echo "github-repo-setup: $*" >&2
  exit 2
}

npm_pattern='' status=false dry=true repos=()
while [ $# -gt 0 ]; do
  case "$1" in
    --npm)
      [ $# -ge 2 ] || die "$1 needs a value"
      npm_pattern=$2
      shift 2
      ;;
    --status) status=true; shift ;;
    --apply) dry=false; shift ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; exit 2 ;;
    *)
      [[ $1 =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || die "not OWNER/REPO: $1"
      repos+=("$1")
      shift
      ;;
  esac
done
[ ${#repos[@]} -gt 0 ] || { usage >&2; exit 2; }
command -v gh >/dev/null || die 'needs the GitHub CLI (gh)'
command -v jq >/dev/null || die 'needs jq'

api() {
  if $dry; then echo "gh api $*"; else gh api "$@"; fi
}
warn() { echo "  ! $*" >&2; }

if $status; then
  fmt='%-40s %-7s %-7s %-6s %-6s %-6s %-6s %-8s %-8s %-6s %-11s %-22s %s\n'
  # shellcheck disable=SC2059
  printf "$fmt" repo default squash merge rebase delbr auto secret push pvr codeql rulesets npm
  for r in "${repos[@]}"; do
    read -r def sq mc rb del auto ss pp < <(gh api "repos/$r" --jq '[.default_branch,
      .allow_squash_merge, .allow_merge_commit, .allow_rebase_merge, .delete_branch_on_merge,
      .allow_auto_merge, .security_and_analysis.secret_scanning.status,
      .security_and_analysis.secret_scanning_push_protection.status] | @tsv')
    pvr=$(gh api "repos/$r/private-vulnerability-reporting" --jq .enabled)
    cq=$(gh api "repos/$r/code-scanning/default-setup" --jq .state 2>/dev/null) || cq='?'
    rs=$(gh api "repos/$r/rulesets" --jq '[.[].name] | join(",")')
    npm=$(gh api "repos/$r/environments/npm/deployment-branch-policies" \
      --jq '[.branch_policies[] | "\(.name) (\(.type))"] | join(",")' 2>/dev/null) || npm='-'
    # shellcheck disable=SC2059
    printf "$fmt" "$r" "$def" "$sq" "$mc" "$rb" "$del" "$auto" "$ss" "$pp" "$pvr" "$cq" "$rs" \
      "${npm:--}"
  done
  exit 0
fi

# Repository admins (role 5) bypass both rulesets: direct pushes, `git push origin dev:main`, and
# release tags still work for them.
bypass='[{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }]'

branches_ruleset=$(jq -n --argjson bypass "$bypass" '{
  name: "branches",
  target: "branch",
  enforcement: "active",
  bypass_actors: $bypass,
  conditions: { ref_name: { include: ["refs/heads/main", "refs/heads/dev"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "pull_request", parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: ["squash"] } }
  ]
}')

# 15368 is the GitHub Actions app: only its `check` satisfies the rule.
required_check='{ "type": "required_status_checks", "parameters": {
  "strict_required_status_checks_policy": false,
  "do_not_enforce_on_create": false,
  "required_status_checks": [{ "context": "check", "integration_id": 15368 }] } }'

# v* releases everywhere; the npm pattern publishes.
tags='["refs/tags/v*"]'
[ -n "$npm_pattern" ] && [ "$npm_pattern" != 'v*' ] &&
  tags=$(jq -nc --arg p "refs/tags/$npm_pattern" '["refs/tags/v*", $p]')
tags_ruleset=$(jq -n --argjson bypass "$bypass" --argjson include "$tags" '{
  name: "release-tags",
  target: "tag",
  enforcement: "active",
  bypass_actors: $bypass,
  conditions: { ref_name: { include: $include, exclude: [] } },
  rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }]
}')

# The id of the repository's ruleset by that name, or nothing.
ruleset_id() {
  gh api "repos/$1/rulesets" --jq ".[] | select(.name == \"$2\") | .id"
}

# Creates the ruleset by name, or replaces the whole of the one that exists (its id, when known).
put_ruleset() {
  local repo=$1 ruleset=$2 id=${3:-} name
  name=$(jq -r .name <<<"$ruleset")
  [ -n "$id" ] || id=$(ruleset_id "$repo" "$name")
  if [ -n "$id" ]; then
    api -X PUT "repos/$repo/rulesets/$id" --silent --input - <<<"$ruleset"
    echo "  ruleset $name updated"
  else
    api -X POST "repos/$repo/rulesets" --silent --input - <<<"$ruleset"
    echo "  ruleset $name created"
  fi
}

for r in "${repos[@]}"; do
  echo "== $r"
  gh api "repos/$r" --silent || die "no repository $r, or no access to it"

  # Default branch, merge settings, wiki.
  api -X PATCH "repos/$r" --silent \
    -f default_branch=dev \
    -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
    -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY \
    -F delete_branch_on_merge=true -F allow_auto_merge=true -F allow_update_branch=true \
    -F has_wiki=false

  # Secret scanning and push protection: free on public repositories.
  api -X PATCH "repos/$r" --silent --input - <<'EOF'
{ "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" } } }
EOF
  api -X PATCH "repos/$r" --silent --input - <<'EOF' || warn "non-provider patterns unavailable"
{ "security_and_analysis": { "secret_scanning_non_provider_patterns": { "status": "enabled" } } }
EOF

  # Dependabot alerts, security updates, private vulnerability reporting.
  api -X PUT "repos/$r/vulnerability-alerts" --silent
  api -X PUT "repos/$r/automated-security-fixes" --silent
  api -X PUT "repos/$r/private-vulnerability-reporting" --silent

  # CodeQL default setup: TypeScript and the workflows themselves.
  api -X PATCH "repos/$r/code-scanning/default-setup" --silent --input - <<'EOF' || warn "CodeQL default setup failed"
{ "state": "configured", "languages": ["javascript-typescript", "actions"], "query_suite": "default" }
EOF

  # Actions: GitHub's own, verified creators', and pnpm's setup action only.
  api -X PUT "repos/$r/actions/permissions" --silent -F enabled=true -f allowed_actions=selected
  api -X PUT "repos/$r/actions/permissions/selected-actions" --silent --input - <<'EOF'
{ "github_owned_allowed": true, "verified_allowed": true, "patterns_allowed": ["pnpm/action-setup@*"] }
EOF

  # The label every dependabot.yml entry gives its pull requests; Dependabot can't create it.
  if $dry; then
    echo "gh label create dependencies -R $r --color 0366d6 --description '…' --force"
  else
    gh label create dependencies -R "$r" --color 0366d6 \
      --description 'Pull requests that update a dependency file' --force
  fi

  # CI's check is required once it has passed on dev, and once required it stays, whatever dev's
  # latest run did, as the PUT replaces the whole ruleset.
  branches=$branches_ruleset
  branches_id=$(ruleset_id "$r" branches)
  required=false
  if [ -n "$branches_id" ] && [ "$(gh api "repos/$r/rulesets/$branches_id" \
    --jq '[.rules[].type] | index("required_status_checks") != null')" = true ]; then
    required=true
  else
    # gh prints a 404's body, so a failed lookup (no ci.yml) counts as no runs.
    passed=$(gh api "repos/$r/actions/workflows/ci.yml/runs?branch=dev&status=success&per_page=1" \
      --jq .total_count 2>/dev/null) || passed=0
    [ "$passed" -gt 0 ] && required=true
  fi
  if $required; then
    branches=$(jq --argjson check "$required_check" '.rules += [$check]' <<<"$branches_ruleset")
  else
    warn "CI has not passed on dev yet: check not required here; rerun once it has"
  fi
  put_ruleset "$r" "$branches" "$branches_id"
  put_ruleset "$r" "$tags_ruleset"

  # The trusted publisher on npmjs.com names this environment, so only a run for a matching tag
  # can publish.
  if [ -n "$npm_pattern" ]; then
    api -X PUT "repos/$r/environments/npm" --silent --input - <<'EOF'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
EOF
    # gh prints a 404's body, so a failed lookup (an environment not created yet) counts as none.
    existing=$(gh api "repos/$r/environments/npm/deployment-branch-policies" \
      --jq ".branch_policies[]? | select(.name == \"$npm_pattern\" and .type == \"tag\") | .id" \
      2>/dev/null) || existing=''
    if [ -z "$existing" ]; then
      api -X POST "repos/$r/environments/npm/deployment-branch-policies" --silent \
        -f name="$npm_pattern" -f type=tag
    fi
    echo "  npm environment deploys from $npm_pattern tags"
  fi
done

if $dry; then echo "== Nothing changed: rerun with --apply to make these calls"; fi
