const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

// One request per service per 16 minutes, including failed attempts.
// 90 per day, at most 2,790 per service in 31 days on this installation.
const refreshMs = 16 * 60 * 1000

function hereUrl(service, params) {
  if (service === 'incidents' && typeof params.area === 'string' &&
      /^(bbox|circle):[-.0-9,]+(;r=\d+)?$/.test(params.area)) {
    const url = new URL('https://data.traffic.hereapi.com/v7/incidents')
    url.searchParams.set('in', params.area)
    url.searchParams.set('locationReferencing', 'shape')
    url.searchParams.set('lang', 'en-US')
    return url
  }
  const points = params.points
  if (service === 'routes' && Array.isArray(points) && points.length >= 2 && points.length <= 12 &&
      points.every(p => typeof p === 'string' && /^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(p))) {
    const url = new URL('https://router.hereapi.com/v8/routes')
    url.searchParams.set('transportMode', 'car')
    url.searchParams.set('origin', points[0])
    for (const via of points.slice(1, -1)) url.searchParams.append('via', via)
    url.searchParams.set('destination', points.at(-1))
    url.searchParams.set('return', 'summary')
    return url
  }
  throw new Error('Invalid HERE request')
}

function createHereClient(directory, request = fetch, now = Date.now) {
  const pending = new Map()
  return async function getHere(service, params) {
    const url = hereUrl(service, params)
    if (!params.key || typeof params.key !== 'string') throw new Error('Missing HERE key')
    url.searchParams.set('apiKey', params.key)
    const id = createHash('sha256').update(url.href).digest('hex')
    if (pending.has(id)) return pending.get(id)

    // The filename is per service, not per location, route, browser or key.
    // Reserve before requesting so a crash or restart cannot reset the limit.
    const file = path.join(directory, service + '.json')
    fs.mkdirSync(directory, { recursive: true })
    const time = now()
    if (fs.existsSync(file)) {
      const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Number.isFinite(cache.time)) throw new Error('Invalid HERE cache')
      if (time - cache.time < refreshMs) {
        if (cache.id === id && cache.data) return cache.data
        throw new Error('HERE refresh limit reached')
      }
    }
    fs.writeFileSync(file, JSON.stringify({ id, time }))
    const response = request(url, { signal: AbortSignal.timeout(12000), redirect: 'error' })
      .then(async res => {
        if (!res.ok) throw new Error('HERE request failed')
        const data = await res.json()
        fs.writeFileSync(file, JSON.stringify({ id, time, data }))
        return data
      })
      .finally(() => pending.delete(id))
    pending.set(id, response)
    return response
  }
}

module.exports = { createHereClient }
