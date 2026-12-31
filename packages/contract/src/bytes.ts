export function toBase64(bytes: Uint8Array): string {
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export const toBase64Url = (b: Uint8Array): string =>
  toBase64(b).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")

export const fromBase64Url = (s: string): Uint8Array<ArrayBuffer> =>
  fromBase64(s.replaceAll("-", "+").replaceAll("_", "/"))
