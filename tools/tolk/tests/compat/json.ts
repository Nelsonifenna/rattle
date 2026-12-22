import assert from 'node:assert/strict'

// Keep duplicate keys in the fixture until the driver reads them
export function prependRootFields(text: string, fields: string) {
    const root = /^\s*\{/.exec(text)
    assert(root, 'Expected a JSON object at the root of the fixture')
    const rest = text.slice(root[0].length)
    const separator = rest.trimStart().startsWith('}') ? '' : ','
    return root[0] + fields + separator + rest
}
