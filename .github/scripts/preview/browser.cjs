// Exercise a real built site with controlled GitHub replies and no live requests.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const site = JSON.parse(fs.readFileSync(process.argv[2]))
const root = 'https://ever-guild.github.io/rattle/'
const url = root + 'preview/?pr=' + site.pr
const file = root + 'preview/data/' + site.pr + '-' + site.sha + '.json'
const pull = 'https://api.github.com/repos/ever-guild/rattle/pulls/' + site.pr

async function test(browser) {
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const pr = { state: 'open', head: { sha: site.sha } }
    let published = false
    await page.route('**/*', route => {
        const path = route.request().url().split('?')[0]
        if (path === pull) return route.fulfill({ json: pr, headers: { 'Access-Control-Allow-Origin': '*' } })
        if (path === file) return route.fulfill(published ? { json: site } : { status: 404 })
        if (path === root) return route.fulfill({ contentType: 'text/html', body: 'Published' })
        if (path === root + 'preview/') return route.fulfill({ path: 'docs/preview/index.html' })
        if (path === root + 'preview/preview.js') return route.fulfill({ path: 'docs/preview/preview.js' })
        if (path === root + 'rattle.svg') return route.fulfill({ path: 'docs/rattle.svg' })
        errors.push('Unexpected request ' + path.slice(0, 100))
        return route.abort()
    })
    await page.goto(url)
    await page.locator('#retry:enabled').waitFor()
    assert.equal(await page.locator('#status').getAttribute('data-kind'), 'pending')
    published = true
    await page.locator('#retry').click()
    await page.locator('#status[data-kind="ready"]').waitFor()
    const frame = page.frameLocator('#preview')
    const sandbox = await page.locator('#preview').getAttribute('sandbox')
    assert(sandbox && !sandbox.includes('allow-same-origin'))
    // A changed address can still leave the previous document on screen.
    await frame.locator('a[href="llms.txt"]').click()
    await page.waitForURL(u => u.searchParams.get('path') === 'llms.txt')
    assert.equal(await frame.locator('pre').textContent(), Buffer.from(site.files['llms.txt'], 'base64').toString())
    await page.goBack()
    await page.waitForURL(u => u.searchParams.get('path') === 'index.html')
    await frame.locator('#app-tab').waitFor()
    await page.goForward()
    await page.waitForURL(u => u.searchParams.get('path') === 'llms.txt')
    await frame.getByRole('heading', { name: 'llms.txt', exact: true }).waitFor()
    await page.goBack()
    await page.waitForURL(u => u.searchParams.get('path') === 'index.html')
    await frame.locator('#app-tab').click()
    await frame.locator('#mode').selectOption('baseline')
    const [download] = await Promise.all([
        page.waitForEvent('download'),
        frame.locator('#app a[download]').click(),
    ])
    assert.equal(download.suggestedFilename(), 'sample.spec.md')
    assert.deepEqual(fs.readFileSync(await download.path()), Buffer.from(site.files['sample.spec.md'], 'base64'))
    if (site.files['guide/index.html']) {
        await frame.locator('a[href="guide/index.html"]').first().click()
        await frame.locator('main h1').first().waitFor()
        const chapter = frame.locator('main a[href$=".html"]').first()
        await chapter.click()
        await page.waitForURL(u => /^guide\/(?!index\.html).+\.html$/.test(u.searchParams.get('path')))
        await frame.locator('main h1').first().waitFor()
        await page.goBack()
        await page.waitForURL(u => u.searchParams.get('path') === 'guide/index.html')
    }
    await page.setViewportSize({ width: 375, height: 720 })
    await page.locator('#document').selectOption('llms.txt')
    await frame.locator('pre').waitFor()
    assert.equal(await frame.locator('pre').textContent(), Buffer.from(site.files['llms.txt'], 'base64').toString())
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (site.files['guide/credit.html']) {
        await page.locator('#document').selectOption('guide/index.html')
        await frame.locator('#mdbook-search-toggle').click()
        const search = frame.locator('#mdbook-searchbar')
        await search.pressSequentially('deposit')
        const first = frame.locator('#mdbook-searchresults li a[href*="?highlight=deposit"]').first()
        const result = new URL(await first.getAttribute('href'), root + 'guide/')
        const path = result.pathname.slice(new URL(root).pathname.length)
        await search.press('Enter')
        await page.waitForURL(u => u.searchParams.get('path') === path &&
            (u.searchParams.get('fragment') || '') === result.hash.slice(1))
        const id = decodeURIComponent(result.hash.slice(1))
        assert(await frame.locator('main').evaluate((main, id) =>
            id ? main.contains(document.getElementById(id)) : !!main.querySelector('h1'), id))
        // The last section must scroll into view even on a narrow screen.
        const anchor = frame.locator('main a.header[href^="#"]').last()
        const fragment = (await anchor.getAttribute('href')).slice(1)
        await anchor.click()
        await page.waitForURL(u => u.searchParams.get('path') === path && u.searchParams.get('fragment') === fragment)
        await frame.locator('main').waitFor()
        const preview = await page.locator('#preview').elementHandle()
        const chapter = await preview.contentFrame()
        await chapter.waitForFunction(id => {
            const rect = document.getElementById(id)?.getBoundingClientRect()
            return rect && rect.top < innerHeight && rect.bottom > 0
        }, decodeURIComponent(fragment))
    }
    pr.head.sha = 'b'.repeat(40)
    await page.goto(url + '&sha=' + site.sha)
    await page.locator('#status[data-kind="error"]').waitFor()
    assert.equal(await page.locator('#preview').getAttribute('srcdoc'), null)
    pr.state = 'closed'
    await page.goto(url)
    await page.locator('#status').filter({ hasText: /closed/i }).waitFor()
    assert.equal(await page.locator('#preview').getAttribute('srcdoc'), null)
    pr.merged = true
    await page.goto(url)
    await page.waitForURL(root)
    assert.deepEqual(errors, [])
}

async function main() {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
    try { await test(browser) } finally { await browser.close() }
}
main().catch(error => {
    console.error(error)
    process.exitCode = 1
})
