// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'

const digestPattern = /^sha256:[a-f0-9]{64}$/i
const tagPattern = /^[\w][\w.-]{0,127}$/
const unique = values => [...new Set(values)]
const seconds = date => Math.floor(Date.parse(date) / 1000) || 0

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

// A colon before the final slash belongs to the registry (including IPv6 and ports).
function splitReference(name) {
  const [base, digest, extra] = name.split('@')
  if (extra !== undefined || digest === '') fail(400, 'Invalid image digest')
  const colon = base.lastIndexOf(':')
  const tagged = colon > base.lastIndexOf('/')
  const repo = tagged ? base.slice(0, colon) : base
  const tag = tagged ? base.slice(colon + 1) : undefined
  return { name, repo, tag, digest }
}

function repository(repo) {
  const [host, ...path] = repo.split('/')
  if (!path.length) return `docker.io/library/${repo}`
  if (['docker.io', 'index.docker.io', 'registry-1.docker.io'].includes(host)) {
    return `docker.io/${path.length === 1 ? 'library/' : ''}${path.join('/')}`
  }
  return host === 'localhost' || /[.:]/.test(host) ? repo : `docker.io/${repo}`
}

function targetReference(name, override, pull) {
  const { repo, tag, digest } = splitReference(name)
  const normalized = repository(repo)
  const [registry, ...parts] = normalized.split('/')
  if (!/^(?:[a-z0-9][a-z0-9.-]*|\[[a-f0-9:]+\])(?::\d+)?$/i.test(registry) ||
      parts.some(p => !/^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/.test(p)) || normalized.length > 255 ||
      (tag !== undefined && !tagPattern.test(tag)) || (digest && (!pull || !digestPattern.test(digest)))) {
    fail(400, 'Invalid image reference')
  }
  if (digest && override && digest !== override) fail(400, 'Conflicting image digest and tag')
  const suffix = digest || override || tag || 'latest'
  if (pull && digestPattern.test(suffix)) return `${normalized}@${suffix.toLowerCase()}`
  if (!tagPattern.test(suffix)) fail(400, 'Invalid image tag')
  return `${normalized}:${suffix}`
}

// The native list contains the same OCI configs as inspect, one row per stored
// reference. Group aliases by index digest, keeping exact store keys for the CLI.
async function inventory(run) {
  const images = new Map()
  for (const row of await run(['image', 'list', '--format', 'json', '--verbose'], true)) {
    const { name, descriptor, creationDate } = row.configuration
    const id = descriptor?.digest || (row.id.includes(':') ? row.id : `sha256:${row.id}`)
    if (!images.has(id)) images.set(id, { id, descriptor, creationDate, variants: row.variants ?? [], refs: [] })
    images.get(id).refs.push(splitReference(name))
  }
  return [...images.values()]
}

function resolveImage(images, ref) {
  const { repo, tag, digest } = splitReference(ref)
  const named = images.flatMap(image => image.refs.map(entry => ({ image, entry })))
  const exact = named.find(({ entry }) => entry.name === ref)
  if (exact) return { image: exact.image, refs: [exact.entry] }
  const sameRepo = named.filter(({ entry }) => repository(entry.repo) === repository(repo))
  let matches = sameRepo.filter(({ entry }) => digest ? entry.digest === digest : !entry.digest && (entry.tag ?? 'latest') === (tag ?? 'latest'))
  // An explicitly stored digest can differ from the index ID. Prefer it over
  // aliases derived from an index or a platform manifest of a tagged image.
  if (!matches.length && digest) {
    matches = sameRepo.filter(({ image }) => image.id === digest || image.variants.some(v => v.digest === digest))
  }
  if (!matches.length && /^(?:sha256:)?[a-f0-9]{4,64}$/.test(ref)) {
    const prefix = ref.startsWith('sha256:') ? ref : `sha256:${ref}`
    matches = named.filter(({ image }) => image.id.startsWith(prefix))
    if (!matches.length && digestPattern.test(prefix)) matches = named.filter(({ entry }) => entry.digest === prefix)
  }
  if (!matches.length) fail(404, `No such image: ${ref}`)
  const { image } = matches[0]
  if (matches.some(m => m.image !== image)) fail(409, `Ambiguous image reference: ${ref}`)
  return { image, refs: matches.map(m => m.entry) }
}

export async function imageReference(run, ref) {
  return resolveImage(await inventory(run), ref).refs[0].name
}

function platformName(variant) {
  const p = variant.platform ?? variant.config ?? {}
  return [p.os, p.architecture, p.variant].filter(Boolean).join('/')
}

function variantFor(image, platform, ref = '') {
  const digest = splitReference(ref).digest
  const variants = image.variants.filter(v => !platformName(v).includes('unknown'))
  const pinned = digest && variants.find(v => v.digest === digest)
  const candidates = pinned ? [pinned] : variants
  const wanted = platform || 'linux/amd64'
  const match = candidates.find(v => platformName(v) === wanted || platformName(v).startsWith(`${wanted}/`))
  if (platform && !match) fail(404, `Image ${ref} has no content for platform ${platform}`)
  return match ?? candidates[0] ?? {}
}

