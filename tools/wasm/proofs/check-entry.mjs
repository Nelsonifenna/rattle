import { checkEntry } from './entry.mjs'

if (process.argv.length !== 3) throw Error('Usage: node check-entry.mjs PROJECT')
console.log(JSON.stringify(await checkEntry(process.argv[2]), null, 2))
