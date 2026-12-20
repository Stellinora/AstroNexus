/**
 * Multi-engine web search provider for DSH's built-in `web_search` tool.
 *
 * Ported into AstroNexus from the local, self-authored `dsh-web-search-multi`
 * 0.2.0 plugin. It keeps the original no-API-key search, filtering, merging, caching and
 * failure-breaker behavior; the cloud composition supplies the provider config in
 * `plugin-cloud/bundle/cordis.patch.yml`. The model-facing `web_search` schema, prompt
 * guidance and result formatting remain owned by DSH's `@deepseek-ai/dsh-tool-web`.
 *
 * License: MIT (see docs/LICENSE).
 * @module @astronexus/dsh-plugin-web-search
 */
import https from 'node:https'
import { URL } from 'node:url'

export const name = 'astronexus-web-search'
export const inject = ['web']

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const MAX_BODY_BYTES = 4_000_000
const DEFAULT_ENGINES = ['bing', 'ddg']
const BREAKER_THRESHOLD = 3
const BREAKER_COOLDOWN_MS = 10 * 60 * 1000
const CACHE_TTL_MS = 60_000
const MAX_SNIPPET_CHARS = 220

const DEFAULT_BLOCK_HOSTS = [
  '360doc.com', 'docin.com', 'doc88.com', 'book118.com', '360kan.com', '360.cn',
  'wenku.baidu.com', 'doc.baidu.com', 'so.com', 'sogou.com', 'bing.com',
]
const DEFAULT_BLOCK_PATTERNS = [
  /\/link\?(?:url|m)=/i,
  /360kan\.com\/s\?/i,
  /\.(?:bing|baidu|sogou)\.com\/search/i,
]
const DEFAULT_PER_DOMAIN_LIMIT = 2

const DEFAULT_PENALIZED_HOSTS = [
  'csdn.net', '51cto.com', 'jianshu.com', 'runoob.com', 'baijiahao.baidu.com',
]

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  middot: '·', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
}

function decodeEntities(input) {
  return String(input ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => codePoint(Number(dec)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
}

function codePoint(value) {
  try { return String.fromCodePoint(value) } catch { return '' }
}

function stripHtml(input) {
  return decodeEntities(
    String(input ?? '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  ).replace(/\s+/g, ' ').trim()
}

function clampInt(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function absoluteUrl(raw, base) {
  try { return new URL(String(raw).trim(), base).toString() } catch { return undefined }
}

function canonicalize(url) {
  try {
    const u = new URL(url)
    u.hash = ''
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|spm$|from$|source$|fbclid$|gclid$)/i.test(key)) u.searchParams.delete(key)
    }
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '')
    if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = ''
    return u.toString()
  } catch {
    return url
  }
}

function requestText(url, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`request timed out after ${timeoutMs}ms`)), timeoutMs)
    const onAbort = () => controller.abort(signal.reason ?? new Error('aborted'))
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason)
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    let settled = false
    const finish = (settle, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      settle(value)
    }
    const req = https.get(url, {
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          req.destroy(new Error('response too large'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => finish(resolve, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', (error) => finish(reject, error))
    })
    req.on('error', (error) => finish(reject, error))
  })
}

async function fetchAndParse(def, query, signal) {
  const response = await requestText(def.url(query), { timeoutMs: def.timeoutMs, signal })
  if (response.status === 202 || response.status === 429) throw new Error(`challenge (HTTP ${response.status})`)
  if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
  const sources = def.parse(response.body, def.url(query))
  if (!sources.length) throw new Error('no results parsed')
  return sources
}

/* ------------------------------- parsers ------------------------------- */

function parseBingRss(body) {
  const items = body.match(/<item>[\s\S]*?<\/item>/g) ?? []
  const sources = []
  for (const item of items) {
    const link = decodeEntities((item.match(/<link>([\s\S]*?)<\/link>/) ?? [])[1] ?? '').trim()
    if (!/^https?:\/\//.test(link)) continue
    sources.push({
      url: link,
      title: stripHtml((item.match(/<title>([\s\S]*?)<\/title>/) ?? [])[1] ?? ''),
      snippet: stripHtml((item.match(/<description>([\s\S]*?)<\/description>/) ?? [])[1] ?? ''),
    })
  }
  return sources
}

function parseBingHtml(body) {
  const sources = []
  let index = body.indexOf('<li class="b_algo"')
  while (index >= 0 && sources.length < 12) {
    const end = body.indexOf('</li>', index)
    const block = body.slice(index, end < 0 ? undefined : end + 5)
    const link = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"/)
    if (link) {
      const snippet = block.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1]
        ?? block.match(/<div class="b_caption[^"]*"[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/)?.[1]
      sources.push({ url: decodeEntities(link[1]), title: extractAnchorText(block), snippet: stripHtml(snippet ?? '') })
    }
    index = body.indexOf('<li class="b_algo"', end < 0 ? index + 1 : end)
  }
  return sources
}

