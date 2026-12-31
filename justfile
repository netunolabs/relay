# A non-interactive shell may have no `node`: the newest v26 from nvm goes first in PATH.
# `_node` checks the version.
export PATH := `d=$(ls -d "$HOME"/.nvm/versions/node/v26.* 2>/dev/null | sort -V | tail -1); printf %s "${d:+$d/bin:}$PATH"`

_default:
    @just --justfile {{ quote(source_file()) }} --list --unsorted

# Installs the dependencies.
[group("run")]
install: _node
    pnpm install --frozen-lockfile

[doc("The Worker in `wrangler dev`, the reference API and the test page on :8790, with keys that live only as long as they do")]
[group("run")]
dev port="8790": _deps
    PORT={{ quote(port) }} node e2e/src/dev.ts

[doc("`relay start` from the source, with the rooms in `packages/cli/.relay`: `just start --mode none`. The inspect screen needs `just screen` first")]
[group("run")]
[positional-arguments]
start *args: _deps
    cd packages/cli && exec node src/bin.ts start "$@"

# Builds the `relay inspect` screen, which `start` serves.
[group("run")]
screen: _deps
    pnpm --filter @netunolabs/relay-inspect build

# Lint, types, tests, builds and the local e2e. CI runs this and `outside`.
[group("quality")]
check: lint typecheck test build e2e
    @echo "[check] ok"

# Lint and formatting (Biome), without changing anything.
[group("quality")]
lint: _deps
    pnpm lint

# The types (TypeScript) of each package.
[group("quality")]
typecheck: _deps
    pnpm typecheck

[doc("The tests of each package. Those of the Worker run in `workerd`. Only some: `just test worker cli`")]
[group("quality")]
test *packages: _deps
    pnpm -r --workspace-concurrency=1 --fail-if-no-match {{ append("'", prepend("--filter='./**/", packages)) }} test

# Builds the inspect screen, and the Worker without deploying it.
[group("quality")]
build: _deps screen
    cd packages/worker && WRANGLER_SEND_METRICS=false pnpm exec wrangler deploy --dry-run --outdir .wrangler/build

[doc("The deploy smoke and the room scenarios, in `wrangler dev`, in all three modes. `MODE=none|embedded|api` runs only one")]
[group("quality")]
e2e: _deps
    node e2e/src/local.ts

[doc("The scenarios that need a browser, in the installed Chrome, in the mode of `MODE` (`api` by default). Not in `check`: `just browser [part of the name]`")]
[group("quality")]
browser name="": _deps
    node e2e/src/browser.ts {{ if name == "" { "" } else { quote(name) } }}

[doc("The three packages as whoever installs them gets them, checked, with the `.tgz` in `dist/`. `--names` accepts the current public names, and `--notices` the third-party code they carry")]
[group("quality")]
[positional-arguments]
pack *args: _deps
    node scripts/src/pack.ts "$@"

[doc("The proof from the outside: the `.tgz` installed with `npm` in a folder outside this one, in Chrome, in Node and on a fake Cloudflare. Only one: `just outside react|inspect|inspect-api|api|deploy|template`. `SHOTS=<folder>` keeps the screenshots")]
[group("quality")]
outside name="": pack
    node e2e/src/outside.ts {{ if name == "" { "" } else { quote(name) } }}

[doc("The pages against the packages: links, public names, commands and marked samples. `--unmarked` lists the samples that nobody marked")]
[group("quality")]
[positional-arguments]
docs *args: pack
    node scripts/src/docs.ts "$@"

# The Terraform module: format, types and tests, with a fake Cloudflare.
[group("quality")]
terraform:
    terraform -chdir=terraform fmt -check -recursive
    terraform -chdir=terraform init -backend=false -input=false
    terraform -chdir=terraform validate
    terraform -chdir=terraform test

# Known vulnerabilities in what ships. Not in `check`: it depends on the registry.
[group("quality")]
audit: _node
    pnpm audit --prod --audit-level moderate

# Fixes what Biome can fix on its own.
[group("quality")]
format: _deps
    pnpm format

# The actionlint image, which already has shellcheck, by version and digest.
actionlint_image := "rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667"

