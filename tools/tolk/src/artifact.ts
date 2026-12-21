import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseUnique } from './json.ts'
import { ToolError } from './types.ts'

export function missingArtifact(name: string): never {
    const path = 'build/' + name
    throw new ToolError(5, 'TRACE_MISSING', 'Missing ' + path, { path })
}

export function readArtifact(build: string, name: string) {
    try {
        return readFileSync(join(build, name))
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') missingArtifact(name)
        const path = 'build/' + name
        throw new ToolError(5, 'TRACE_INVALID', 'Cannot read ' + path, { path })
    }
}

export function artifactJson(build: string, name: string) {
    const raw = readArtifact(build, name)
    try {
        const value = parseUnique(raw.toString('utf8'))
        if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, any>
    } catch {
        // Keep parser output and the local working path out of diagnostics
    }
    const path = 'build/' + name
    throw new ToolError(5, 'TRACE_INVALID', 'Expected a JSON object in ' + path, { path })
}