function extractAnchorText(block) {
  const m = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/)
  return m ? stripHtml(m[1]) : ''
}

function parseSo(body) {
  const sources = []
  let index = body.indexOf('<li class="res-list"')
  while (index >= 0 && sources.length < 12) {
    const end = body.indexOf('</li>', index)
    const block = body.slice(index, end < 0 ? undefined : end + 5)
    const anchor = block.match(/<h3[^>]*class="res-title[^"]*"[^>]*>\s*<a[^>]*data-mdurl="([^"]+)"[^>]*>([\s\S]*?)<\/a>/)
      ?? block.match(/<h3[^>]*>\s*<a[^>]*data-mdurl="([^"]+)"[^>]*>([\s\S]*?)<\/a>/)
    if (anchor) {
      const snippet = block.match(/<span[^>]*data-result-summary[^>]*>([\s\S]*?)<\/span>/)?.[1]
        ?? block.match(/<p class="res-desc">([\s\S]*?)<\/p>/)?.[1]
      sources.push({ url: decodeEntities(anchor[1]), title: stripHtml(anchor[2]), snippet: stripHtml(snippet ?? '') })
    }
    index = body.indexOf('<li class="res-list"', end < 0 ? index + 1 : end)
  }
  return sources
}

function parseDdg(body) {
  const titles = [...body.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
  const snippets = [...body.matchAll(/<a[^>]*class="result__snippet"[^>]*href="[^"]*"[^>]*>([\s\S]*?)<\/a>/g)]
  return titles.map((match, position) => ({
    url: unwrapDdg(match[1]),
    title: stripHtml(match[2]),
    snippet: stripHtml(snippets[position]?.[1] ?? ''),
  })).filter((source) => /^https?:\/\//.test(source.url))
}

function unwrapDdg(raw) {
  try {
    const u = new URL(raw, 'https://duckduckgo.com')
    const target = u.searchParams.get('uddg')
    return target ? decodeURIComponent(target) : u.toString()
  } catch {
    return raw
  }
}

function parseBaidu(body) {
  const sources = []
  const pattern = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  let match
  while ((match = pattern.exec(body)) && sources.length < 12) {
    let url = decodeEntities(match[1])
    if (!/^https?:\/\//.test(url)) continue
    url = url.replace(/^http:\/\/www\.baidu\.com\/link\?/, 'https://www.baidu.com/link?')
    const title = stripHtml(match[2])
    if (!title) continue
    const after = body.slice(match.index + match[0].length, match.index + match[0].length + 2400)
    const snippet = after.match(/<(?:div|span)[^>]*class="[^"]*(?:c-abstract|content-right)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/)?.[1]
    sources.push({ url, title, snippet: stripHtml(snippet ?? '') })
  }
  return sources
}

function parseSogou(body) {
  const sources = []
  const pattern = /<h3[^>]*class="[^"]*vr-title[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  let match
  while ((match = pattern.exec(body)) && sources.length < 12) {
    const url = absoluteUrl(decodeEntities(match[1]), 'https://www.sogou.com')
    if (!url) continue
    const after = body.slice(match.index + match[0].length, match.index + match[0].length + 2400)
    const snippet = after.match(/<div[^>]*class="[^"]*(?:text-layout|fz-mid)[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1]
      ?? after.match(/<span[^>]*class="[^"]*str_info[^"]*"[^>]*>([\s\S]*?)<\/span>/)?.[1]
    sources.push({ url, title: stripHtml(match[2]), snippet: stripHtml(snippet ?? '') })
  }
  return sources
}

/* ------------------------------- engines ------------------------------- */

const ENGINE_DEFS = {
  bing: {
    id: 'bing',
    label: 'Bing',
    timeoutMs: 5000,
    url: (query) => `https://cn.bing.com/search?q=${encodeURIComponent(query)}&format=rss`,
    parse: parseBingRss,
    async search(query, signal) {
      const rss = await requestText(this.url(query), { timeoutMs: 2000, signal })
      if (rss.status === 200) {
        const sources = parseBingRss(rss.body)
        if (sources.length) return sources
      }
      const html = await requestText(`https://cn.bing.com/search?q=${encodeURIComponent(query)}`, { timeoutMs: 4000, signal })
      if (html.status !== 200) throw new Error(`HTTP ${html.status}`)
      const sources = parseBingHtml(html.body)
      if (!sources.length) throw new Error('no results parsed')
      return sources
    },
  },
  so: {
    id: 'so',
    label: '360',
    timeoutMs: 4500,
    url: (query) => `https://www.so.com/s?q=${encodeURIComponent(query)}`,
    parse: parseSo,
  },
  ddg: {
    id: 'ddg',
    label: 'DuckDuckGo',
    timeoutMs: 3000,
    url: (query) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    parse: parseDdg,
  },
  baidu: {
    id: 'baidu',
    label: 'Baidu',
    timeoutMs: 4500,
    url: (query) => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
    parse: parseBaidu,
    resolveLinks: true,
  },
  sogou: {
    id: 'sogou',
    label: 'Sogou',
    timeoutMs: 4500,
    url: (query) => `https://www.sogou.com/web?query=${encodeURIComponent(query)}`,
    parse: parseSogou,
    resolveLinks: true,
  },
}

const breaker = new Map()
const cache = new Map()

function isOpen(id, now) {
  const state = breaker.get(id)
  return Boolean(state && state.openUntil > now)
}

function recordOutcome(id, ok, now) {
  if (ok) {
    breaker.delete(id)
    return
  }
  const state = breaker.get(id) ?? { failures: 0, openUntil: 0 }
  state.failures += 1
  if (state.failures >= BREAKER_THRESHOLD) {
    state.failures = 0
    state.openUntil = now + BREAKER_COOLDOWN_MS
  }
  breaker.set(id, state)
}

function normalizeSource(raw, fallbackUrl) {
  const url = absoluteUrl(raw.url, fallbackUrl)
  if (!url || !/^https?:\/\//i.test(url)) return undefined
  const title = String(raw.title ?? '').trim() || safeHost(url)
  const snippet = String(raw.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_CHARS)
  return { url, title: title.slice(0, 200), ...(snippet ? { snippet } : {}) }
}

function safeHost(url) {
  try { return new URL(url).hostname } catch { return url }
}

function hostKey(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' }
}

function isBlockedSource(url, blockHosts, blockPatterns) {
  if (blockPatterns.some((pattern) => pattern.test(url))) return true
  const host = hostKey(url)
  if (!host) return true
  return blockHosts.some((entry) => host === entry || host.endsWith('.' + entry))
}

function isPenalizedSource(url, penalizedHosts) {
  const host = hostKey(url)
  return penalizedHosts.some((entry) => host === entry || host.endsWith('.' + entry))
}

function normalizeSnippetTitle(sources) {
  return sources.map((source) => normalizeSource(source)).filter(Boolean)
}

async function resolveRedirect(raw, signal) {
  if (!/\/link\?(?:url|m)=/.test(raw)) return raw
  let current = raw
  for (let hop = 0; hop < 2; hop++) {
    const next = await firstLocation(current, signal)
    if (!next) break
    current = absoluteUrl(next, current) ?? current
    if (!/\/link\?(?:url|m)=/.test(current)) return current
  }
  return current
}

function firstLocation(url, signal) {
  return new Promise((resolve) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2000)
    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        resolve(undefined)
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    let req
    try {
      req = https.get(url, { signal: controller.signal, headers: { 'user-agent': USER_AGENT } }, (res) => {
        const location = res.headers.location
        done(location)
        res.resume()
        res.on('error', () => {})
        req.destroy()
      })
      req.on('error', () => done(undefined))
    } catch {
      done(undefined)
    }
  })
}

async function runEngine(def, query, signal, force) {
  const now = Date.now()
  if (!force && isOpen(def.id, now)) throw new Error('temporarily disabled after repeated failures')
  try {
    let sources = def.search
      ? await def.search.call(def, query, signal)
      : await fetchAndParse(def, query, signal)
    sources = normalizeSnippetTitle(sources)
    if (def.resolveLinks) {
      sources = await Promise.all(sources.map(async (source) => ({
        ...source,
        url: await resolveRedirect(source.url, signal),
      })))
    }
    if (!sources.length) throw new Error('no usable results')
    recordOutcome(def.id, true, Date.now())
    return sources
  } catch (error) {
    recordOutcome(def.id, false, Date.now())
    throw error
  }
}

function mergeSources(lanes, maxResults, options) {
  const state = { seen: new Set(), perHost: new Map() }
  const merged = mergePass(lanes, maxResults, state, options, false)
  if (merged.length >= maxResults) return merged
  return merged.concat(mergePass(lanes, maxResults - merged.length, state, options, true))
}

function mergePass(lanes, limit, state, options, allowPenalized) {
  const merged = []
  let rank = 0
  while (merged.length < limit) {
    let advanced = false
    for (const lane of lanes) {
      const source = lane[rank]
      if (!source) continue
      advanced = true
      if (!allowPenalized && isPenalizedSource(source.url, options.penalizedHosts)) continue
      if (isBlockedSource(source.url, options.blockHosts, options.blockPatterns)) continue
      const key = canonicalize(source.url)
      if (state.seen.has(key)) continue
      const host = hostKey(source.url)
      if ((state.perHost.get(host) ?? 0) >= options.perDomainLimit) continue
      state.seen.add(key)
      state.perHost.set(host, (state.perHost.get(host) ?? 0) + 1)
      merged.push(source)
      if (merged.length >= limit) break
    }
    if (!advanced) break
    rank += 1
  }
  return merged
}

function readOptions(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const requested = Array.isArray(raw.engines) && raw.engines.length ? raw.engines : DEFAULT_ENGINES
  const engines = requested.map((id) => ENGINE_DEFS[id]).filter(Boolean)
  return {
    engines: engines.length ? engines : DEFAULT_ENGINES.map((id) => ENGINE_DEFS[id]),
    cacheTtlMs: clampInt(raw.cacheTtlMs, 0, 600_000, CACHE_TTL_MS),
    blockHosts: Array.isArray(raw.blockHosts) && raw.blockHosts.length
      ? raw.blockHosts.map(String)
      : DEFAULT_BLOCK_HOSTS,
    blockPatterns: Array.isArray(raw.blockUrlPatterns) && raw.blockUrlPatterns.length
      ? raw.blockUrlPatterns.map((pattern) => new RegExp(String(pattern), 'i'))
      : DEFAULT_BLOCK_PATTERNS,
    penalizedHosts: Array.isArray(raw.penalizedHosts) && raw.penalizedHosts.length
      ? raw.penalizedHosts.map(String)
      : DEFAULT_PENALIZED_HOSTS,
    perDomainLimit: clampInt(raw.perDomainLimit, 1, 10, DEFAULT_PER_DOMAIN_LIMIT),
  }
}

async function search(options, request, signal) {
  const query = String(request?.query ?? '').trim()
  if (!query) throw new Error('query must be a non-empty string')
  const maxResults = clampInt(request?.maxResults, 1, 20, 10)
  const cacheKey = `${query}\n${maxResults}`

  const cached = options.cacheTtlMs > 0 ? cache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return { sources: cached.sources.map((source) => ({ ...source })), truncated: false }
  }

  const now = Date.now()
  let forced = false
  let engines = options.engines.filter((def) => !isOpen(def.id, now))
  if (!engines.length) {
    engines = options.engines
    forced = true
  }

  const settled = await Promise.allSettled(engines.map((def) => runEngine(def, query, signal, forced)))
  const failures = []
  const lanes = []
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') lanes.push(result.value)
    else failures.push(`${engines[index].label}: ${result.reason?.message ?? result.reason}`)
  })

  if (!lanes.length) throw new Error(`All search engines failed (${failures.join('; ')})`)

  const sources = mergeSources(lanes, maxResults, options)
  if (options.cacheTtlMs > 0) cache.set(cacheKey, { expiresAt: Date.now() + options.cacheTtlMs, sources })

  return { sources, truncated: false }
}

export function apply(ctx, config) {
  const options = readOptions(config)
  ctx.web.registerSearchProvider({
    id: 'multi',
    title: 'Multi-engine (no quota)',
    description: {
      en: 'Unmetered search that merges Bing and DuckDuckGo results, blocks portal and document-download links, limits repeats per site, and downranks content farms.',
      zh: '不限量的搜索后端，聚合必应与 DuckDuckGo 的结果，过滤门户与文库/下载站链接，限制同站占比，并降权内容农场。',
    },
    available: () => true,
    search: (request, signal) => search(options, request, signal),
  })
}
