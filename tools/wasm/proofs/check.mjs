import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = import.meta.dirname
const checker = resolve(root, '../../../antt/target/debug/antt')
const work = mkdtempSync(join(tmpdir(), 'rattle-constant-'))

try {
    const file = join(work, 'constant.wasm')
    execFileSync('wat2wasm', [join(root, 'constant.wat'), '-o', file])
    const bytes = readFileSync(file)
    const run = (input) => new WebAssembly.Instance(new WebAssembly.Module(input)).exports.x()
    assert.equal(run(bytes), 42)
    const changed = Buffer.from(bytes)
    const position = changed.indexOf(Buffer.from([65, 42, 33, 0]))
    assert.notEqual(position, -1)
    changed[position + 1] = 43
    assert.equal(run(changed), 43)
    mkdirSync(join(work, 'src'))
    const mounts = {
        WasmModel: join(root, 'model'),
        RattleWasmOutput: join(root, 'output'),
        native: resolve(root, '../../../antt/lib/native'),
        std: resolve(root, '../../../antt/lib')
    }
    writeFileSync(
        join(work, 'antt-project.json'),
        JSON.stringify({
            name: 'CrossCheck',
            mounts,
            'native-extensions': ['nat', 'char', 'string']
        })
    )
    writeFileSync(
        join(work, 'src/Lib.antt'),
        `
from Prim.Native.Nat use ℕ
from RattleWasmOutput.Constant use Refines, refines, check
from WasmModel.Decode use decode-module, then-check
from WasmModel.Machine use accepted, i32-val
from WasmModel.Module use run-export, execution-finished
from WasmModel.Scalar use normalize, w32
from native.Decide use dec_lt, ℕ_discrete
from std.List use List, List-discrete, [], ◌∷◌
from std.Option use none
from std.Path use refl, ◌≡◌

abbrev bytes : List ℕ
bytes = [ ${bytes.join(', ')} ]

pub source-result : Refines bytes 120 42
source-result = refines 120 42 omega omega

pub execution :
    then-check (decode-module bytes) (λ m. run-export 16 m [ 120 ] [])
      ≡ accepted (execution-finished [ i32-val (normalize w32 42) ])
unfolding then-check decode-module run-export
execution = refl

pub rejects-change : check [ ${changed.join(', ')} ] 120 42 ≡ none
unfolding check List-discrete ℕ_discrete dec_lt
rejects-change = refl
`
    )
    execFileSync(checker, ['check', '--no-cache', 'src'], { cwd: work, stdio: 'inherit' })
} finally {
    rmSync(work, { recursive: true, force: true })
}
