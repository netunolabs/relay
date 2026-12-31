import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { RELAY } from "../../src/packages.ts"

const read = (file: string) => readFileSync(join(RELAY, file), "utf8")
const FOLDER = ".github/workflows"
const WORKFLOWS = readdirSync(join(RELAY, FOLDER)).map(
  (name) => `${FOLDER}/${name}`,
)
const YAML = [...WORKFLOWS, ".github/actions/setup/action.yml"]
const CI = read(`${FOLDER}/ci.yml`)
const RELEASE = read(`${FOLDER}/release.yml`)

/** Each job, by its key, with its text. */
function jobsOf(workflow: string): Map<string, string> {
  const [, jobs = ""] = workflow.split(/^jobs:\n/m)
  const parts = jobs.split(/^ {2}([\w-]+):\n/m).slice(1)
  return new Map(
    parts.flatMap((key, at) => (at % 2 ? [] : [[key, parts[at + 1] ?? ""]])),
  )
}
const nameOf = (job = "") => /^ {4}name: (.+)$/m.exec(job)?.[1]

describe("the workflows", () => {
  test("pin every action by its SHA, with the version beside it", () => {
    const uses = YAML.flatMap((file) =>
      [...read(file).matchAll(/uses: (.+)$/gm)].map(([, what = ""]) => what),
    ).filter((what) => !what.startsWith("./"))
    assert.ok(uses.length > 10)
    for (const what of uses)
      assert.match(what, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
  })

  test("call only recipes that exist", () => {
    const recipes = execFileSync("just", ["--summary"], {
      cwd: RELAY,
      encoding: "utf8",
    }).split(/\s+/)
    const called = YAML.flatMap((file) =>
      [
        ...read(file).matchAll(
          /(?:run: |script: |^ +|then |else |\) )just ([\w-]+)/gm,
        ),
      ].map(([, recipe = ""]) => recipe),
    )
    assert.ok(called.length > 10)
    for (const recipe of called) assert.ok(recipes.includes(recipe), recipe)
  })

  test("start with no permission but reading, and use no secret", () => {
    assert.match(CI, /^permissions:\n {2}contents: read$/m)
    assert.match(RELEASE, /^permissions: \{\}$/m)
    assert.doesNotMatch(CI, /: write/)
    // Many organizations do not let a workflow open a pull request.
    assert.doesNotMatch(RELEASE, /pull-requests: write/)
    for (const file of YAML)
      assert.doesNotMatch(read(file), /secrets\.|pull_request_target/)
  })
})

describe("the check that the ruleset asks for", () => {
  const jobs = jobsOf(CI)
  const ready = jobs.get("ready")

  test("has the name that is in the ruleset", () => {
    const { rules } = JSON.parse(read(".github/rulesets/main.json")) as {
      rules: {
        parameters?: { required_status_checks?: { context: string }[] }
      }[]
    }
    const contexts = rules.flatMap(
      ({ parameters }) => parameters?.required_status_checks ?? [],
    )
    assert.deepEqual(
      contexts.map(({ context }) => context),
      [nameOf(ready)],
    )
  })

  test("waits for all the other jobs, and always runs", () => {
    const [, needs = ""] =
      /^ {4}needs:\n((?: {6}- [\w-]+\n)+)/m.exec(ready ?? "") ?? []
    const others = [...jobs.keys()].filter((key) => key !== "ready")
    assert.deepEqual(needs.match(/\w[\w-]*/g)?.sort(), others.sort())
    assert.match(ready ?? "", /^ {4}if: always\(\)$/m)
  })

  test("covers every package that has tests", () => {
    const tested = [...CI.matchAll(/packages: ([\w ]+)/g)].flatMap(
      ([, names = ""]) => names.trim().split(" "),
    )
    const folders = readdirSync(join(RELAY, "packages")).concat(
      "e2e",
      "scripts",
    )
    assert.deepEqual(tested.sort(), folders.sort())
  })
})
