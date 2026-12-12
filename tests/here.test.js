const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHereClient } = require('../here')

function cache(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'weatherscan-test-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}

const routes = { key: 'example', points: ['27,-97', '27.1,-97', '27.2,-97', '27.3,-97'] }
const incidents = { key: 'example', area: 'circle:27,-97;r=15000' }

test('one HERE call per service per 16 minutes across tabs, refreshes and restarts', async t => {
  const dir = cache(t)
  const urls = []
  let time = 0
  const client = () => createHereClient(dir, async url => {
    urls.push(url)
    return { ok: true, json: async () => ({ results: [urls.length] }) }
  }, () => time)
  const here = client()
  const results = await Promise.all(Array.from({ length: 8 }, () => here('routes', routes)))
  assert.equal(urls.length, 1)
  assert.deepEqual(urls[0].searchParams.getAll('via'), routes.points.slice(1, 3))
  assert.ok(results.every(result => result.results[0] === 1))
  await here('incidents', incidents)
  assert.equal(urls[1].searchParams.has('type'), false)
  time = 16 * 60000 - 1
  assert.deepEqual(await client()('routes', routes), results[0])
  await assert.rejects(client()('incidents', { ...incidents, area: 'circle:28,-97;r=15000' }))
  assert.equal(urls.length, 2)
  time++
  await here('routes', routes)
  assert.equal(urls.length, 3)
  assert.ok(!fs.readFileSync(path.join(dir, 'routes.json'), 'utf8').includes(routes.key))
})

test('failed attempts consume the interval and unsafe requests never reach HERE', async t => {
  let count = 0
  const dir = cache(t)
  const here = createHereClient(dir, async () => { count++; return { ok: false } })
  await assert.rejects(here('routes', { ...routes, points: ['27,-97', ''] }))
  await assert.rejects(here('../routes', routes))
  assert.equal(count, 0)
  await assert.rejects(here('routes', routes))
  await assert.rejects(here('routes', routes))
  assert.equal(count, 1)
  fs.writeFileSync(path.join(dir, 'incidents.json'), 'bad state')
  await assert.rejects(here('incidents', incidents))
  assert.equal(count, 1)
})
