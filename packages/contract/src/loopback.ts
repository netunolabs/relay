/** The names a computer calls itself by. */
export const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"]

/** Whether the URL is on this computer. Every browser resolves `*.localhost` to it. */
export function isLoopback(url: URL | null): boolean {
  const { hostname = "" } = url ?? {}
  return LOOPBACK.includes(hostname) || hostname.endsWith(".localhost")
}
