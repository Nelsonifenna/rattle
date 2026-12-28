import { hash } from './data.ts'
import { CheckFailure } from './consumer.ts'

// Freeze the actual quantified types printed by antt-core --show, including
// the binders. The readable specifications live in the consumer project.
// The concrete input, budget and moves are checked separately per request.
const statements: Record<string, string> = {
    'TvmConsumer.P03.range': 'b83479fdc5459ca175ad7461a17c25bae5d62328c69c302c9cacb72c796c09bb',
    'TvmConsumer.P03.input': '9147dd861d95b84ba01bab25890ebd76e67f273a192723071c2058c02d6b37ba',
    'TvmConsumer.P03.admitted': 'eb3ed08d13d5de4d94765a14ecdfedc39287eeadb8e269f66d203b8f5353ced1',
    'TvmConsumer.P03.addition': '85744aebd4a54aaa3c8036ae8d65b05f5a687a3112e93c9dcf4f7d8acae9535b',
    'TvmConsumer.P03.finite': '242680c2e14ded0a9acb193aeee59422d6e195a5062c91c49836304c50a0f8a1',
    'TvmConsumer.P03.overflow': '0f96c384b70682371882f23a7d544b32dd8a0e1085de9ae812f498ddb45d4e30',
    'TvmConsumer.P03.exceptions': 'a70203207b2a8413330a6c5998f2896309d14aec77426a50c82a22ee5f227132',
    'TvmConsumer.P04.exists': '1632485303c7f400393857c70a090e5cb8a02f7aa02cd65ae9dc787afc4c919e',
    'TvmConsumer.P04.unique': 'ec8121456a974ddc187695ddf7c651aa490c8f0bfc8b65abb591470ae4ef9fa6',
    'TvmConsumer.P04.divide-iff': 'e896a458938829faa84cd89bb4cf0f08804d45f9a726f2bdbf2888b6e5eeb476',
    'TvmConsumer.P04.handler': 'fdd2b074c12fa2b85699e783aea5ba50b9367e603bc0256cf7647eb492c15033',
    'TvmConsumer.P04.prefix': 'e5a2d33be3d3da871ced49db3df2df46d8347e49248714466c29c425abf17057',
    'TvmConsumer.P05.from-model': 'e976865150ceffe49df3941e57c5a1a81217d975dcd8b995e42c22d3ec84af18',
    'TvmConsumer.P05.to-model': '78f2c774de0c2f5d961cf8681bf0f51499753c0b7b7eff6fc5422e0c95c56473',
    'TvmConsumer.P05.complete-step': '930a8e86784375345904f9d5ac4e9ff39b2657c65b8892ec09790d1d852fe59c',
    'TvmConsumer.P05.deterministic': '6cbabcbdcc18b70238b99217f0b95d052030900f1e090147b5b1ced333d4512c',
    'TvmConsumer.P05.sound': 'a723635f7ff3895faca8ec4b1196671ce282802dd7b0ce1c209c5786e0c80a62',
    'TvmConsumer.P05.preservation': '7763c633e06ac61118e5d8c1da574d2d35a188636de8643dacba059d10767f1f',
    'TvmConsumer.P05.checked': 'ee2fcda6295f537ef440791c5af5ddb410c9509e7b3f0049eb6d77806e1a976a',
    'TvmConsumer.Moves.instantiate': 'c58bea91a19effe97879c8a7a2e338d610aae82d7c5cffe602ea8f7ead64e8d8'
}

export const ruleRoots = Object.keys(statements)
export const instructionRoots = ruleRoots.filter((name) => !name.startsWith('TvmConsumer.Moves.'))

export function checkStatements(types: Map<string, string>) {
    for (const [name, digest] of Object.entries(statements)) {
        const actual = types.get(name)
        if (!actual || hash(actual) !== digest)
            throw new CheckFailure('core', 3, 'Wrong theorem type for ' + name)
    }
}