# Files go by name, new ones included: in an empty folder, actionlint would
# pass without checking anything.
[doc("The workflows with actionlint and the .sh files with shellcheck, in Docker")]
[group("quality")]
ci-lint:
    docker run --rm -v "$PWD:/repo:ro" -w /repo {{ actionlint_image }} $(git ls-files --cached --others --exclude-standard '.github/workflows/*.yml')
    docker run --rm -v "$PWD:/repo:ro" -w /repo --entrypoint shellcheck {{ actionlint_image }} -S warning $(git ls-files --cached --others --exclude-standard '*.sh')

# The gitleaks image, by version and digest: a tag can be moved.
gitleaks_image := "zricethezav/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"

[doc("Secrets in the commits, with gitleaks in Docker: `just secrets-scan [<base> <head>]`")]
[group("quality")]
secrets-scan base="" head="":
    #!/usr/bin/env bash
    set -euo pipefail
    base={{ quote(base) }}
    head={{ quote(head) }}
    here=$(git rev-parse --show-toplevel)
    # In a worktree, .git is a file that points to the main repository.
    common=$(git rev-parse --path-format=absolute --git-common-dir)
    if [[ -n "$base" ]]; then
      range=("--log-opts=$base..$head")
      expected=$(git rev-list --count "$base..$head")
    else
      range=()
      expected=$(git rev-list --count --all)
    fi
    if [[ "$expected" == 0 ]]; then
      echo "[secrets] no commits to scan"
      exit 0
    fi
    log=$(mktemp)
    trap 'rm -f "$log"' EXIT
    set +e
    docker run --rm \
      -v "${here}:${here}:ro" -v "${common}:${common}:ro" -w "${here}" \
      -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
      {{ gitleaks_image }} git --redact --verbose --no-banner --config "${here}/.gitleaks.toml" \
      ${range[@]+"${range[@]}"} "${here}" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}
    set -e
    # If git fails in the container, gitleaks scans zero commits and exits with 0.
    plain=$(tr -d '\033' <"$log" | sed -E 's/\[[0-9;]*m//g')
    scanned=$(sed -nE 's/.* ([0-9]+) commits scanned.*/\1/p' <<<"$plain" | tail -n 1)
    if grep -q ' ERR ' <<<"$plain" || [[ "${scanned:-0}" == 0 ]]; then
      echo "[secrets] gitleaks did not scan the commits (expected: $expected)" >&2
      exit 1
    fi
    exit "$status"

# Writes the note of a change for the next release, in `.changeset/`.
[group("release")]
[positional-arguments]
changeset *args: _deps
    pnpm exec changeset "$@"

# Refuses a changeset that would publish the wrong version, or nothing.
[group("release")]
changesets: _deps
    node scripts/src/release.ts check

[doc("Opens the pull request of the next release, or updates it. Its merge publishes")]
[group("release")]
release:
    bash scripts/release/open.sh

# Turns the waiting changesets into a version, in every file that says it. `just release` runs this.
[group("release")]
version: _deps
    pnpm exec changeset version
    node scripts/src/release.ts sync

[doc("The version that the waiting changesets lead to, or nothing")]
[group("release")]
release-next: _deps
    @node scripts/src/release.ts next

[doc("What `release.yml` has to do with this commit, as lines for `$GITHUB_OUTPUT`")]
[group("release")]
release-state: _deps
    @node scripts/src/release.ts state

[doc("Once, by a maintainer: publishes 0.0.0 on npm and lets release.yml publish the next ones. `--dry-run` only shows it")]
[group("release")]
[positional-arguments]
first-publish *flags: pack
    bash scripts/release/first-publish.sh "$@"

# Applies the settings of the GitHub repository: merges, rulesets, actions, environments and security.
[group("release")]
github-settings:
    bash scripts/release/github-settings.sh

[group("internal")]
_node:
    @node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a===26&&b>=13?0:1)' 2>/dev/null || { echo "The relay needs Node 26, version 26.13 or newer. Run: nvm install 26" >&2; exit 1; }
    @want=$(node -p 'require("./package.json").packageManager.split("@")[1]'); test "$(pnpm --version 2>/dev/null)" = "$want" || { echo "The relay needs pnpm $want. Run, on Node 26: npm i -g pnpm@$want" >&2; exit 1; }

# Installs only when `node_modules` is missing or older than the lockfile. It speaks on stderr: the
# output of some recipes is data.
[group("internal")]
_deps: _node
    #!/usr/bin/env bash
    set -euo pipefail
    if [ ! -d node_modules ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
      pnpm install --frozen-lockfile >&2
    fi
