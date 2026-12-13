const assert = require('node:assert/strict')
const { once } = require('node:events')
const test = require('node:test')
const app = require('../app')

test('the simulator serves its browser bundles without exposing node_modules', async t => {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const html = await (await fetch(base)).text()
  const bundles = [...html.matchAll(/(?:src|href)="(vendor\/[^"]+)"/g)]
  assert.ok(bundles.length > 0)
  for (const [, file] of bundles) {
    const response = await fetch(base + '/' + file)
    assert.equal(response.status, 200, file)
    assert.match(response.headers.get('content-type'), file.endsWith('.css') ? /css/ : /javascript/)
    assert.ok((await response.arrayBuffer()).byteLength > 0)
  }
  for (const file of ['/vendor/express/package.json', '/node_modules/express/package.json']) {
    assert.equal((await fetch(base + file)).status, 404)
  }
})
