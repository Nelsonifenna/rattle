import { mkdirSync, readFileSync, rmSync, lstatSync, existsSync } from 'node:fs'
import { build, run } from './driver.mjs'

try {
    const command = process.argv[2]
    if (process.argv.length !== 3 || !['build', 'run'].includes(command))
        throw Error('Usage: rattle-wasm build | run')
    const out = '.rattle-wasm'
    if (!existsSync(out)) mkdirSync(out)
    if (!lstatSync(out).isDirectory()) throw Error('Expected a local output directory')
    for (const file of [
        'run.json',
        'stdout',
        ...(command === 'build' ? ['build.json', 'program.wasm', 'program.rtm', 'host.mjs'] : [])
    ])
        rmSync(out + '/' + file, { force: true })
    const source = readFileSync('main.rt')
    if (command === 'build') console.log(JSON.stringify(build(source, out)))
    else {
        const result = await run(source, out)
        process.stdout.write(result.stdout)
        console.error(result.reason)
        process.exitCode = result.code
    }
} catch (error) {
    console.error(error.message.slice(0, 600))
    process.exitCode = 2
}
