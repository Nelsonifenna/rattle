const repository = 'ever-guild/rattle'
const origin = 'https://ever-guild.github.io'
const siteRoot = '/rattle/'
const maxManifestCharacters = 24 * 1024 * 1024
const maxFileBytes = 4 * 1024 * 1024
const maxTotalBytes = 16 * 1024 * 1024
const maxFiles = 512

const parameters = new URLSearchParams(location.search)
const number = parameters.get('pr')
const requestedSha = parameters.get('sha')
const identity = document.querySelector('#identity')
const status = document.querySelector('#status')
const pullLink = document.querySelector('#pull-request')
const checksLink = document.querySelector('#checks')
const retry = document.querySelector('#retry')
let frame = document.querySelector('#preview')
const selector = document.querySelector('#document')
const landingLink = document.querySelector('#landing')
const guideLink = document.querySelector('#guide')

let files = new Map()
let head = ''
let pollAttempts = 0
let pollTimer = 0

function showStatus(message, kind = '') {
    status.textContent = message
    status.dataset.kind = kind
    retry.classList.toggle('hidden', kind !== 'pending' && kind !== 'error')
}

function fail(message) {
    files = new Map()
    frame.removeAttribute('srcdoc')
    selector.disabled = true
    showStatus(message, 'error')
}

