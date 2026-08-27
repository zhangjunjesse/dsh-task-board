/**
 * Post-build gate: fail loudly when a half is missing from `lib/`.
 *
 * A plugin that ships only the node half loads without its tab and gives no
 * error — the shell simply has no bundle to inject. Asserting both halves plus
 * their type entry points here turns that silent degradation into a build
 * failure, which is the only place it is cheap to notice.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** Every artifact the package's `exports` map promises a consumer. */
const REQUIRED = [
  'lib/index.js',
  'lib/client.js',
  'lib/types/index.d.ts',
  'lib/types/client/index.d.ts',
]

const missing = REQUIRED.filter((rel) => !existsSync(join(root, rel)))
if (missing.length) {
  throw new Error(`missing build artifacts: ${missing.join(', ')}`)
}

const empty = REQUIRED.filter((rel) => statSync(join(root, rel)).size === 0)
if (empty.length) {
  throw new Error(`empty build artifacts: ${empty.join(', ')}`)
}

// The shell resolves the bundle by package name; a mismatch loads nothing.
const client = readFileSync(join(root, 'lib/client.js'), 'utf8')
if (!client.includes(`id: ${JSON.stringify(pkg.name)}`)) {
  throw new Error(`lib/client.js does not declare id ${pkg.name}`)
}

console.log(`artifacts ok: ${REQUIRED.join(', ')}`)
