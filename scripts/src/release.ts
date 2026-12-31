import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { RELAY } from "./packages.ts"
import { flawOf, nextVersion, waiting } from "./release/changesets.ts"
import { notesOf } from "./release/notes.ts"
import { sync, versionHere } from "./release/sync.ts"

const say = (line: string) => process.stdout.write(`${line}\n`)
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: RELAY, encoding: "utf8" }).trim()

const WORKS: Record<string, () => void> = {
  /** Refuses a changeset that would publish the wrong version, or nothing. */
  check() {
    const flaws = [...waiting()].flatMap(([file, text]) => {
      const flaw = flawOf(text)
      return flaw ? [`.changeset/${file}: ${flaw}`] : []
    })
    for (const flaw of flaws) console.error(flaw)
    if (flaws.length) process.exitCode = 1
    else say(`[changesets] ok, ${waiting().size} waiting`)
  },

  sync() {
    const version = versionHere()
    const files = sync(version)
    say(`[version] ${version}, also in ${files.join(", ") || "no other file"}`)
  },

  next() {
    const next = nextVersion(versionHere(), [...waiting().values()])
    if (next) say(next)
  },

  /** For `release.yml`: what this commit has to release. */
  state() {
    const version = versionHere()
    const tag = `v${version}`
    // A tag on this very commit means that a run stopped halfway: it goes on from there.
    const isDone =
      git("tag", "--list", tag) !== "" &&
      !git("tag", "--points-at", "HEAD").split("\n").includes(tag)
    // 0.0.0 is where the versions start, and a person publishes it. A dry run always has a version.
    const isOut = version === "0.0.0" || isDone
    say(`version=${isOut && process.env.DRY_RUN !== "true" ? "" : version}`)
    const end = randomUUID()
    say(`notes<<${end}\n${notesOf(version)}${end}`)
  },

  notes() {
    process.stdout.write(notesOf(versionHere()))
  },
}

const [name = ""] = process.argv.slice(2)
const work = Object.hasOwn(WORKS, name) ? WORKS[name] : undefined
if (!work) throw new Error(`use one of ${Object.keys(WORKS).join(", ")}`)
work()