const inputStatements: Record<string, string> = {
    'TvmConsumer.P01.encoding': 'bec72ad695b2435c01e54741029eece90a170d60aacdc58a9413f53e7b71bdbc',
    'TvmConsumer.P01.accepted': 'bf092f4ca067a114c5857fd58043224655f6be65317eff35b13cddda1ae4f9c2',
    'TvmConsumer.P01.exact-length': '19bf7ac642a7b20cd138b8f388c53235c9f7d9ff86b9860d20b0ca16122c177d',
    'TvmConsumer.P01.round-trip': 'efecc04df874cc1b3d492027c7f116ef97b18ee97de1f0d1a5cfba7f60e8db5d',
    'TvmConsumer.P01.binding': '842848c71da9c25513f288ad36d5ab2e50b7e8456e47b1053f58efad1366dca3',
    'TvmConsumer.P01.instantiate': '8b96464cb9a5f1771c06f81238f8fb4c55007e4b847452c04e5948d53dbee5d2',
    'TvmConsumer.P02.reads': '864d44b36fa7880cbed3b13ccc5670c05996c978d68eb593ffa020daa86d8a4f',
    'TvmConsumer.P02.consumes': '36fb4c6934ef01d5cf6bb3c3b8f382ad5e3c79c2aaf64d4a0c1cc7c3dff1adb2',
    'TvmConsumer.P02.unique': '5cdc73d343239f257a73f8310f956aa1e046e37ba54b03349eced8d98210c9da',
    'TvmConsumer.P02.classify': '3a64af40c7198a78f3e96e866e0c12f9012c46dc3daabbc8d64048cc5f21abde',
    'TvmConsumer.P02.tiny-value': '3c9f84084f9a62167b03d5f456f885b9e2abeedceb8fc2d5b1fe1bf713b12968',
    'TvmConsumer.P02.signed-value': 'c1f76004fb8dd6b7c387d0fb0a1bbbf7f12aef7c911d1ff34ce2393d517270a1',
    'TvmConsumer.P02.exact': '74b51c0956ad6562826ec09d8907b1cd8b5f2ec575b2bd9a7cc0ba58b95486fa',
    'TvmConsumer.P02.serialized': '68cfc21ee68028f2deeb219659d5364152c29124d62af667f5d6bad56631e207',
    'TvmConsumer.P02.measure': 'c9e3684cde174dc8adf3f927f3ef4b085d122511a3c465f41316e70fdd0dc8e1',
    'TvmConsumer.P02.unique-stream': '4b9a217e8f4bcfa3d5da8551c55f07acc6222e739eccd566f76cec6b64a1ef58',
    'TvmConsumer.P02.unsupported': 'e56f4910c6c67de2353fd39878d10a6cc5fd2fa211a32d91e536af17c19df542',
    'TvmConsumer.P02.reject-suffix': 'e2df5f73cb70d2146637ae2736b18b9674b795c108c117aa4f4305689a9eee34',
    'TvmConsumer.P02.preflight': 'ea774969fb82d2ac1a2164ee63b32abe9358d91ac77fca4f12d4a3848430f8ef',
    'TvmConsumer.P02.instantiate': '606454e65e5f6e3b883c0a8ffd615d8d21a37f3ce5527ce7889e7524940d3df3'
}

// The gas, trace and observation statements and two independently maintained
// concrete conclusions are required together for every end-to-end judgment.
const runStatements: Record<string, string> = {
    'TvmConsumer.P06.reconcile': '6c2a3d7b1b45f6091b8fcbbe1aa27f46249dc15d78abf91a94ca92bbb5ad0772',
    'TvmConsumer.P06.short': 'e32bff4ec2a57f28fadc2eb9874af3668d1fe53569fecbc5eb712387bb907275',
    'TvmConsumer.P06.exact': '9d3ec50b1bd15f8904fce6dcf2845077d55f35aadcf3e1bade04e497b0db4820',
    'TvmConsumer.P06.transfer-boundary': 'fd44950d356fe6f99d8f3daf7c96357357f29b6da8aadf0794f2a0e11abdf990',
    'TvmConsumer.P06.return-boundary': 'ff01df15d4738a8bea36784a95706a09b61554159aa92788e8490b0d15afb004',
    'TvmConsumer.P06.conversion': '90524e5b1cce982db76450e8c70da7d2172e109c54a928bc592b5ce4f285d5c4',
    'TvmConsumer.P06.exits': '098a66c325bd4bdcd6b8e32f02989fc45d2b61fb3fb2a6fe6b6314ad9521690a',
    'TvmConsumer.P06.independent': 'afaf799d87aacfe0adbf60513be1e08d05068419f253ef8a907254e859fa5ac3',
    'TvmConsumer.P07.connect': '1fce5f453c07fc2f82c8c21cc9833bb2248c66a25fc9a8c9b0d644f0c7cb8bfe',
    'TvmConsumer.P07.validated': '22de6a9d77a732b94331d9a00f13c9f298da4c4f4b7d416deb88069bdfa121c8',
    'TvmConsumer.P07.prefixes': '904537b0b4e77b38eb373888957eca68d377fe9f898c3842c9a8fb46957f0c4f',
    'TvmConsumer.P07.stable': '613754017b62317fb0e8905bb6c8bee2115e6a88ddc91b6d59e311ad97c616c2',
    'TvmConsumer.P07.bound': '706493f94078f9a6bf3c7e7032a8e4a4e6503f0c28f8c7c3146daaac1d6a37db',
    'TvmConsumer.P07.terminates': '595ceef1acdb2d7fb680371d9a94ea5f20bb95a1ed914fad2aaf08f863748c2d',
    'TvmConsumer.P08.observation': '50e6df765c8fe68866fa0e364b112f303ca3db1fc3959e895713df34f37a57ac',
    'TvmConsumer.P09.instantiate': 'c2237635e4aeabed44b5b70351dc5378e1b14168c4b9e89ece395125a2718ec8',
    'TvmConsumer.Published.v01': '111bcffdc25b0d3fdeb7d1bf821f870e4c76f44b7cbbed4bb8b9f37141254400',
    'TvmConsumer.Published.v21': 'a3cb017618bde26229692ab40cc201177f64baacc18caf2f78d0c0109f9fc29f'
}
export const runRoots = Object.keys(runStatements)

