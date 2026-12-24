import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { buildCoverage, fingerprint } from './lib/inventory.ts'
import { lock } from './lib/sources.ts'
import { requireEvidence } from './lib/data.ts'

const [dir, file, ...rest] = process.argv.slice(2)
if (!dir || !file || rest.length) throw new Error('Provide SOURCES and a new OUTPUT file')
const rows = buildCoverage(resolve(dir))
requireEvidence(fingerprint(rows) === lock.inventorySha256, 'Source fingerprint mismatch')
writeFileSync(file, '[\n  ' + rows.map((row) => JSON.stringify(row)).join(',\n  ') + '\n]\n', { flag: 'wx' })
console.log(JSON.stringify({ ids: rows.length, fingerprint: fingerprint(rows) }))
