#!/usr/bin/env node
import { main } from "./main.ts"

const code = await main(process.argv.slice(2))
// A connection left open would hold the process, and `exit` does not wait for the reader of a pipe.
for (const out of [process.stdout, process.stderr])
  await new Promise((done) => out.write("", done))
process.exit(code)
