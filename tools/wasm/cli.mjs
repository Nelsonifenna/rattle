import { certify, inspectMemory } from './proofs/certificate.mjs'
import { mkdirSync, readFileSync, rmSync, lstatSync, existsSync } from 'node:fs'
import { build, run } from './driver.mjs'

function outputDirectory() {
    const out = '.rattle-wasm'
    if (!existsSync(out)) mkdirSync(out)
    if (!lstatSync(out).isDirectory()) throw Error('Expected a local output directory')
    return out
}

async function main() {
    const command = process.argv[2]
    if (command === 'prove' || command === 'verify') {
        const verify = command === 'verify'
        const [option, dir] = process.argv.slice(3)
        if (process.argv.length !== 3 && !(verify && option === '--emit-antt' && process.argv.length === 5 && dir))
            throw Error('Usage: rattle-wasm prove | verify [--emit-antt NEW_DIR]')
        outputDirectory()
        console.log(JSON.stringify(await certify(process.cwd(), verify, dir)))
        return
    }
    const profile = process.argv[3]?.slice(2) ?? 'node'
    const adapter =
        command === 'build' &&
        profile === 'wasi' &&
        process.argv.length === 6 &&
        process.argv[4] === '--component'
            ? process.argv[5]
            : null
    if (
        (process.argv.length > 4 && !adapter) ||
        (process.argv[3] && !['--threads', '--wasi', '--ffi', '--library'].includes(process.argv[3])) ||
        (command === 'run' && profile === 'library') ||
        (command === 'check-memory' ? process.argv.length !== 3 : !['build', 'run'].includes(command))
    )
        throw Error(
            'Usage: rattle-wasm build [--threads | --wasi [--component ADAPTER] | --ffi | --library] | run [--threads | --ffi] | prove | verify | check-memory'
        )
    const out = outputDirectory()
    if (command === 'check-memory') console.log(JSON.stringify(inspectMemory(process.cwd())))
    else {
        for (const file of [
            'run.json',
            'stdout',
            ...(command === 'build'
                ? [
                      'certificate.json',
                      'index.html',
                      'program.wasi.wasm',
                      'program.component.wasm',
                      'program.component.wit',
                      'build.json',
                      'program.wasm',
                      'program.rtm',
                      'host.mjs'
                  ]
                : [])
        ])
            rmSync(out + '/' + file, { force: true })
        const source = readFileSync('main.rt')
        if (command === 'build') console.log(JSON.stringify(build(source, out, profile, adapter)))
        else {
            const result = await run(source, out, profile)
            process.stdout.write(result.stdout)
            console.error(result.reason)
            process.exitCode = result.code
        }
    }
}

try {
    await main()
} catch (error) {
    console.error(error.message.slice(0, 600))
    process.exitCode = 2
}
