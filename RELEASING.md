# Releasing

Nobody publishes by hand. You open the pull request of a release with one command, and merging it publishes:

```sh
just release
```

## How a release happens

`@netunolabs/relay`, `@netunolabs/relay-client` and `@netunolabs/relay-server` always have the same version, even when only one changed.

1. **`just release`** reads `main` on GitHub, and not your folder. With [Changesets](https://github.com/changesets/changesets), it turns the [notes that wait](CONTRIBUTING.md#say-what-changed) in `.changeset/` into the next version, in every file that says it, and into the three changelogs. Then it opens the pull request `chore: release`, from the branch `release`.
2. **You merge that pull request.** The push runs [`release.yml`](.github/workflows/release.yml), which does the rest.
3. **`release`**: this version has no tag yet. When the whole CI passes, the job creates the tag, such as `v0.1.0`, and the GitHub Release, with the three `.tgz` files that the CI tested.
4. **`npm`** publishes the same files, with [provenance](https://docs.npmjs.com/generating-provenance-statements). npm trusts this workflow, so the repository has no npm token.
5. **`installed`** installs the three from npm in an empty folder, on the oldest Node that the command accepts.

A `minor` note makes a minor version, and only `patch` notes make a patch. While the version is 0.x, `just changesets` refuses a `major`. For 1.0.0, take that rule out of `scripts/src/release/changesets.ts` in the pull request with the first `major` note.

What a new version means for a relay that is live is in [Update](docs/update.md) and in [Undo a deploy](docs/rollback.md). When a release needs something else from the people who use it, write that in the note.

## Before you merge a release

- Read the changelogs in the pull request as someone who only uses the packages. To fix a text, fix the note in `.changeset/` on `main`, and run `just release` again: it updates the pull request that is open. Do the same when another change merges first.
- Between the merge of a change and the release, `templates/cloudflare/` on `main` still installs the last version. If its `wrangler.jsonc` changed, release soon.

To see everything without publishing, start the workflow by hand. `dry-run` is on by default:

```sh
gh workflow run release.yml --ref main
```

On your computer, `just version` does to the files what the pull request does. Undo it with git.

## Check a release

```sh
npm view @netunolabs/relay version
npx --yes @netunolabs/relay@latest --version
npm view @netunolabs/relay dist.attestations.url
```

In order: the version on npm, a real install, and the provenance, which prints nothing when it is missing.

## When a job fails

Run it again from the page of the run, or with `gh run rerun <run-id> --failed`. Each job finds what the last attempt did and goes on from there.

| What failed | What to do |
| --- | --- |
| A job of the CI | Nothing was released. Run it again, or fix it in a new pull request: its push releases the same version |
| `release` | Run it again. If the GitHub Release exists, the job leaves it alone |
| `npm`: a package is not on npm yet | Do [the first publish](#the-first-publish), and then run the job again |
| `npm`: npm refuses the sign-in or the permission | The [permission](#the-first-publish) is missing or has expired. Create it again, and then run the job again |
| `npm`: the files are not found | Run all the jobs again, with `gh run rerun <run-id>` |
| `installed` | npm can take some minutes to show a version. If `npm view` shows it, run the job again |

A version is final: its tag, its GitHub Release and its npm packages cannot be replaced. When one is broken, merge a fix with a `patch` note, and warn the people who use it:

```sh
npm deprecate @netunolabs/relay@0.1.1 "Use 0.1.2: start fails on Windows"
```

## When the daily audit fails

[`audit.yml`](.github/workflows/audit.yml) runs `just audit` every day, with no push. `@netunolabs/relay` carries Yjs, jose and what the inspect screen uses, like React, already compiled. The audit of whoever installs it never shows an advisory about them: only ours does. GitHub e-mails whoever last changed the time in that file.

1. Run `just audit` on your computer. It says which package has the problem, and which version fixes it. If the registry did not answer, run the job again.
2. Raise that version in a pull request, with a `patch` note for each package that uses it. In the note, say what an attacker could do. For Yjs and jose, also say that a live relay gets the fix with `npx @netunolabs/relay deploy`.
3. Merge that pull request, and then the release. The fix is inside our package, so nobody gets it before that.

When the advisory is about something that the relay never does, add its `GHSA` id to `audit.ignore` in `pnpm-workspace.yaml`, and say why in the commit. Take it out when the update with the fix arrives.

GitHub turns the schedule off after 60 days with no activity in the repository. To turn it on again, open **audit** in the Actions tab.

## Set it up, once

In this order. The commands need the rights of an owner of the repository and of the `@netunolabs` scope on npm.

1. **The repository.** Create the public repository `netunolabs/relay`, and push `main` with the three packages at version `0.0.0`.
2. **The settings.** `just github-settings` sets the merges, the rulesets, the permissions of Actions, the `npm` environment and the security features. Run it again after a change in [`.github/rulesets/`](.github/rulesets) or in the script.
3. **npm.** Do [the first publish](#the-first-publish).
4. **The first release, within 2 days of step 3.** Run `just release`, and merge the pull request `chore: release v0.1.0`.

### The first publish

npm only trusts a workflow for a package that exists, so a person publishes `0.0.0`. It needs npm 11.15 or newer, an account with two-factor authentication, and a clean working tree on the commit of step 1.

```sh
npm login
just first-publish --dry-run
just first-publish
```

The command asks before it publishes, waits until npm shows each package, and then lets `release.yml` publish the next versions.

That permission expires when `release.yml` publishes nothing for 2 days. npm keeps the expired one, so remove it before you create another, for each package. `just first-publish` skips what is already there:

```sh
npm trust list @netunolabs/relay
npm trust revoke @netunolabs/relay --id=<trust-id>
just first-publish
```
