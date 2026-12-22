export class DuplicateKey extends Error {}
export function parseUnique(text: string): unknown {
    // JSON.parse keeps only the last value for each key
    const stack: Set<string>[] = []
    let i = 0
    while (i < text.length) {
        const c = text[i]
        if (c === '"') {
            const start = i++
            while (i < text.length) {
                if (text[i] === '\\') i += 2
                else if (text[i++] === '"') break
            }
            const token = text.slice(start, i)
            let j = i
            while (/\s/.test(text[j] ?? '')) j++
            if (text[j] === ':' && stack.length) {
                const key = JSON.parse(token) as string
                const current = stack[stack.length - 1]!
                if (current.has(key!)) throw new DuplicateKey(key)
                current.add(key!)
            }
            continue
        } else if (c === '{') stack.push(new Set())
        else if (c === '}') stack.pop()
        i++
    }
    return JSON.parse(text)
}