// --show repeats dependencies across roots. Pin each module's sorted, distinct
// definitions and whole data blocks, including the header and constructor order.
const ruleDefinitions = {
    Moves: 'fe0105b6bef73107f2399e4a7d743260388283cc7b1c577105cfafb659cc5c44',
    P01: '415cb125d67cdbda76ec58ea33fc6d076cd28f01a31a04da088168ce46aaec4f',
    P02: 'cf16b3093ad71a996f842553d790705c893db7133ad8208632aa0a5536fbf398',
    P03: '98151905ac9088d9f9c8f4ac45015fbf68b3f0c0aeaac2fe123046151276b870',
    P04: '96b969f6622404d5b9196df4a4f83b5ccbc7d3d4966b92dd7109de13d2628235',
    P05: 'ad4be095c84353b0df5cc78a702e9a41523fbc98cc478b0efe67c38cea4f5218'
}
const runDefinitions = {
    ...ruleDefinitions,
    P06: '0357faee879b226b0ebbd6da2c5dab9490fcbe632b4f4ec7d0928b634dd3f825',
    P07: 'b91ab314e06b6f17e0aa4641a04ac88aab461391f9115ce3ef4305d425683e1c',
    P08: 'c064515976e84ba75cd93555e05971f9c01685fcefc327c7fb1b3ca54009ff1a',
    P09: 'dc37a9d9b5bf6a00906e827d1ec7a88414e885ba6b8bdbba71d046fa8d2334f4'
}

export function checkDefinitions(output: string, scope: 'rules' | 'run' = 'run') {
    const groups = new Map<string, Map<string, string>>()
    const lines = output.split('\n')
    for (let i = 0; i < lines.length; i++) {
        let declaration = lines[i]
        const match = /^(data )?"TvmConsumer\.(Moves|P0[1-9])\.([^"]+)" /.exec(declaration)
        if (!match) continue
        const [, data, module, name] = match
        if (data) {
            // antt-text prints each constructor and its type on an indented line.
            while (lines[i + 1]?.startsWith('  ')) declaration += '\n' + lines[++i]
        } else if (!declaration.startsWith('= ', match[0].length)) continue
        const group = groups.get(module) ?? new Map<string, string>()
        if (group.has(name) && group.get(name) !== declaration)
            throw new CheckFailure('core', 3, 'Conflicting definitions for ' + module + '.' + name)
        group.set(name, declaration)
        groups.set(module, group)
    }
    for (const [module, pin] of Object.entries(scope === 'rules' ? ruleDefinitions : runDefinitions)) {
        const group = groups.get(module)
        if (!group || hash([...group.values()].sort().join('\n') + '\n') !== pin)
            throw new CheckFailure('core', 3, 'Changed consumer predicate in ' + module)
    }
}

export function checkRunStatements(types: Map<string, string>, output: string) {
    checkStatements(types)
    for (const [name, digest] of Object.entries({ ...inputStatements, ...runStatements })) {
        const actual = types.get(name)
        if (!actual || hash(actual) !== digest)
            throw new CheckFailure('core', 3, 'Wrong theorem type for ' + name)
    }
    checkDefinitions(output)
}
