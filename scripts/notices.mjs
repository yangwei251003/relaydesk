import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
let s =
  'Relaydesk third-party notices\n\nThe following notices apply to production dependencies. Some packages are transitive build inputs or optional, depending on the platform.\n'
for (const [key, pkg] of Object.entries(lock.packages)) {
  if (!key || pkg.dev || pkg.optional) continue
  const license = readdirSync(key).find((f) => /^(?:licen[cs]e|copying)(?:\.(?:md|txt))?$/i.test(f))
  if (!license) throw Error('Review licence for ' + key)
  s +=
    '\n\n======== ' +
    key.split('node_modules/').at(-1) +
    ' ' +
    pkg.version +
    ' · ' +
    pkg.license +
    ' ========\n\n'
  s += readFileSync(join(key, license), 'utf8').trim()
}
writeFileSync('THIRD-PARTY-NOTICES.txt', s + '\n')