function details(image, variant) {
  const { config = {}, size = 0 } = variant
  const tags = image.refs.filter(r => !r.digest).map(r => r.name)
  const digests = image.refs.map(r => `${r.repo}@${r.digest || image.id}`)
  return {
    Id: image.id, RepoTags: unique(tags), RepoDigests: unique(digests), Descriptor: image.descriptor,
    Created: config.created || image.creationDate || '1970-01-01T00:00:00Z', Size: size, VirtualSize: size,
  }
}

function inspect(image, variant) {
  const { config = {}, platform = {} } = variant
  return {
    ...details(image, variant), Parent: '', Author: config.author ?? '', Comment: config.history?.at(-1)?.comment ?? '',
    Architecture: platform.architecture ?? config.architecture, Os: platform.os ?? config.os,
    Variant: platform.variant ?? config.variant, OsVersion: config['os.version'],
    Config: { User: '', WorkingDir: '', Entrypoint: null, Cmd: null, Env: [], Labels: {}, ...config.config },
    RootFS: { Type: config.rootfs?.type ?? 'layers', Layers: config.rootfs?.diff_ids ?? [] },
  }
}

export async function imageInspect(run, ref, platform) {
  const { image, refs } = resolveImage(await inventory(run), ref)
  const info = inspect(image, variantFor(image, platform, ref))
  // Container creation needs a store key for ID and digest lookups. Keep it
  // internal so serializing inspect still returns Docker's public schema.
  return Object.defineProperty(info, 'NativeReference', { value: refs[0].name })
}

function summary(image) {
  const variant = variantFor(image)
  const info = details(image, variant)
  return { ...info, Created: seconds(info.Created), ParentId: '', Labels: variant.config?.config?.Labels ?? {}, SharedSize: -1, Containers: -1 }
}

function matchesReference(name, pattern) {
  const { repo, tag, digest } = splitReference(name)
  const canonical = repository(repo)
  const full = canonical + (digest ? `@${digest}` : tag ? `:${tag}` : '')
  const aliases = [name, repo, full, canonical]
  if (canonical.startsWith('docker.io/')) {
    for (const alias of [canonical, full]) aliases.push(alias.slice(10), alias.replace(/^docker\.io\/(library\/)?/, ''))
  }
  return aliases.some(value => value === pattern || posix.matchesGlob(value, pattern))
}

function matchesLabel(labels, spec) {
  const [key, ...value] = spec.split('=')
  return Object.hasOwn(labels, key) && (!value.length || labels[key] === value.join('='))
}

function untilTime(value) {
  const duration = value.match(/^(\d+)(s|m|h|d)$/)
  if (duration) return Date.now() / 1000 - Number(duration[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 })[duration[2]]
  const time = /^\d+(\.\d+)?$/.test(value) ? Number(value) : Date.parse(value) / 1000
  if (!Number.isFinite(time)) fail(400, `Invalid until filter: ${value}`)
  return time
}

export async function listImages(run, filters = {}) {
  const parsed = Object.create(null)
  for (const [key, entries] of Object.entries(filters)) {
    if (!['reference', 'id', 'dangling', 'label', 'label!', 'before', 'since', 'until'].includes(key)) fail(400, `Invalid filter '${key}'`)
    parsed[key] = Array.isArray(entries) ? entries : Object.keys(entries).filter(k => entries[k])
  }
  const { reference: patterns = [], id = [], dangling = [], label = [], 'label!': exclude = [] } = parsed
  if (dangling.length > 1 || (dangling.length && !/^(true|false|1|0)$/.test(dangling[0]))) fail(400, 'Invalid dangling filter')
  const images = await inventory(run)
  const created = ref => summary(resolveImage(images, ref).image).Created
  const before = Math.min(...(parsed.before ?? []).map(created), ...(parsed.until ?? []).map(untilTime))
  const since = Math.max(...(parsed.since ?? []).map(created))
  return images.map(summary).filter(row => {
    if (row.Created >= before || row.Created <= since) return false
    if (id.length && !id.some(prefix => row.Id.startsWith(prefix) || row.Id.slice(7).startsWith(prefix))) return false
    if (dangling.length && ['true', '1'].includes(dangling[0]) !== !row.RepoTags.length) return false
    if (!label.every(spec => matchesLabel(row.Labels, spec)) || exclude.some(spec => matchesLabel(row.Labels, spec))) return false
    return !patterns.length || patterns.some(p => [...row.RepoTags, ...row.RepoDigests].some(name => matchesReference(name, p)))
  }).map(row => {
    // Docker's default `image ls` hides rows with no RepoTags, even with
    // --digests. A digest reference renders as its repository and <none> tag.
    // Apply this only after filters, leaving inspect's actual tags intact.
    return row.RepoTags.length ? row : { ...row, RepoTags: [...row.RepoDigests] }
  }).sort((a, b) => b.Created - a.Created)
}

