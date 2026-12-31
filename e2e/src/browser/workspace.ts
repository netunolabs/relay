import { type TreeNode, workspaceRoom } from "../api/tree.ts"
import { same } from "../steps.ts"
import { keepShell, OFFLINE, type Screen } from "./screen.ts"
import type { Scenario } from "./stage.ts"

const pageOf = (id: string, parent: string | null = null): TreeNode => ({
  ...{ id, parent, kind: "page", name: id },
})

/** A screen that dropped would read the tree when it comes back, and hide an event that never arrived. */
function staysIn(workspace: string, ...screens: Screen[]) {
  const room = workspaceRoom(workspace)
  for (const { name, tickets } of screens) {
    const count = tickets.filter((asked) => asked === room).length
    same(count, 1, `the tickets of ${name} for the workspace room`)
  }
}

export const moving: Scenario = async ({ open, backstage, workspace }) => {
  await backstage.tree.add(workspace, pageOf("agenda"))
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  const both = [ana, bia]
  await Promise.all(both.map((s) => s.finds("home", "ana", "bia")))

  await ana.link("agenda").click()
  await Promise.all(
    both.flatMap((s) => [s.finds("home", "bia"), s.finds("agenda", "ana")]),
  )
  await ana.page.getByRole("heading", { name: "agenda", level: 1 }).waitFor()
  await ana.ready()
  await ana.type("only on the agenda")
  const carla = await open("carla", { page: "agenda" })
  await carla.sees("only on the agenda")
  const all = [ana, bia, carla]
  await Promise.all(all.map((s) => s.finds("agenda", "ana", "carla")))
  await bia.here("ana").waitFor({ state: "detached" })
  same(await bia.text(), "", "the doc of the other page")

  await ana.page.goBack()
  await Promise.all(
    all.flatMap((s) => [
      s.finds("home", "ana", "bia"),
      s.finds("agenda", "carla"),
    ]),
  )
  await carla.page.close()
  await Promise.all(both.map((s) => s.finds("agenda")))
  staysIn(workspace, ana, bia, carla)
}

export const growing: Scenario = async ({ open, backstage, workspace }) => {
  const [ana, bia] = await Promise.all([open("ana"), open("bia")])
  const leo = await open("leo", { level: "read" })
  const all = [ana, bia, leo]
  const show = (name: string) =>
    Promise.all(all.map((s) => s.link(name).waitFor()))
  await show("home")
  await ana.names("Agenda", "Create page")
  await show("Agenda")
  await ana.link("Agenda").click()
  await ana.names("May agenda", "Rename this one")
  await show("May agenda")
  for (const s of all) same(await s.link("Agenda").count(), 0, "the old name")
  await Promise.all([
    ana.names("From ana", "Create page"),
    bia.names("From bia", "Create page"),
  ])
  await Promise.all([show("From ana"), show("From bia")])
  // The change may not come from a screen: it can be an agent, or another app.
  const folder = pageOf("campaigns")
  await backstage.tree.add(workspace, { ...folder, kind: "folder" })
  await backstage.tree.add(workspace, pageOf("summer", folder.id))
  await show("summer")
  same(
    await leo.page.getByLabel("Page name").count(),
    0,
    "the read-only person",
  )
  staysIn(workspace, ...all)
}

export const returning: Scenario = async (stage) => {
  const { open, computer, backstage, workspace } = stage
  await backstage.tree.add(workspace, pageOf("agenda"))
  const hers = await computer()
  await keepShell(hers)
  const [ana, bia] = [await open("ana", { on: hers }), await open("bia")]
  await ana.finds("home", "ana", "bia")
  await hers.setOffline(true)
  await ana.says("Workspace connection", OFFLINE)
  await backstage.tree.rename(workspace, "agenda", "May agenda")
  await bia.names("Ideas", "Create page")
  await bia.link("May agenda").click()
  await bia.finds("May agenda", "bia")
  same(await ana.link("agenda").count(), 1, "what ana still sees, offline")
  // Nothing else changes from here on: only coming back makes her screen read again.
  await hers.setOffline(false)
  await Promise.all([
    ana.link("Ideas").waitFor(),
    ana.finds("May agenda", "bia"),
    ana.finds("home", "ana"),
  ])
  same(await ana.link("agenda").count(), 0, "the old name")
}
