const assert = require('node:assert/strict')
const { hash } = require('node:crypto')
const { readdirSync, readFileSync } = require('node:fs')

const perfect = ['error', { minScore: 1, aggregationMethod: 'pessimistic' }]

module.exports = {
  ci: {
    collect: {
      staticDistDir: './docs',
      url: ['http://localhost/'],
      numberOfRuns: 3,
      settings: {
        throttlingMethod: 'devtools',
        // Leave room for five quiet seconds after a cold Chrome start
        pauseAfterLoadMs: 10000,
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      },
    },
    assert: {
      assertions: {
        'categories:performance': perfect,
        'categories:accessibility': perfect,
        'categories:best-practices': perfect,
        'categories:seo': perfect,
        'csp-xss': perfect,
      },
    },
    upload: process.env.GITHUB_ACTIONS === 'true' ? { target: 'temporary-public-storage' } : undefined,
  },
}

// A stale hash would block the script or the stylesheet in Chrome
const html = readFileSync(__dirname + '/docs/index.html', 'utf8').replace(/\r\n?/g, '\n')
const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1]
assert(policy, 'Missing Content Security Policy in docs/index.html')
for (const tag of ['script', 'style']) {
  const block = html.match(new RegExp(`<${tag}>(.*?)</${tag}>`, 's'))?.[1]
  assert(block, `Missing inline ${tag} in docs/index.html`)
  const directive = `${tag}-src 'sha256-${hash('sha256', block, 'base64')}'`
  assert(policy.split(';').some(value => value.trim() === directive), `Set ${directive} in docs/index.html`)
}

// Lighthouse 13 reports csp-xss as informative even when the policy is missing
if (require.main === module) {
  const files = readdirSync('.lighthouseci').filter(file => /^lhr-.*\.json$/.test(file))
  assert.equal(files.length, module.exports.ci.collect.numberOfRuns, 'Expected one report per run')
  for (const file of files) {
    const report = JSON.parse(readFileSync('.lighthouseci/' + file, 'utf8'))
    const items = report.audits['csp-xss']?.details?.items
    assert(Array.isArray(items), `${file} has no csp-xss results`)
    for (const item of items) {
      const advice = item.description.startsWith('The page contains a CSP defined in a `<meta>` tag') ||
        item.description.startsWith("Consider adding `'unsafe-inline'`")
      assert(item.severity === 'Medium' && advice, `${file} csp-xss ${item.severity} ${item.description}`)
    }
  }
}