function requestedPlatform(query) {
  let platform = query.get('platform')
  if (!platform) return undefined
  if (query.getAll('platform').length > 1) fail(501, 'Only one platform can be selected')
  if (platform.startsWith('{')) {
    try {
      const { os, architecture, variant } = JSON.parse(platform)
      platform = `${os || ''}/${architecture || ''}${variant ? `/${variant}` : ''}`
    } catch { fail(400, 'Invalid platform') }
  }
  if (!/^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*(\/[a-z0-9][\w.-]*)?$/i.test(platform)) fail(400, 'Invalid platform')
  return platform
}

async function removeImage({ query, run, send }, ref) {
  const { image, refs } = resolveImage(await inventory(run), ref)
  const force = ['1', 'true'].includes(query.get('force'))
  if (refs.length > 1 && !force) fail(409, `Image ${ref} has multiple references. Specify a tag or use force.`)
  // Native delete has no in-use check. Preserve the last reference to a
  // running container's image, including when the client requests force.
  if (refs.length === image.refs.length) {
    const containers = await run(['list', '--all', '--format', 'json'], true)
    const used = containers.find(c => c.configuration.image?.descriptor?.digest === image.id && (!force || c.status.state !== 'stopped'))
    if (used) fail(409, `Image ${ref} is in use by container ${used.id}`)
  }
  await run(['image', 'delete', ...(force ? ['--force'] : []), '--', ...refs.map(r => r.name)])
  const result = refs.map(r => ({ Untagged: r.name }))
  if (refs.length === image.refs.length) result.push({ Deleted: image.id })
  send(200, result)
}

// The CLI accepts paths to OCI tar archives. Keep binary data out of the JSON
// command runner, and remove the private staging directory even on disconnect.
async function archive({ req, res, run, send, query }, names) {
  const platform = requestedPlatform(query)
  if (!names && platform) fail(501, 'Native image load cannot select a platform')
  const directory = await mkdtemp(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'container-images-'))
  const file = join(directory, 'images.tar')
  try {
    if (!names) {
      await pipeline(req, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
      const output = await run(['image', 'load', '--input', file])
      const lines = output.trim().split(/\r?\n/).filter(Boolean)
      send(200, { stream: lines.map(line => `Loaded image: ${line}\n`).join('') })
      return
    }
    if (!names.length) fail(400, 'At least one image name is required')
    const images = await inventory(run)
    const references = names.flatMap(name => {
      const { repo, tag, digest } = splitReference(name)
      if (!tag && !digest) {
        const tags = images.flatMap(image => image.refs.filter(r => !r.digest && repository(r.repo) === repository(repo)))
        if (tags.length) return tags.map(r => r.name)
      }
      return resolveImage(images, name).refs.map(r => r.name)
    })
    // A platform-specific pull can leave other entries in the local index
    // without their blobs. Exporting the entire index then fails in the CLI.
    await run(['image', 'save', '--output', file, '--platform', platform || 'linux/amd64', '--', ...unique(references)])
    res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Length': (await stat(file)).size })
    await pipeline(createReadStream(file), res)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function imageRoute(ctx) {
  const { method, path, query, run, send, filters } = ctx
  if (!path.startsWith('/images/')) return false
  const get = method === 'GET' && path.match(/^\/images\/(.+)\/(json|history|get)$/)
  const tag = method === 'POST' && path.match(/^\/images\/(.+)\/tag$/)
  if (method === 'GET' && path === '/images/json') {
    send(200, await listImages(run, filters))
  } else if (method === 'GET' && (path === '/images/get' || get?.[2] === 'get')) {
    await archive(ctx, get ? [get[1]] : query.getAll('names'))
  } else if (get?.[2] === 'json') {
    send(200, await imageInspect(run, get[1], requestedPlatform(query)))
  } else if (get?.[2] === 'history') {
    const { image } = resolveImage(await inventory(run), get[1])
    const variant = variantFor(image, requestedPlatform(query), get[1])
    const history = variant.config?.history ?? []
    send(200, [...history].reverse().map((layer, i) => ({
      Id: i ? '<missing>' : image.id, Created: seconds(layer.created), CreatedBy: layer.created_by ?? '',
      Comment: layer.comment ?? '', Tags: i ? [] : details(image, variant).RepoTags, Size: layer.empty_layer ? 0 : -1,
    })))
  } else if (method === 'POST' && path === '/images/create') {
    if (query.has('fromSrc')) fail(501, 'Native image pull does not support filesystem imports')
    const ref = targetReference(query.get('fromImage') ?? '', query.get('tag'), true)
    await run(['image', 'pull', '--progress', 'none', '--platform', requestedPlatform(query) || 'linux/amd64', '--', ref])
    send(200, { status: `Pulled ${ref}` })
  } else if (method === 'POST' && path === '/images/load') {
    await archive(ctx)
  } else if (tag) {
    const target = targetReference(query.get('repo') ?? '', query.get('tag'), false)
    const source = await imageReference(run, tag[1])
    if (source !== target) await run(['image', 'tag', '--', source, target])
    send(201, null)
  } else if (method === 'DELETE' && path.length > '/images/'.length) {
    await removeImage(ctx, path.slice('/images/'.length))
  } else return false
  return true
}
