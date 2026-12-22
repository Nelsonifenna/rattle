export const criteria = {
    T01: [
        'Fresh single and pair projects in a path with spaces',
        'All declared traces match',
        'tests/acceptance.ts'
    ],
    T02: [
        'Synthetic Add at zero and the uint32 boundary',
        '403, maximum, 403 with unchanged data on rejection',
        'tests/limits/oracle.ts'
    ],
    T03: [
        'Synthetic stale, unauthorized, repeated and large IDs',
        '401 before 402, no sends or truncation',
        'tests/limits/oracle.ts'
    ],
    T04: [
        'Synthetic empty, malformed and unsupported message bodies',
        'Empty returns 0, malformed returns 400, invalid address or reference gives UNSUPPORTED',
        'tests/limits/oracle.ts'
    ],
    T05: ['Consecutive Add IDs 1, 2, 2', 'Two updates and one rejection', 'tests/compat/instances.ts'],
    T06: [
        'Synthetic unauthorized and repeated Forward',
        '401 and 402 with no delivery',
        'tests/limits/oracle.ts'
    ],
    T07: [
        'Successful and overflowing Relay calls',
        'One delivery on success, failed flag after the 403 bounce',
        'tests/acceptance.ts'
    ],
    T08: [
        'Synthetic stale, foreign, repeated and mismatched bounces',
        'Only a matching bounce changes the flag',
        'tests/limits/oracle.ts'
    ],
    T09: [
        'Two Counter addresses and reordered JSON keys',
        'Independent states and detection of a changed destination',
        'tests/compat/instances.ts'
    ],
    T10: [
        'Renumbered and incompatible ABI layouts',
        'Equivalent layouts accepted and incompatible layouts rejected',
        'tests/driver.test.ts'
    ],
    T11: [
        'Dependency cycle and return route',
        'Report the build cycle and finish the bounce',
        'tests/driver.test.ts'
    ],
    T12: [
        'Truncated traces and corrupted evidence',
        'Inconclusive before comparison',
        'tests/compat/replay.ts'
    ],
    T13: [
        'Decoder-only action failure, skipped compute and failed bounce',
        'Inconclusive with phase diagnostic',
        'tests/driver.test.ts'
    ],
    T14: ['Counter stores q + 1', 'Exit 4 with the same first mismatch on replay', 'tests/compat/report.ts'],
    T15: [
        'Individual Rattle mutations',
        'Each named proof fails before successful restoration',
        'tests/mutations/proof.sh'
    ],
    T16: [
        'Missing scope, altered trust inputs and executable',
        'Reject proof inputs and substituted executable',
        'tests/compat/coverage.ts'
    ],
    T17: [
        'Fresh and cached checks, body edit, width change and reviewed Add rename',
        'Rebuild only for a changed interface',
        'tests/compat/regenerate.ts'
    ],
    T18: [
        'Independent Toggle model and wrong flag update',
        'Check the model, reject the mutation and prove the restoration',
        'tests/compat/toggle'
    ],
    T19: [
        'Missing, incompatible, killed and timed out tools or tests',
        'Exit 5 for infrastructure, 1 for an assertion and 2 for empty cases',
        'tests/compat/failures.ts'
    ],
    T20: [
        'Installed archives and channel selection',
        'Matching revisions and checksums, both templates and legacy installation',
        'tests/compat/installer.sh'
    ]
}
