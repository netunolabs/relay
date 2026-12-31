const TRACE = "https://www.cloudflare.com/cdn-cgi/trace"
const PATIENCE_MS = 2_000

/**
 * The city this object runs in, or `null`: a bad network does not hold up whoever asks for the
 * rest.
 */
export async function coloHere(): Promise<string | null> {
  const cut = new AbortController()
  const timer = setTimeout(() => cut.abort(), PATIENCE_MS)
  try {
    const res = await fetch(TRACE, { signal: cut.signal })
    return /colo=(\w+)/.exec(await res.text())?.[1] ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
