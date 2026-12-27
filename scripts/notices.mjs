import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
let s =
  'Relaydesk third-party notices\n\nThe following notices apply to production dependencies. Some packages are transitive build inputs or optional, depending on the platform.\n'
for (const [key, pkg] of Object.entries(lock.packages)) {
  if (!key || pkg.dev || pkg.optional) continue
  if (key === 'node_modules/werift' && pkg.version === '0.29.4') {
    s += '\n\n======== werift ' + pkg.version + ' · MIT ========\n\n'
    s +=
      'Source https://github.com/shinyoshiaki/werift-webrtc/tree/9d821491371cfac409bce57d607f5481d2bc3407\n'
    s +=
      readFileSync('docs/werift-LICENSE.txt', 'utf8') +
      '\n' +
      readFileSync(join(key, 'THIRD_PARTY_LICENSES_LIBWEBRTC.txt'), 'utf8')
    continue
  }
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
writeFileSync(
  'THIRD-PARTY-NOTICES.txt',
  s.replace(/[ \t]+(?=\r?$)/gm, '').replaceAll('\r\n', '\n') + '\n',
)
