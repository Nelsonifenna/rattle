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
