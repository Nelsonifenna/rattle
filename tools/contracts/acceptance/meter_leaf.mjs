import assert from "node:assert/strict"
import {readFileSync} from "node:fs"

function load(path) {
  const wasm = new WebAssembly.Module(readFileSync(path))
  assert.deepEqual(WebAssembly.Module.imports(wasm), [])
  assert.deepEqual(WebAssembly.Module.exports(wasm), [{name: "charge", kind: "function"}])
  return new WebAssembly.Instance(wasm).exports.charge
}

const charge = load(process.argv[2])
const changed = load(process.argv[3])
assert.equal(charge(1000, 1, 1), 1)
assert.equal(changed(1000, 1, 1), 0)
const samples = JSON.parse(readFileSync(0, "utf8"))
console.log(JSON.stringify(samples.map(args => charge(...args) >>> 0)))
