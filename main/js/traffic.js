// Criticality determines the badge and breaks ties between start times.
const trafficSeverity = ["critical", "major", "minor", "low"]
const trafficImpacts = ["HIGH IMPACT", "HIGH IMPACT", "MEDIUM IMPACT", "LOW IMPACT"]
const trafficBoundaries = new Map()

async function requestHere(service, params) {
  const response = await fetch("/api/here/" + service, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params)
  })
  if (!response.ok) throw new Error("HERE " + service + " unavailable")
  return response.json()
}

async function getTrafficIncidents(traffic, key) {
  const { lat, lon, cityView, incidentRadiusMeters } = traffic
  const radius = Number.isFinite(incidentRadiusMeters) && incidentRadiusMeters > 0 ? incidentRadiusMeters : 4000
  let boundary
  if (traffic.autoFind && cityView?.locationName === traffic.locationName && cityView?.boundary) {
    boundary = trafficBoundaries.get(cityView.boundary)
    if (!boundary) {
      try {
        boundary = await $.getJSON(cityView.boundary)
        trafficBoundaries.set(cityView.boundary, boundary)
      } catch (error) {
        console.warn("Traffic boundary unavailable, using the configured radius.", error)
      }
    }
  }

  const area = boundary ? `bbox:${boundary.bbox.join(",")}` : `circle:${lat},${lon};r=${radius}`
  const data = await requestHere("incidents", { area, key })
  return selectTrafficIncidents(data.results, boundary)
}

// Ray casting on GeoJSON [longitude, latitude] coordinates.
function inTrafficRing({ lng, lat }, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[j]
    const [x2, y2] = ring[i]
    if ((y1 > lat) !== (y2 > lat) && lng < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) {
      inside = !inside
    }
  }
  return inside
}

function selectTrafficIncidents(results, boundary) {
  const incidents = []
  for (const { location, incidentDetails: details } of results) {
    const desc = details?.description?.value
    // HERE can return just a generic summary with no street or intersection.
    const separator = desc?.indexOf(" - ") ?? -1
    if (separator <= 0) continue

    // HERE's bounding box can also return roads in neighboring towns.
    if (boundary && !location?.shape?.links.some(link => link.points.some(point =>
      boundary.geometry.coordinates.some(([outer, ...holes]) =>
        inTrafficRing(point, outer) && !holes.some(hole => inTrafficRing(point, hole))
      )
    ))) continue

    const street = desc.slice(0, separator).replace(/^(At|Between) /, "")
      .replace(/northbound/g, "NB").replace(/southbound/g, "SB")
      .replace(/eastbound/g, "EB").replace(/westbound/g, "WB")
    const type = details.type === "construction" ? "Construction" : details.typeDescription?.value || "Incident"
    const rank = trafficSeverity.indexOf(details.criticality)
    const impact = trafficImpacts[rank] ?? "UNRATED"
    const start = Date.parse(details.startTime)
    const time = Number.isFinite(start) ? start : Date.parse(details.entryTime)
    incidents.push({
      title: type + ", " + street, desc, impact,
      time: Number.isFinite(time) ? time : -Infinity,
      rank: rank < 0 ? trafficSeverity.length : rank
    })
  }

  // Sort the entire city feed before filling the three two-incident pages.
  return incidents.sort((a, b) => b.time - a.time || a.rank - b.rank).slice(0, 6)
}

async function getTrafficFlow(traffic, key) {
  // Keep preset routes local to the city they describe.
  if (traffic.routesLocation && traffic.routesLocation !== traffic.locationName) return []
  const routes = (traffic.routes ?? []).filter(route => route?.from?.trim() && route.to?.trim()).slice(0, 6)
  if (!routes.length) return []

  // Each stopover starts a section. Skip connecting legs between disjoint routes.
  const points = []
  const sections = routes.map(route => {
    if (points.at(-1) !== route.from.trim()) points.push(route.from.trim())
    points.push(route.to.trim())
    return points.length - 2
  })
  const data = await requestHere("routes", { points, key })
  const legs = data.routes?.[0]?.sections
  if (legs?.length !== points.length - 1) return []

  return routes.flatMap((route, i) => {
    const summary = legs[sections[i]]?.summary
    if (!Number.isFinite(summary?.duration) || !Number.isFinite(summary.length) ||
        summary.duration <= 0 || summary.length <= 0) return []
    const mph = Math.round(summary.length / summary.duration * 2.236936)
    return [{
      from: route.fromStreet, to: route.toStreet,
      routeIcon: route.routeIcon ? "images/roadSigns/" + route.routeIcon + ".png" : "",
      number: route.number || "",
      speed: mph,
      travelTime: Math.max(1, Math.round(summary.duration / 60)),
      color: mph <= 25 ? "RED" : mph < 40 ? "YELLOW" : "GREEN"
    }]
  })
}
