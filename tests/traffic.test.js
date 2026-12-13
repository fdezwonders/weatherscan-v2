const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const read = path => readFileSync(join(__dirname, '../main', path), 'utf8')
const traffic = read('js/traffic.js')
const boundary = JSON.parse(read('configs/corpus-christi.geojson'))

function report(criticality, points = []) {
  return {
    incidentDetails: { criticality, type: 'construction', description: { value: 'At Main St - Lane closed' } },
    location: { shape: { links: [{ points }] } }
  }
}

test('uses severity to break ties for undated reports and skips reports without streets', () => {
  const context = vm.createContext({})
  vm.runInContext(traffic, context)
  const reports = ['low', 'minor', 'low', 'low', 'low', 'low', 'major', 'critical'].map(level => report(level))
  reports.unshift({ incidentDetails: { criticality: 'critical', description: { value: 'Closed' } } })
  const selected = context.selectTrafficIncidents(reports)
  assert.deepEqual(Array.from(selected, item => item.impact), [
    'HIGH IMPACT', 'HIGH IMPACT', 'MEDIUM IMPACT', 'LOW IMPACT', 'LOW IMPACT', 'LOW IMPACT'
  ])
  assert.deepEqual(Array.from(selected, item => item.rank), [0, 1, 2, 3, 3, 3])
  assert.equal(context.selectTrafficIncidents([]).length, 0)
})

test('keeps a road entering Corpus Christi and excludes neighboring towns inside its bounding box', () => {
  const context = vm.createContext({})
  vm.runInContext(traffic, context)
  const portAransas = { lat: 27.83846, lng: -97.06856 }
  const corpusChristi = { lat: 27.71576, lng: -97.41161 }
  const reports = [report('critical', [portAransas]), report('major', [portAransas, corpusChristi])]
  const selected = context.selectTrafficIncidents(reports, boundary)
  assert.equal(selected.length, 1)
  assert.equal(selected[0].impact, 'HIGH IMPACT')
})

test('uses the city boundary only for the matching location and caches it between refreshes', async () => {
  const requests = []
  const context = vm.createContext({ $: { getJSON: async url => {
    requests.push(url)
    return boundary
  } }, fetch: async (url, init) => {
    assert.equal(url, '/api/here/incidents')
    requests.push(JSON.parse(init.body))
    return { ok: true, json: async () => ({ results: [] }) }
  } })
  vm.runInContext(traffic, context)
  const settings = { autoFind: true, locationName: 'Corpus Christi',
    cityView: { locationName: 'Corpus Christi', boundary: 'configs/corpus-christi.geojson' } }
  await context.getTrafficIncidents(settings, 'test')
  await context.getTrafficIncidents(settings, 'test')
  await context.getTrafficIncidents({ ...settings, locationName: 'Chicago', lat: 41.88, lon: -87.63 }, 'test')
  assert.equal(requests.length, 4)
  assert.equal(requests[1].area, 'bbox:' + boundary.bbox.join(','))
  assert.equal('type' in requests[1], false)
  assert.equal(requests[3].area, 'circle:41.88,-87.63;r=4000')
})

test('falls back to the configured radius when the boundary file is unavailable', async () => {
  const context = vm.createContext({
    console: { warn() {} },
    $: { getJSON: async () => { throw new Error('Missing file') } },
    fetch: async (url, init) => {
      assert.equal(JSON.parse(init.body).area, 'circle:27.755,-97.41;r=15000')
      return { ok: true, json: async () => ({ results: [report('unknown'), report('low')] }) }
    }
  })
  vm.runInContext(traffic, context)
  const selected = await context.getTrafficIncidents({
    lat: 27.755, lon: -97.41, autoFind: true, locationName: 'Corpus Christi',
    incidentRadiusMeters: 15000,
    cityView: { locationName: 'Corpus Christi', boundary: 'missing.geojson' }
  }, 'test')
  assert.deepEqual(Array.from(selected, item => item.impact), ['LOW IMPACT', 'UNRATED'])
})

