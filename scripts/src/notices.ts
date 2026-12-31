import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { bundledIn } from "./bundled.ts"
import { COPIED } from "./copied.ts"
import { PACKAGES, type Package, RELAY } from "./packages.ts"

export const FILE = "THIRD_PARTY_NOTICES.md"

/** The builds that each package carries. */
const BUILDS: Record<string, string[]> = {
  ...{ client: ["client"], server: ["server"] },
  cli: ["cli", "inspect", "worker"],
}

interface Notice {
  names: string[]
  license: string
  links: string[]
  about?: string
  text: string
}

// Vite's file also has the licenses of what it bundles, and only one helper of it goes out here.
const INSIDE_VITE = /\n# Licenses of bundled dependencies\n[\s\S]*$/

const tidy = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replace(INSIDE_VITE, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "")

/** npm accepts `owner/repository` instead of the URL: it means GitHub. */
const linkOf = (repository: string) =>
  repository
    .replace(/^(?:github:)?([\w.-]+\/[\w.-]+)$/, "https://github.com/$1")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")

/** The license of an npm package, with the text that it requires. */
export function noticeIn(folder: string): Notice {
  const manifest = readFileSync(join(folder, "package.json"), "utf8")
  const { name, license, repository } = JSON.parse(manifest)
  // If there is a `NOTICE`, Apache-2.0 requires it too.
  const files = readdirSync(folder)
    .filter((file) => /^(licen[cs]e|notice)([.-].*)?$/i.test(file))
    .sort()
  if (!license || !repository || !files.some((file) => /^licen/i.test(file)))
    throw new Error(
      `${name} goes inside a package, and its license, license text or repository is missing`,
    )
  const texts = files.map((file) => readFileSync(join(folder, file), "utf8"))
  return {
    ...{ names: [name], license, text: tidy(texts.join("\n\n")) },
    links: [linkOf(repository.url ?? repository)],
  }
}

const NPM = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)/

/** The npm packages that these files came from: name and folder. */
const npmIn = (files: string[]) =>
  new Map(
    files.flatMap((file): [string, string][] => {
      const [folder, name] = NPM.exec(file) ?? []
      return folder && name ? [[name, folder]] : []
    }),
  )

/** One notice for all the packages with exactly the same license text. */
function joined(notices: Notice[]): Notice[] {
  const known = new Map<string, Notice>()
  for (const notice of notices) {
    const { names, links } = known.get(notice.text) ?? { names: [], links: [] }
    known.set(notice.text, {
      ...{ ...notice, names: [...names, ...notice.names] },
      links: [...new Set([...links, ...notice.links])],
    })
  }
  return [...known.values()]
}

function noticesOf(files: string[]): Notice[] {
  const npm = [...npmIn(files)]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, folder]) => noticeIn(join(RELAY, folder)))
  const isHere = (place: string) =>
    files.some((file) =>
      place.endsWith("/") ? file.startsWith(place) : file === place,
    )
  const copied = COPIED.filter((one) => one.files.some(isHere)).map(
    ({ name, link, license, about, text }): Notice => ({
      ...{ names: [name], license, links: [link], about, text: tidy(text) },
    }),
  )
  return [...joined(npm), ...copied]
}

const print = ({ names, license, links, about, text }: Notice) =>
  [
    `## ${names.join(", ")}`,
    `${license} · ${links.join(" · ")}`,
    ...(about ? [about] : []),
    `\`\`\`text\n${text}\n\`\`\``,
  ].join("\n\n")

const page = (who: string, notices: Notice[]) =>
  [
    "# Third-party notices",
    `${who} code from the projects below. Each one keeps its own license.`,
    ...notices.map(print),
  ]
    .join("\n\n")
    .concat("\n")

const filesOf = ({ folder }: Package) =>
  (BUILDS[folder] ?? []).flatMap(bundledIn)

/** The npm packages whose code a package carries, as `name@version`. */
export function carriedBy(one: Package): string[] {
  const folders = filesOf(one).flatMap((file) => NPM.exec(file)?.[0] ?? [])
  return [...new Set(folders)].map((folder) => {
    const manifest = readFileSync(join(RELAY, folder, "package.json"), "utf8")
    const { name, version } = JSON.parse(manifest)
    return `${name}@${version}`
  })
}

/** The projects whose code a package carries, by the name in the notice. */
export const othersIn = (one: Package): string[] =>
  noticesOf(filesOf(one)).flatMap(({ names }) => names)

/** The root notices: what the three packages carry, and what is only in the repository. */
export function rootNotices(): string {
  const copied = COPIED.flatMap(({ files }) => files)
  const gone = copied.filter((file) => !existsSync(join(RELAY, file)))
  if (gone.length)
    throw new Error(`copied.ts lists files that do not exist: ${gone}`)
  return page(
    "This repository, and the packages built from it, carry",
    noticesOf([...PACKAGES.flatMap(filesOf), ...copied]),
  )
}

// The `prepack` of each package runs this in its folder, after the builds.
if (import.meta.main) {
  const one = PACKAGES.find(({ folder }) => folder === basename(process.cwd()))
  if (!one)
    throw new Error("run this in the folder of one of the three packages")
  const notices = noticesOf(filesOf(one))
  const text = page(`\`${one.name}\` carries`, notices)
  if (notices.length) writeFileSync(FILE, text)
}
