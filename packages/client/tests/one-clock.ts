// lib0 keeps `Date.now` when it loads, before the fake clock: undo would group the edits by the
// real one. This file loads first, in a `vi.hoisted`.
const real = Date
const now = Date.now.bind(Date)
Date.now = () => (globalThis.Date === real ? now() : globalThis.Date.now())