test('keeps one continuous overview for every incident count, with or without routes', () => {
  const pkg = { group: 'traffic' }
  const context = vm.createContext({
    dateFns: { isWithinInterval: () => false },
    slideSettings: { order: [{ slideLineup: [pkg] }] }
  })
  vm.runInContext(read('js/slides.js'), context)
  for (let routes = 0; routes <= 6; routes++) {
    for (let count = 0; count <= 6; count++) {
      context.weatherData = { trafficReport: { incidents: Array(count) }, trafficFlow: { routes: Array(routes) } }
      context.manageDurations()
      const maps = pkg.slides.filter(slide => slide.function === 'trafficOverview')
      assert.equal(maps.length, 1)
      const total = pkg.slides.flatMap(slide => slide.duration).reduce((a, b) => a + b)
      assert.equal(total, 60000)
      assert.equal(pkg.slides.some(s => s.function === 'trafficFlow'), routes > 0)
      if (count === 6 && routes === 3) assert.equal(maps[0].duration, 16000)
      if (count) assert.equal(pkg.slides[2].function, 'trafficReport')
    }
  }
})

test('a new minor crash appears ahead of six older critical closures even when they were re-entered later', () => {
  const context = vm.createContext({})
  vm.runInContext(traffic, context)
  const closures = Array.from({ length: 6 }, () => {
    const closure = report('critical')
    Object.assign(closure.incidentDetails, {
      type: 'roadClosure', startTime: '2026-09-09T12:00:00Z', entryTime: '2026-12-12T18:00:00Z'
    })
    return closure
  })
  const crash = report('minor')
  Object.assign(crash.incidentDetails, {
    startTime: '2026-12-12T17:00:00Z',
    type: 'accident', typeDescription: { value: 'Accident' }, description: { value: 'At Oak St - Crash' }
  })
  const selected = context.selectTrafficIncidents([...closures, crash])
  assert.equal(selected.length, 6)
  assert.equal(selected[0].title, 'Accident, Oak St')
  assert.equal(selected[0].impact, 'MEDIUM IMPACT')
})

test('falls back to entry time, compares time zones and puts unknown times last', () => {
  const context = vm.createContext({})
  vm.runInContext(traffic, context)
  const reports = ['critical', 'low', 'minor', 'major'].map(level => report(level))
  reports[1].incidentDetails.startTime = '2026-12-12T12:00:00-06:00'
  reports[2].incidentDetails.entryTime = '2026-12-12T17:30:00Z'
  reports[3].incidentDetails.startTime = 'invalid'
  reports[3].incidentDetails.entryTime = '2026-12-12T18:00:00Z'
  assert.deepEqual(Array.from(context.selectTrafficIncidents(reports), item => item.rank), [1, 3, 2, 0])
})

test('the Corpus Christi preset produces three travel estimates from one HERE request', async () => {
  const settings = JSON.parse(read('configs/yourConfig.json')).jsonSystemSettings.traffic
  const calls = []
  const context = vm.createContext({ fetch: async (url, init) => {
    calls.push({ url, ...JSON.parse(init.body) })
    const sections = [30, 15, 10].map(mps => ({ summary: { length: 3000, duration: 3000 / mps } }))
    return { ok: true, json: async () => ({ routes: [{ sections }] }) }
  } })
  vm.runInContext(traffic, context)
  const rows = await context.getTrafficFlow({ ...settings, locationName: 'Corpus Christi' }, 'test')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/here/routes')
  assert.equal(calls[0].points.length, 4)
  assert.deepEqual(Array.from(rows, r => [r.number, r.speed, r.travelTime, r.color]), [
    ['37', 67, 2, 'GREEN'], ['358', 34, 3, 'YELLOW'], ['358', 22, 5, 'RED']
  ])
  for (const autoFind of [true, false]) {
    assert.equal((await context.getTrafficFlow({ ...settings, autoFind, locationName: 'Chicago' }, 'test')).length, 0)
  }
  assert.equal(calls.length, 1)
})

test('invalid and missing route summaries never produce invented speeds', async () => {
  const context = vm.createContext({})
  vm.runInContext(traffic, context)
  const settings = { routes: [{ from: '27,-97', to: '28,-97' }] }
  assert.equal((await context.getTrafficFlow({}, 'test')).length, 0)
  for (const sections of [[], [{}], [null], [{ summary: { length: 100, duration: 0 } }],
    [{ summary: { length: Infinity, duration: 10 } }]]) {
    context.requestHere = async () => ({ routes: [{ sections }] })
    assert.equal((await context.getTrafficFlow(settings, 'test')).length, 0)
  }
})
