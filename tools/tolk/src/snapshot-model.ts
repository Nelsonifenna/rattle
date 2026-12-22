import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { compiler, digest } from './proof.ts'
import { ToolError } from './types.ts'

export function developmentModel(project: string, file: string, main: string, rule?: string) {
    const tool = compiler(project)
    const cwd = join(tool.root, 'rattle')
    const libraries = [
        'core',
        'os,core',
        'access,core,os',
        'heap,core,access,os',
        'global,core',
        'alloc,core,global',
        'std,core,access,alloc,global,heap,os'
    ]
    const args = [
        'build',
        '--unproved',
        '--threads',
        '4',
        '--crate-name',
        'oracle',
        '--output',
        file,
        '--library-crates',
        'core,os,access,heap,global,alloc,std',
        ...libraries.map((lib) => {
            const [name, ...deps] = lib.split(',')
            return [name + '=library/' + name + '/src/lib.rt', ...deps].join(',')
        })
    ]
    if (rule) args.push('rule=' + rule + ',core')
    args.push('oracle=' + main + ',core,std' + (rule ? ',rule' : ''))
    const r = spawnSync(join(cwd, 'build/rattle'), args, { cwd, encoding: 'utf8', timeout: 120000 })
    if (r.status !== 0 || r.error) throw new ToolError(5, 'MODEL_BUILD', r.stderr || String(r.error))
    return {
        revision: tool.revision,
        compiler: tool.hash,
        executable: digest(file),
        source: digest(main),
        rule: rule ? digest(rule) : undefined
    }
}
