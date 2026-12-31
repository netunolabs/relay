import type { MiniflareWorkerConfig } from "miniflare"
import type { SecretName, WranglerConfig } from "../wrangler.ts"

type Bindings = NonNullable<MiniflareWorkerConfig["env"]>

/** What only makes sense in the cloud: to publish, to observe, and which secrets a deploy requires. */
const ONLY_THERE = new Set([
  ...["main", "workers_dev", "preview_urls", "upload_source_maps"],
  ...["send_metrics", "observability", "secrets"],
])

const asBinding = (value: unknown): Bindings[string] =>
  typeof value === "string"
    ? { type: "text", value }
    : { type: "json", value: value as never }

const named = <T>(
  all: T[],
  entry: (one: T) => [name: string, binding: Bindings[string]],
): Bindings => Object.fromEntries(all.map(entry))

/** The same config that the deploy sends to Cloudflare, in the shape that Miniflare reads. */
export function runtimeOf(
  wrangler: WranglerConfig,
  secrets: Record<SecretName, string>,
  code: string,
): MiniflareWorkerConfig {
  const { name, compatibility_date, compatibility_flags, ...others } = wrangler
  const { exports, vars, durable_objects, version_metadata, ...more } = others
  const { analytics_engine_datasets, ratelimits, ...rest } = more
  const strange = Object.keys(rest).find((field) => !ONLY_THERE.has(field))
  if (strange)
    throw new Error(
      `the wrangler.jsonc of the Worker has "${strange}", and \`relay start\` does not know how to set it up`,
    )
  return {
    name,
    compatibilityDate: compatibility_date,
    compatibilityFlags: compatibility_flags,
    manifest: {
      mainModule: "index.js",
      modules: { "index.js": { type: "esm", contents: code } },
    },
    exports: exports as MiniflareWorkerConfig["exports"],
    env: {
      ...named(durable_objects.bindings, ({ name: binding, class_name }) => [
        binding,
        { type: "durable-object", worker: name, exportName: class_name },
      ]),
      ...named(analytics_engine_datasets, ({ binding, dataset }) => [
        binding,
        { type: "analytics-engine-dataset", name: dataset },
      ]),
      ...named(ratelimits, ({ name: binding, namespace_id, simple }) => [
        binding,
        { type: "rate-limit", namespace: namespace_id, simple },
      ]),
      [version_metadata.binding]: { type: "version-metadata" },
      ...named(Object.entries({ ...vars, ...secrets }), ([key, value]) => [
        key,
        asBinding(value),
      ]),
    },
  }
}
