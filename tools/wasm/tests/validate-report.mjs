import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { verifyCases } from './results.mjs'
import { archiveIdentity } from './archive.mjs'

if (process.argv.length !== 4) throw Error('Usage: node validate-report.mjs REPORT ARCHIVE_DIR')
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
verifyCases(report.cases)
assert.deepEqual(report.limits, { timeoutMs: 10000, outputBytes: 1048576 }, 'Unexpected comparison limits')
const expected = archiveIdentity(process.argv[3], report.toolchain?.node)
assert.equal(expected.revision, report.revision, 'Report revision differs from archive')
assert.deepEqual(report.toolchain, expected, 'Unexpected toolchain or limits')