function safePath(path) {
    return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
        !path.startsWith('/') && !path.includes('\\') && !/[\u0000-\u001f\u007f?#]/.test(path) &&
        path.split('/').every(part => part && part !== '.' && part !== '..')
}

function pagePath(path) {
    return !path.startsWith('preview/') && (path === 'install' || /\.(?:html|md|txt)$/i.test(path))
}

function decodeBase64(value, path) {
    if (typeof value !== 'string' || value.length > maxFileBytes * 1.4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
        throw new Error('Invalid preview file ' + path)
    }
    const raw = atob(value)
    if (raw.length > maxFileBytes) throw new Error('Oversized preview file ' + path)
    return Uint8Array.from(raw, character => character.charCodeAt(0))
}

function text(bytes) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function base64(value) {
    const bytes = new TextEncoder().encode(value)
    let raw = ''
    for (let start = 0; start < bytes.length; start += 0x8000) {
        raw += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
    }
    return btoa(raw)
}

function mime(path) {
    const extension = path.split('.').pop().toLowerCase()
    return ({
        css: 'text/css', html: 'text/html', js: 'text/javascript', json: 'application/json',
        md: 'text/markdown', txt: 'text/plain', svg: 'image/svg+xml', png: 'image/png',
        jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', ico: 'image/x-icon',
        webp: 'image/webp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
        wasm: 'application/wasm', xml: 'application/xml', pdf: 'application/pdf',
        mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg'
    })[extension] || 'application/octet-stream'
}

function resolve(reference, fromPath) {
    const value = reference.trim()
    if (!value || value.startsWith('#') || /^(?:data|blob|javascript|mailto|tel):/i.test(value)) return null
    let url
    try { url = new URL(value, origin + siteRoot + fromPath) } catch { return null }
    if (url.origin !== origin || !url.pathname.startsWith(siteRoot)) return null
    let path
    try { path = decodeURIComponent(url.pathname.slice(siteRoot.length)) } catch { return null }
    return safePath(path) ? { path, hash: url.hash } : null
}

function dataUri(path, active = new Set()) {
    const bytes = files.get(path)
    if (!bytes) return 'data:text/plain,Preview%20asset%20is%20missing'
    if (path.endsWith('.css')) {
        if (active.has(path)) return 'data:text/css,'
        const next = new Set(active)
        next.add(path)
        return 'data:text/css;charset=utf-8;base64,' + base64(rewriteCss(text(bytes), path, next))
    }
    return fileUri(path, bytes)
}

function fileUri(path, bytes) {
    let raw = ''
    for (let start = 0; start < bytes.length; start += 0x8000) {
        raw += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
    }
    return 'data:' + mime(path) + ';base64,' + btoa(raw)
}

function rewriteCss(value, fromPath, active) {
    value = value.replace(/(@import\s+)(['"])([^'"]+)\2/gi, (whole, prefix, _quote, reference) => {
        const item = resolve(reference, fromPath)
        return item && files.has(item.path) ? prefix + 'url("' + dataUri(item.path, active) + '")' : whole
    })
    return value.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (whole, _quote, reference) => {
        const item = resolve(reference, fromPath)
        return item && files.has(item.path) ? 'url("' + dataUri(item.path, active) + item.hash + '")' : whole
    })
}

function rewriteTag(tag, fromPath) {
    return tag.replace(/\b(src|href|poster|data|xlink:href|style)\s*=\s*(["'])(.*?)\2/gi,
        (whole, attribute, quote, value) => {
            if (attribute.toLowerCase() === 'style') {
                return attribute + '=' + quote + rewriteCss(value, fromPath, new Set()) + quote
            }
            const item = resolve(value, fromPath)
            if (!item || !files.has(item.path)) return whole
            if (/^<a\b/i.test(tag) && attribute.toLowerCase() === 'href') {
                return attribute + '=' + quote + fileUri(item.path, files.get(item.path)) + quote
            }
            return attribute + '=' + quote + dataUri(item.path) + item.hash + quote
        })
}

function rewriteResources(html, fromPath) {
    html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi,
        (_whole, attrs, value) => '<style' + attrs + '>' + rewriteCss(value, fromPath, new Set()) + '</style>')
    return html.replace(/<(script|link|img|source|video|audio|iframe|object|embed|input|image|use|a)\b[^>]*>/gi,
        (tag, name) => {
            // Ordinary links go through the document router. Downloads use the bundled file.
            if (name.toLowerCase() === 'a' && !/\sdownload(?:\s|=|>)/i.test(tag)) return tag
            return rewriteTag(tag, fromPath)
        })
}

function rewriteSearchIndex(html, fromPath) {
    return html.replace(/(window\.path_to_searchindex_js\s*=\s*)(["'])([^"']+)\2/g, (whole, prefix, _quote, reference) => {
        const item = resolve(reference, fromPath)
        return item && files.has(item.path) ? prefix + JSON.stringify(dataUri(item.path)) : whole
    })
}

function bridge(path, hash) {
    const values = [path, hash, origin, siteRoot].map(value => JSON.stringify(value))
    return `(() => {
  const [current, initialHash, origin, root] = [${values.join(', ')}]
  function temporaryStorage() {
    const values = new Map()
    return {
      get length() { return values.size },
      clear() { values.clear() },
      getItem(key) { return values.has(String(key)) ? values.get(String(key)) : null },
      key(index) { return [...values.keys()][index] ?? null },
      removeItem(key) { values.delete(String(key)) },
      setItem(key, value) { values.set(String(key), String(value)) }
    }
  }
  for (const name of ['localStorage', 'sessionStorage']) {
    try { Object.defineProperty(window, name, { configurable: true, value: temporaryStorage() }) } catch { }
  }
  for (const method of ['pushState', 'replaceState']) {
    const original = history[method].bind(history)
    history[method] = function (state, title, url) {
      if (location.href === 'about:srcdoc' && typeof url === 'string' && /^about:.*[?&](?:search|highlight)=/.test(url)) {
        return original(state, title)
      }
      return original(state, title, url)
    }
  }
  // Chrome can reset the frame's scroll position when it finishes loading.
  if (initialHash) window.addEventListener('load', () => {
    let id = initialHash.slice(1)
    try { id = decodeURIComponent(id) } catch { }
    const target = document.getElementById(id)
    if (target) requestAnimationFrame(() => target.scrollIntoView())
  }, { once: true })
  function route(anchor, event) {
    if (!anchor || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || anchor.target === '_blank' || anchor.hasAttribute('download')) return false
    let destination
    const reference = anchor.getAttribute('href') || anchor.href
    const base = reference.startsWith('#') ? origin + root + current : document.baseURI
    try { destination = new URL(reference, base) } catch { return false }
    if (destination.origin !== origin || !destination.pathname.startsWith(root)) return false
    let next
    try { next = decodeURIComponent(destination.pathname.slice(root.length)) } catch { return false }
    if (!next) next = 'index.html'
    else if (next.endsWith('/')) next += 'index.html'
    if (next.split('/').some(part => !part || part === '.' || part === '..' || part.includes(String.fromCharCode(92)))) return false
    event.preventDefault()
    event.stopImmediatePropagation()
    parent.postMessage({ type: 'rattle-preview-route', path: next, hash: destination.hash }, '*')
    return true
  }
  document.addEventListener('click', event => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (event.button === 0) route(anchor, event)
  }, true)
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
    const active = event.target instanceof Element ? event.target : document.activeElement
    // mdBook assigns location on Enter, bypassing the click handler.
    if (event.key === 'Enter') {
      if (active !== document.body && active?.id !== 'mdbook-searchbar') return
      const item = active === document.body ? 'li.focus' : 'li:first-child'
      const result = document.querySelector('#mdbook-searchresults ' + item + ' a[href]')
      if (result?.getClientRects().length) route(result, event)
      return
    }
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    if (active && active.closest('input,textarea,select,[contenteditable="true"]')) return
    const selector = event.key === 'ArrowRight' ? '.nav-chapters.next' : '.nav-chapters.previous'
    const anchor = document.querySelector(selector)
    route(anchor, event)
  }, true)
})()`
}

function runtime(html, path, hash) {
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
    const baseTag = '<base href="' + origin + siteRoot + folder + '">'
    const policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' data:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri https://ever-guild.github.io\">"
    const script = '<script src="data:text/javascript;base64,' + base64(bridge(path, hash)) + '"></script>'
    html = html.replace(/<base\b[^>]*>/gi, '')
        .replace(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*["']?content-security-policy["']?)[^>]*>/gi, '')
        .replace(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*(["'])?refresh\1?)[^>]*>/gi, '')
    html = rewriteResources(html, path)
    html = rewriteSearchIndex(html, path)
    html = /<head\b[^>]*>/i.test(html)
        ? html.replace(/<head\b[^>]*>/i, match => match + policy + baseTag + script)
        : '<head>' + policy + baseTag + script + '</head>' + html
    return html
}

function escapeHtml(value) {
    return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function pageTitle(path) {
    if (!path.endsWith('.html')) return path
    try {
        const title = /<title\b[^>]*>([^<]*)<\/title>/i.exec(text(files.get(path)))
        if (!title) return path
        // Only decode title text in the parent. Page markup stays in the frame.
        return new DOMParser().parseFromString('<title>' + title[1] + '</title>', 'text/html').title.trim() || path
    } catch { return path }
}

function resolvePage(path) {
    if (files.has(path) && pagePath(path)) return path
    if (path.endsWith('/') && files.has(path + 'index.html')) return path + 'index.html'
    if (!/\.[^/]+$/.test(path) && files.has(path + '/index.html')) return path + '/index.html'
    return null
}

function setUrl(path, hash = '', replace = false) {
    const next = new URL(location.href)
    next.searchParams.set('pr', number)
    next.searchParams.set('sha', head)
    next.searchParams.set('path', path)
    if (hash) next.searchParams.set('fragment', hash.slice(1))
    else next.searchParams.delete('fragment')
    history[replace ? 'replaceState' : 'pushState'](null, '', next)
}

function setPage(path, hash = '') {
    const resolved = resolvePage(path)
    if (!resolved) {
        showStatus('This document is not included in the preview for this revision.', 'error')
        return false
    }
    const nextFrame = frame.cloneNode(false)
    nextFrame.title = 'Unreviewed preview of ' + pageTitle(resolved)
    if (/\.(?:md|txt)$/i.test(resolved) || resolved === 'install') {
        let value
        try { value = text(files.get(resolved)) } catch {
            showStatus('This preview document is not valid UTF-8.', 'error')
            return false
        }
        const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>' + escapeHtml(resolved) + '</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:1.5rem;color:#24211a}pre{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}</style></head><body><main><h1>' + escapeHtml(resolved) + '</h1><pre>' + escapeHtml(value) + '</pre></main></body></html>'
        nextFrame.srcdoc = runtime(html, resolved, hash)
    } else {
        try { nextFrame.srcdoc = runtime(text(files.get(resolved)), resolved, hash) } catch {
            showStatus('This preview page is not valid UTF-8.', 'error')
            return false
        }
    }
    // Set srcdoc before insertion so Chrome cannot load the cloned page first.
    frame.replaceWith(nextFrame)
    frame = nextFrame
    selector.value = resolved
    showStatus('Preview ready', 'ready')
    return true
}

function buildNavigation() {
    const paths = [...files.keys()].filter(pagePath).sort((a, b) => a.localeCompare(b))
    selector.replaceChildren(...paths.map(path => {
        const option = document.createElement('option')
        option.value = path
        option.textContent = pageTitle(path)
        return option
    }))
    selector.disabled = paths.length === 0
    landingLink.href = '?pr=' + encodeURIComponent(number) + '&sha=' + head + '&path=index.html'
    const guide = resolvePage('guide/index.html')
    guideLink.classList.toggle('hidden', !guide)
    if (guide) {
        guideLink.href = '?pr=' + encodeURIComponent(number) + '&sha=' + head + '&path=' + encodeURIComponent(guide)
        guideLink.textContent = 'Open Guide'
    }
}

function manifestFiles(value, expectedNumber, expectedSha) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.pr !== expectedNumber || value.sha !== expectedSha) {
        throw new Error('The preview file does not match this pull request revision.')
    }
    if (!value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('The preview file list is invalid.')
    const entries = Object.entries(value.files)
    if (!entries.length || entries.length > maxFiles) throw new Error('The preview file count is invalid.')
    let size = 0
    const result = new Map()
    for (const [path, encoded] of entries) {
        if (!safePath(path)) throw new Error('The preview contains an unsafe file path.')
        const bytes = decodeBase64(encoded, path)
        size += bytes.byteLength
        if (size > maxTotalBytes) throw new Error('The preview is larger than this viewer allows.')
        result.set(path, bytes)
    }
    if (!result.has('index.html')) throw new Error('The preview has no landing page.')
    return result
}

async function get(url) {
    return fetch(url, { credentials: 'omit', cache: 'no-store', redirect: 'error' })
}

async function loadPreview() {
    try {
        if (pollTimer) window.clearTimeout(pollTimer)
        pollTimer = 0
        if (!/^[1-9]\d{0,8}$/.test(number || '')) throw new Error('Open this page with ?pr= followed by a pull request number.')
        if (requestedSha && !/^[a-f0-9]{40}$/.test(requestedSha)) throw new Error('The preview revision is invalid.')
        retry.disabled = true
        files = new Map()
        frame.removeAttribute('srcdoc')
        selector.disabled = true
        showStatus('Checking the pull request revision…')
        const response = await get('https://api.github.com/repos/' + repository + '/pulls/' + number)
        if (!response.ok) throw new Error('GitHub could not load pull request #' + number + ' (' + response.status + ').')
        const pull = await response.json()
        if (pull.merged) {
            location.replace('../')
            return
        }
        if (pull.state !== 'open') {
            fail('This pull request is closed. Its preview is unavailable.')
            return
        }
        const latestSha = pull.head?.sha
        if (!/^[a-f0-9]{40}$/.test(latestSha || '')) throw new Error('GitHub returned an invalid pull request revision.')
        pullLink.href = 'https://github.com/' + repository + '/pull/' + number
        pullLink.classList.remove('hidden')
        checksLink.href = pullLink.href + '/checks?sha=' + latestSha
        checksLink.classList.remove('hidden')
        if (requestedSha && requestedSha !== latestSha) {
            const latest = new URL(location.href)
            latest.searchParams.delete('sha')
            latest.searchParams.delete('path')
            latest.searchParams.delete('fragment')
            showStatus('This preview link points to an older revision. ', 'error')
            const link = document.createElement('a')
            link.href = latest.href
            link.textContent = 'Open the latest revision'
            status.replaceChildren('This preview link points to an older revision. ', link)
            return
        }
        head = requestedSha || latestSha
        identity.textContent = 'PR #' + number + ' · ' + head.slice(0, 9)
        showStatus('Waiting for the preview build…', 'pending')
        const manifestUrl = new URL('./data/' + number + '-' + head + '.json', location.href)
        manifestUrl.searchParams.set('_', String(Date.now()))
        const manifestResponse = await get(manifestUrl)
        if (manifestResponse.status === 404) {
            showStatus('Preview not published yet. Check the build or retry.', 'pending')
            if (pollAttempts < 30) {
                pollAttempts += 1
                pollTimer = window.setTimeout(loadPreview, 10000)
            } else {
                showStatus('Preview unavailable. Check the build or retry.', 'error')
            }
            return
        }
        if (!manifestResponse.ok) throw new Error('The preview file could not be loaded (' + manifestResponse.status + ').')
        const raw = await manifestResponse.text()
        if (raw.length > maxManifestCharacters) throw new Error('The preview file is larger than this viewer allows.')
        files = manifestFiles(JSON.parse(raw), Number(number), head)
        pollAttempts = 0
        const current = new URL(location.href)
        const path = current.searchParams.get('path') || 'index.html'
        const fragment = current.searchParams.get('fragment')
        buildNavigation()
        if (!setPage(path, fragment ? '#' + fragment : '')) return
        if (!requestedSha || !current.searchParams.has('path')) setUrl(path, fragment ? '#' + fragment : '', true)
    } catch (error) {
        fail(error instanceof Error ? error.message : 'The preview could not be loaded.')
    } finally {
        retry.disabled = false
    }
}

retry.addEventListener('click', () => {
    pollAttempts = 0
    loadPreview()
})
selector.addEventListener('change', () => {
    if (setPage(selector.value)) setUrl(selector.value)
})
window.addEventListener('popstate', () => {
    const current = new URL(location.href)
    const path = current.searchParams.get('path') || 'index.html'
    const fragment = current.searchParams.get('fragment')
    if (files.size) setPage(path, fragment ? '#' + fragment : '')
    else loadPreview()
})
window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== 'null') return
    const message = event.data
    if (!message || message.type !== 'rattle-preview-route' || typeof message.path !== 'string' || typeof message.hash !== 'string') return
    if (!safePath(message.path)) return
    const path = resolvePage(message.path)
    if (!path) {
        showStatus('The requested document is not included in this preview.', 'error')
        return
    }
    setPage(path, message.hash)
    setUrl(path, message.hash)
})

loadPreview()
