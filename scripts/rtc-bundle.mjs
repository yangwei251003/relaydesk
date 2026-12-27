import { buildSync } from 'esbuild'
import { readFileSync } from 'node:fs'
const result = buildSync({
  stdin: { contents: "export { RTCPeerConnection } from 'werift'", resolveDir: process.cwd() },
  target: 'node24',
  platform: 'node',
  format: 'esm',
  minify: true,
  bundle: true,
  write: false,
  legalComments: 'inline',
  banner: {
    js: "import {createRequire as createRtcRequire} from 'node:module';const require=createRtcRequire(import.meta.url);",
  },
})
const meta = JSON.parse(readFileSync('node_modules/werift/package.json', 'utf8'))
export const rtcFiles = {
  'node_modules/werift/index.mjs': result.outputFiles[0].contents,
  'node_modules/werift/package.json': Buffer.from(
    JSON.stringify({
      name: 'werift',
      version: meta.version,
      type: 'module',
      license: meta.license,
      exports: './index.mjs',
    }),
  ),
  'node_modules/werift/LICENSE': readFileSync('docs/werift-LICENSE.txt'),
}
