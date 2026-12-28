// Runs after `next build`: Next's server.js becomes next-server.js, and server.js starts the live-screens front door.
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(web, process.env.NEXT_DIST_DIR || '.next', 'standalone')
const server = path.join(out, 'server.js')
const marker = '// hub-front-door'

if (!existsSync(server)) throw new Error(`no standalone server at ${server}`)
if (!readFileSync(server, 'utf8').startsWith(marker)) renameSync(server, path.join(out, 'next-server.js'))
copyFileSync(path.join(web, 'scripts', 'live-screens-proxy.mjs'), path.join(out, 'live-screens-proxy.mjs'))
writeFileSync(server, `${marker}
import('./live-screens-proxy.mjs')
  .then((m) => m.main(require('node:path').join(__dirname, 'next-server.js')))
  .catch((error) => { console.error(error); process.exit(1) })
`)
console.log('wrapped standalone server.js with the live-screens front door')
