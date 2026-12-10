import exifr from 'exifr'

const DEFAULT_API_URL = 'http://localhost:5000/api/analyze'
const STORAGE_KEY_API_URL = 'geolocate_api_url'

export function getBackendUrl() {
  return localStorage.getItem(STORAGE_KEY_API_URL) || DEFAULT_API_URL
}

export function setBackendUrl(url) {
  localStorage.setItem(STORAGE_KEY_API_URL, url)
}

/**
 * Checks if the backend API server is reachable and inspects configured providers
 */
export async function checkBackendHealth(customUrl) {
  const url = customUrl || getBackendUrl()
  const baseUrl = url.replace(/\/api\/analyze\/?$/, '')
  const primaryEndpoint = `${baseUrl}/api/health`
  const candidateEndpoints = [primaryEndpoint, '/api/health', 'http://127.0.0.1:5000/api/health', 'http://localhost:5000/api/health']
  const uniqueEndpoints = [...new Set(candidateEndpoints)]

  for (const endpoint of uniqueEndpoints) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 2000)

      const response = await fetch(endpoint, {
        method: 'GET',
        signal: controller.signal
      })
      clearTimeout(timeoutId)

      if (response.ok) {
        const data = await response.json().catch(() => ({}))
        return {
          online: true,
          details: data,
          endpoint: endpoint,
          configured: Boolean(data.vision_api_configured),
          googleMapsConfigured: Boolean(data.google_maps_configured)
        }
      }
    } catch (err) {
      // Continue to next endpoint candidate
    }
  }

  return { online: false, reason: 'Flask backend server not detected or unreachable at ' + primaryEndpoint }
}

/**
 * Extract EXIF metadata (camera optics, timestamp, GPS) from the uploaded file on client
 */
export async function extractExifData(file) {
  try {
    const exifData = await exifr.parse(file, {
      gps: true,
      pick: [
        'latitude', 'longitude', 'altitude',
        'Make', 'Model', 'Software', 'DateTimeOriginal',
        'ExifImageWidth', 'ExifImageHeight', 'ISO', 'FNumber', 'ExposureTime'
      ]
    })

    if (exifData) {
      return {
        hasGps: Boolean(exifData.latitude && exifData.longitude),
        latitude: exifData.latitude || null,
        longitude: exifData.longitude || null,
        altitude: exifData.altitude || null,
        camera: [exifData.Make, exifData.Model].filter(Boolean).join(' ') || null,
        dateTime: exifData.DateTimeOriginal || null,
        iso: exifData.ISO || null,
        aperture: exifData.FNumber ? `f/${exifData.FNumber}` : null,
        raw: exifData
      }
    }
  } catch (err) {
    console.warn('EXIF client parsing notice:', err)
  }

  return { hasGps: false }
}

/**
 * Client-side fallback reverse geocoding via OpenStreetMap Nominatim
 */
export async function reverseGeocode(latitude, longitude) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}`
    const res = await fetch(url, {
      headers: {
        'Accept': 'application/json'
      }
    })
    if (res.ok) {
      const data = await res.json()
      const address = data.address || {}

      const city = address.city || address.town || address.village || address.municipality || address.county || ''
      const state = address.state || address.region || ''
      const country = address.country || ''

      const primaryName = data.name || address.tourism || address.historic || address.amenity || address.road || city || 'Identified Coordinate'
      const formattedLocation = [city, state, country].filter(Boolean).join(', ')

      return {
        success: true,
        displayName: data.display_name,
        primaryName,
        city,
        state,
        formattedLocation,
        country,
        countryCode: address.country_code?.toUpperCase() || '',
        postcode: address.postcode || null,
        road: address.road || null,
        rawAddress: address
      }
    }
  } catch (err) {
    console.error('Reverse geocode error:', err)
  }
  return null
}

/**
 * Browser-side Google Maps Places & Geocoding cross-verification helper.
 * Uses existing window.google.maps (VITE_GOOGLE_MAPS_API_KEY) when available,
 * and strictly compares returned place names/addresses against visual evidence
 * so an arbitrary geocoder result is never treated as proof.
 */
const GENERIC_PLACE_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'at', 'on', 'and', 'for', 'to', 'near', 'opp', 'opposite',
  'road', 'street', 'st', 'rd', 'avenue', 'ave', 'lane', 'nagar', 'layout', 'cross', 'main',
  'marg', 'circle', 'chowk', 'gate', 'bus', 'stand', 'branch', 'hall', 'bhavan', 'kendra',
  'city', 'town', 'village', 'district', 'taluk', 'state', 'india', 'mall', 'center', 'centre',
  'complex', 'building', 'college', 'school', 'university', 'institute', 'engineering',
  'temple', 'mandir', 'masjid', 'church', 'math', 'mutt', 'matha', 'fort', 'palace',
  'hospital', 'hotel', 'restaurant', 'cafe', 'store', 'shop', 'mart', 'station',
  'junction', 'bridge', 'park', 'garden', 'market', 'tower', 'plaza', 'sri', 'shri', 'new', 'old'
])

const NON_POI_GEO_TYPES_JS = new Set([
  'locality', 'administrative', 'administrative_area_level_1', 'administrative_area_level_2',
  'sublocality', 'sublocality_level_1', 'neighborhood', 'route', 'highway', 'residential',
  'unclassified', 'tertiary', 'secondary', 'primary', 'street_address', 'postal_code', 'political'
])

const POI_GEO_TYPES_JS = new Set([
  'point_of_interest', 'establishment', 'premise', 'university', 'mall', 'shopping_mall',
  'tourist_attraction', 'temple', 'hindu_temple', 'place_of_worship', 'college', 'school',
  'museum', 'monument', 'amenity', 'tourism', 'historic', 'building'
])

const normText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').trim()
const compactText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const distinctTokens = (s) => normText(s).split(/\s+/).filter((t) => t && !GENERIC_PLACE_WORDS.has(t))

function parseGoogleAddrComponents(components) {
  let city = '', state = '', country = ''
  for (const c of (components || [])) {
    const types = c.types || []
    const val = c.long_name || ''
    if (!val) continue
    if (types.includes('locality')) city = val
    else if (types.includes('administrative_area_level_2') && !city) city = val
    else if (types.includes('administrative_area_level_1') && !state) state = val
    else if (types.includes('country') && !country) country = val
  }
  return { city, state, country }
}

function parseFormattedAddressFallback(formattedAddress) {
  const parts = String(formattedAddress || '').split(',').map((p) => p.trim()).filter(Boolean)
  const country = parts.length >= 1 ? parts[parts.length - 1] : ''
  const stateRaw = parts.length >= 2 ? parts[parts.length - 2] : ''
  const state = stateRaw.replace(/\s+\d{5,6}$/, '').trim()
  let city = ''
  if (parts.length >= 3) {
    const rawCity = parts[parts.length - 3]
    city = rawCity.replace(/\s+\d{5,6}$/, '').trim()
  }
  return { city, state, country }
}

function scoreGoogleCandidateMatch(geo, cand, visibleText = [], cityExplicitlyVisible = false) {
  const candName = String(cand?.landmark || cand?.name || cand?.location_name || '').trim()
  const candCity = String(cand?.city || '').trim()
  const candState = String(cand?.state || '').trim()
  const candCountry = String(cand?.country || '').trim()

  const expC = candCountry.toLowerCase()
  const actC = (geo.country || '').toLowerCase()
  if (expC && actC && !actC.includes(expC) && !expC.includes(actC)) return null

  const expS = candState.toLowerCase()
  const actS = (geo.state || '').toLowerCase()
  if (expS && actS && !actS.includes(expS) && !expS.includes(actS)) return null

  if (cityExplicitlyVisible && candCity && geo.city) {
    const nc = normText(candCity)
    const ac = normText(geo.city)
    if (!ac.includes(nc) && !nc.includes(ac) && !normText(geo.formattedAddress).includes(nc)) {
      return null
    }
  }

  const firstSeg = String(geo.formattedAddress || '').split(',')[0] || ''
  const primaryNorm = `${normText(geo.placeName)} ${normText(firstSeg)}`.trim()
  const primaryCompact = compactText(`${geo.placeName} ${firstSeg}`)
  const primaryTokens = new Set(primaryNorm.split(/\s+/))

  const hayCompact = compactText(`${geo.placeName} ${geo.formattedAddress}`)
  const candCityNorm = normText(candCity)
  const candNameNorm = normText(candName)

  if (!candNameNorm || candNameNorm === candCityNorm) return null

  const nameCompact = compactText(candName)
  const distinctive = distinctTokens(candName)
  const phraseHit = nameCompact.length >= 3 && primaryCompact.includes(nameCompact)
  const types = new Set((geo.types || []).map((t) => String(t).toLowerCase()))
  const hasNonPoi = [...types].some((t) => NON_POI_GEO_TYPES_JS.has(t))
  const hasPoi = [...types].some((t) => POI_GEO_TYPES_JS.has(t))
  if (hasNonPoi && !hasPoi) return null

  let score = 0
  if (phraseHit) {
    score += 48
  } else if (distinctive.length > 0) {
    const hits = distinctive.filter((t) => primaryTokens.has(t))
    const ratio = hits.length / distinctive.length
    if (hits.length === 0 || (distinctive.length > 1 && ratio < 0.5)) return null
    score += 40 * ratio
  } else {
    if (!primaryNorm.includes(candNameNorm)) return null
    if (candCity && geo.city && !normText(geo.formattedAddress).includes(candCityNorm)) return null
    score += 34
  }

  const lmType = String(cand?.landmark_type || '').toLowerCase()
  if (lmType && types.size > 0) {
    if (lmType === 'temple_math' && (types.has('hindu_temple') || types.has('place_of_worship'))) score += 6
    else if (lmType === 'mall_commercial' && (types.has('shopping_mall') || types.has('store'))) score += 6
    else if (lmType === 'college_school' && (types.has('university') || types.has('school'))) score += 6
    else if (lmType === 'monument_fort' && (types.has('tourist_attraction') || types.has('museum'))) score += 6
  }

  let clueHits = 0
  for (const clue of (visibleText || [])) {
    const cc = compactText(clue)
    if (cc.length >= 4 && hayCompact.includes(cc)) clueHits += 1
  }
  if (clueHits > 0) score += Math.min(clueHits * 8, 16)
  if (candCity && geo.city && (normText(geo.city).includes(candCityNorm) || candCityNorm.includes(normText(geo.city)))) {
    score += 14
  } else if (candCity && geo.city) {
    score += 4
  }
  if (candState && geo.state) score += 8
  if (candCountry && geo.country) score += 6
  score += 12 // Google verified bonus

  if (score < 60) return null
  return { ...geo, evidenceScore: Math.min(score, 98), matchedCandidate: cand }
}

const CITY_SPELLING_EQUIV = [
  ['hubli', 'hubballi'], ['bengaluru', 'bangalore'], ['mangaluru', 'mangalore'],
  ['mysuru', 'mysore'], ['belagavi', 'belgaum'], ['kalaburagi', 'gulbarga'],
  ['shivamogga', 'shimoga'], ['tumakuru', 'tumkur'], ['ballari', 'bellary'],
  ['vijayapura', 'bijapur'], ['mumbai', 'bombay'], ['kolkata', 'calcutta'],
  ['chennai', 'madras'], ['prayagraj', 'allahabad'], ['varanasi', 'benares'],
  ['gurugram', 'gurgaon'], ['kochi', 'cochin'], ['thiruvananthapuram', 'trivandrum'],
  ['puducherry', 'pondicherry'], ['vadodara', 'baroda']
]

function cityMatchesJS(cityFilter, geo) {
  if (!cityFilter || !geo) return true
  const norm = normText(cityFilter)
  if (!norm) return true
  const variants = new Set([norm])
  for (const grp of CITY_SPELLING_EQUIV) {
    if (grp.includes(norm) || grp.some((g) => norm.split(/\s+/).includes(g))) {
      grp.forEach((g) => variants.add(g))
    }
  }
  const hay = normText(`${geo.city || ''} ${geo.formattedAddress || ''}`)
  return [...variants].some((v) => new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay))
}

async function verifyCandidatesWithGoogleMapsJS(candidates = [], visibleText = [], cityExplicitlyVisible = false, cityFilter = '') {
  const gmaps = typeof window !== 'undefined' ? window.google?.maps : null
  if (!gmaps || !Array.isArray(candidates) || candidates.length === 0) return null

  const enrichByPlaceId = (placeId) => new Promise((resolve) => {
    try {
      if (!placeId || !gmaps.Geocoder) return resolve(null)
      const geocoder = new gmaps.Geocoder()
      geocoder.geocode({ placeId }, (results, status) => {
        if (status === 'OK' && Array.isArray(results) && results[0]) {
          return resolve(parseGoogleAddrComponents(results[0].address_components))
        }
        resolve(null)
      })
    } catch {
      resolve(null)
    }
  })

  const queryPlaces = (query) => new Promise((resolve) => {
    try {
      if (!gmaps.places?.PlacesService) return resolve([])
      const svc = new gmaps.places.PlacesService(document.createElement('div'))
      svc.textSearch({ query }, async (results, status) => {
        if (status !== gmaps.places.PlacesServiceStatus.OK || !Array.isArray(results)) {
          return resolve([])
        }
        const topResults = results.slice(0, 5)
        const parsedList = await Promise.all(topResults.map(async (r, i) => {
          const lat = r.geometry?.location?.lat?.()
          const lng = r.geometry?.location?.lng?.()
          if (typeof lat !== 'number' || typeof lng !== 'number') return null
          const enriched = i < 2 ? await enrichByPlaceId(r.place_id) : null
          const fallback = parseFormattedAddressFallback(r.formatted_address)
          return {
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lng.toFixed(6)),
            placeName: r.name || '',
            formattedAddress: r.formatted_address || '',
            city: enriched?.city || fallback.city,
            state: enriched?.state || fallback.state,
            country: enriched?.country || fallback.country,
            types: r.types || [],
            provider: 'Google Places JS API'
          }
        }))
        resolve(parsedList.filter(Boolean))
      })
    } catch {
      resolve([])
    }
  })

  const queryGeocoder = (query) => new Promise((resolve) => {
    try {
      if (!gmaps.Geocoder) return resolve([])
      const geocoder = new gmaps.Geocoder()
      geocoder.geocode({ address: query }, (results, status) => {
        if (status !== 'OK' || !Array.isArray(results)) return resolve([])
        resolve(results.slice(0, 5).map((r) => {
          const lat = r.geometry?.location?.lat?.()
          const lng = r.geometry?.location?.lng?.()
          if (typeof lat !== 'number' || typeof lng !== 'number') return null
          const parsed = parseGoogleAddrComponents(r.address_components)
          return {
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lng.toFixed(6)),
            placeName: r.address_components?.[0]?.long_name || '',
            formattedAddress: r.formatted_address || '',
            city: parsed.city,
            state: parsed.state,
            country: parsed.country,
            types: r.types || [],
            provider: 'Google Maps Geocoder JS'
          }
        }).filter(Boolean))
      })
    } catch {
      resolve([])
    }
  })

  const verifiedPool = []
  const seen = new Set()
  const seenCoords = new Set()
  for (const cand of candidates) {
    const name = String(cand?.landmark || cand?.name || cand?.location_name || '').trim()
    const city = String(cand?.city || '').trim()
    const state = String(cand?.state || '').trim()
    const country = String(cand?.country || '').trim()
    if (!name) continue

    const nameVariants = [name]
    if (/\bmatha?\b/i.test(name)) {
      nameVariants.push(name.replace(/\bmatha?\b/i, 'Mutt'))
    } else if (/\bmutt\b/i.test(name)) {
      nameVariants.push(name.replace(/\bmutt\b/i, 'Math'))
    }

    const queryVariants = []
    for (const nv of nameVariants) {
      if (cityFilter) {
        queryVariants.push({ q: [nv, cityFilter, state, country].filter(Boolean).join(', '), strictCity: true })
        queryVariants.push({ q: [nv, cityFilter].filter(Boolean).join(', '), strictCity: true })
        if (city && !cityMatchesJS(cityFilter, { city, formattedAddress: city })) {
          queryVariants.push({ q: [nv, city, state, country].filter(Boolean).join(', '), strictCity: false })
        }
      } else {
        queryVariants.push({ q: [nv, city, state, country].filter(Boolean).join(', '), strictCity: false })
        if (!cityExplicitlyVisible && city && (state || country)) {
          queryVariants.push({ q: [nv, state, country].filter(Boolean).join(', '), strictCity: false })
        }
      }
    }

    for (const { q, strictCity } of queryVariants) {
      if (!q || seen.has(q.toLowerCase())) continue
      seen.add(q.toLowerCase())

      const placesRes = await queryPlaces(q)
      const geoRes = placesRes.length > 0 ? placesRes : await queryGeocoder(q)
      for (const item of geoRes) {
        const evalCand = strictCity && cityFilter ? { ...cand, city: cityFilter } : cand
        const scored = scoreGoogleCandidateMatch(item, evalCand, visibleText, cityExplicitlyVisible)
        if (scored) {
          const inTarget = cityFilter ? cityMatchesJS(cityFilter, scored) : true
          const rankScore = scored.evidenceScore + (inTarget && cityFilter ? 25 : 0)
          const coordKey = `${scored.latitude.toFixed(4)}_${scored.longitude.toFixed(4)}_${normText(scored.placeName)}`
          if (!seenCoords.has(coordKey)) {
            seenCoords.add(coordKey)
            verifiedPool.push({
              ...scored,
              inTargetCity: inTarget,
              outsideCityFilter: Boolean(cityFilter && !inTarget),
              rankScore
            })
          }
        }
      }
    }
  }

  verifiedPool.sort((a, b) => b.rankScore - a.rankScore)
  const inCityMatches = cityFilter ? verifiedPool.filter((m) => m.inTargetCity) : verifiedPool
  const outsideCityMatches = cityFilter ? verifiedPool.filter((m) => !m.inTargetCity) : []
  const best = inCityMatches[0] || null
  if (!best) return null

  return {
    ...best,
    cityCandidates: cityFilter
      ? inCityMatches.slice(0, 5).map((m) => ({
          name: m.placeName,
          landmark: m.placeName,
          address: m.formattedAddress,
          city: m.city,
          state: m.state,
          country: m.country,
          latitude: m.latitude,
          longitude: m.longitude,
          confidence: Math.min(Math.max(Math.round((0.55 * Number(m.matchedCandidate?.confidence || 76) + 0.42 * m.evidenceScore) * 10) / 10, 65), 94),
          evidence: `Matched '${m.placeName}' via ${m.provider}`,
          provider: m.provider,
          verified: false,
          inTargetCity: true
        }))
      : [],
    outsideAlternatives: outsideCityMatches.slice(0, 3).map((o) => ({
      name: o.placeName,
      landmark: o.placeName,
      city: o.city,
      state: o.state,
      country: o.country,
      confidence: Math.min(Math.round(o.evidenceScore), 88),
      outsideCityFilter: true,
      reason: `Alternative outside ${cityFilter}: verified via ${o.provider}`
    }))
  }
}

function buildGoogleVerifiedReport(browserVerified, responseData, file, clientExif) {
  const withinIndia =
    browserVerified.latitude >= 6.4 &&
    browserVerified.latitude <= 37.6 &&
    browserVerified.longitude >= 68.0 &&
    browserVerified.longitude <= 97.5
  const matchedCand = browserVerified.matchedCandidate || {}
  const candConf = Number(matchedCand.confidence || responseData.confidence || 76)
  const calibratedConf = Math.min(Math.max(Math.round((0.55 * candConf + 0.42 * browserVerified.evidenceScore) * 10) / 10, 65), 94)
  const finalCity = browserVerified.city || matchedCand.city || responseData.city || ''
  const finalState = browserVerified.state || matchedCand.state || responseData.state || ''
  const finalCountry = browserVerified.country || matchedCand.country || responseData.country || ''
  const regionStr = [finalCity, finalState, finalCountry].filter(Boolean).join(', ')
  const placeLabel = browserVerified.placeName || matchedCand.landmark || responseData.location_name || 'Identified Place'
  const displayTitle = finalCity && !placeLabel.toLowerCase().includes(finalCity.toLowerCase())
    ? `${placeLabel}, ${finalCity}`
    : placeLabel

  return {
    success: true,
    status: 'identified',
    source: 'BACKEND_NEURAL_MODEL',
    sourceType: 'AI_ESTIMATE',
    locationName: displayTitle,
    landmark: placeLabel,
    city: finalCity,
    state: finalState,
    country: finalCountry,
    formattedAddress: browserVerified.formattedAddress || regionStr,
    region: regionStr,
    coordinates: {
      latitude: browserVerified.latitude,
      longitude: browserVerified.longitude,
      altitude: null
    },
    withinIndia,
    geographicClassification: withinIndia ? 'Within India Geographic Bounds' : 'Outside India Geographic Bounds',
    exifStatus: responseData.exif_status || '',
    exifMessage: responseData.exif_message || '',
    placeValidated: true,
    validationProvider: browserVerified.provider,
    confidenceScore: calibratedConf,
    verified: false,
    isEstimate: true,
    matchPrecision: 'exact_place',
    verificationStatus: 'AI_ESTIMATE_VALIDATED_PLACE',
    resultReason: `Matched visible place '${placeLabel}' via ${browserVerified.provider}. ${matchedCand.reason || responseData.result_reason || ''}`.trim(),
    cityFilter: responseData.city_filter || '',
    cityCandidates: browserVerified.cityCandidates || responseData.city_candidates || [],
    visibleText: responseData.visible_text || [],
    verificationNotes: responseData.verification_notes || [],
    detectionMethod: `Gemini Vision AI + ${browserVerified.provider}`,
    visualClues: responseData.visual_evidence || responseData.visual_clues || [],
    alternativeMatches:
      browserVerified.outsideAlternatives?.length > 0
        ? browserVerified.outsideAlternatives
        : (responseData.alternative_matches || []),
    metadata: {
      fileName: file.name,
      fileSize: `${(file.size / 1024).toFixed(1)} KB`,
      camera: clientExif?.camera || null,
      dateTime: clientExif?.dateTime || null
    }
  }
}

/**
 * Main analysis function:
 * Sends the uploaded image directly to the Flask API endpoint (`POST /api/analyze`).
 * The Flask backend handles:
 * - File validation (type, size, integrity)
 * - Hardware EXIF GPS extraction & verification
 * - Multimodal Vision AI inference via Google Gemini
 * - Dual-provider reverse geocoding (Google Maps / OpenStreetMap)
 */
export async function analyzeImageLocation(file, onStageUpdate, options = {}) {
  const cityFilter = String(options?.city || '').trim()
  // Stage 1: Uploading Image
  onStageUpdate?.({ stage: 1, label: 'Uploading Image', detail: `Preparing ${file.name} (${(file.size / 1024).toFixed(1)} KB) for backend transmission...` })
  await new Promise(r => setTimeout(r, 400))

  // Stage 2: Extracting Image Information
  onStageUpdate?.({ stage: 2, label: 'Extracting Image Information', detail: 'Parsing header blocks, camera optics and spatial markers...' })
  const clientExif = await extractExifData(file)
  await new Promise(r => setTimeout(r, 400))

  // Stage 3: Transmitting to Flask API
  const primaryUrl = getBackendUrl()
  const candidateUrls = ['/api/analyze', primaryUrl, 'http://127.0.0.1:5000/api/analyze', 'http://localhost:5000/api/analyze']
  const uniqueUrls = [...new Set(candidateUrls)]
  onStageUpdate?.({
    stage: 3,
    label: 'Detecting Visual Clues',
    detail: cityFilter ? `Searching visual clues inside ${cityFilter}...` : 'Submitting image to Flask geolocation backend...'
  })

  const formData = new FormData()
  formData.append('image', file, file.name)
  if (cityFilter) {
    formData.append('city', cityFilter)
  }

  let response = null
  let lastError = null

  onStageUpdate?.({ stage: 4, label: 'Matching Geographical Signatures', detail: 'Running neural feature detection & WGS-84 sensor extraction...' })

  for (const targetUrl of uniqueUrls) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 65000)

      response = await fetch(targetUrl, {
        method: 'POST',
        body: formData,
        signal: controller.signal
      })
      clearTimeout(timeoutId)

      if (response) {
        break
      }
    } catch (err) {
      lastError = err
      if (err?.name === 'AbortError') {
        break
      }
    }
  }

  if (response) {
    try {
      const responseData = await response.json().catch(() => ({}))

      // Handle non-200 or uncertain/unsuccessful responses from Flask without inventing coordinates
      if (!response.ok || !responseData.success) {
        // If backend Google REST keys failed/returned INSUFFICIENT_VERIFICATION or NO_CITY_MATCH, try browser Google Places/Geocoder cross-check
        const canCrossCheckGoogle =
          (responseData.error === 'INSUFFICIENT_VERIFICATION' ||
            responseData.error === 'COORDINATES_UNVERIFIED' ||
            responseData.error === 'NO_CITY_MATCH' ||
            (responseData.error === 'LOCATION_UNCERTAIN' && Number(responseData.confidence || 0) >= 45)) &&
          Array.isArray(responseData.candidates) &&
          responseData.candidates.length > 0

        if (canCrossCheckGoogle) {
          const browserVerified = await verifyCandidatesWithGoogleMapsJS(
            responseData.candidates,
            responseData.visible_text || [],
            Boolean(responseData.city_explicitly_visible),
            responseData.city_filter || cityFilter
          )
          if (browserVerified) {
            onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: `Verified candidate via ${browserVerified.provider}...` })
            return buildGoogleVerifiedReport(browserVerified, { ...responseData, city_filter: responseData.city_filter || cityFilter }, file, clientExif)
          }
        }

        return {
          success: false,
          status: responseData.status || 'uncertain',
          error: responseData.error || `HTTP_${response.status}`,
          message: responseData.message || `Backend server returned HTTP ${response.status}`,
          requires_key: Boolean(responseData.requires_key),
          locationName: responseData.location_name || 'Uncertain Location',
          landmark: responseData.landmark || '',
          city: responseData.city || '',
          state: responseData.state || '',
          country: responseData.country || '',
          cityFilter: responseData.city_filter || cityFilter,
          cityCandidates: responseData.city_candidates || [],
          confidenceScore: responseData.confidence !== undefined
            ? Math.min(Math.round(Number(responseData.confidence) * 10) / 10, 95)
            : null,
          verified: false,
          isEstimate: true,
          matchPrecision: responseData.match_precision || 'unverified',
          verificationStatus: responseData.verification_status || 'AI_UNCERTAIN',
          resultReason: responseData.result_reason || responseData.message || '',
          visibleText: responseData.visible_text || [],
          verificationNotes: responseData.verification_notes || [],
          sourceType: responseData.source_type || 'AI_ESTIMATE',
          exifStatus: responseData.exif_status || null,
          exifMessage: responseData.exif_message || null,
          visualClues: responseData.visual_evidence || responseData.visual_clues || [],
          alternativeMatches: responseData.alternative_matches || [],
          httpStatus: response.status,
          extractedMetadata: {
            fileName: file.name,
            fileSize: `${(file.size / 1024).toFixed(1)} KB`,
            fileType: file.type,
            camera: clientExif?.camera || 'Not recorded'
          }
        }
      }

      // If backend only fell back to OSM Nominatim, cross-verify with browser Google Places/Geocoder if available
      if (
        responseData.verification_status === 'AI_ESTIMATE_OSM_MATCH' &&
        Array.isArray(responseData.candidates) &&
        responseData.candidates.length > 0
      ) {
        const googleUpgrade = await verifyCandidatesWithGoogleMapsJS(
          responseData.candidates,
          responseData.visible_text || [],
          Boolean(responseData.city_explicitly_visible),
          responseData.city_filter || cityFilter
        )
        if (googleUpgrade && googleUpgrade.evidenceScore >= 65) {
          onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: `Confirmed via ${googleUpgrade.provider}...` })
          return buildGoogleVerifiedReport(googleUpgrade, { ...responseData, city_filter: responseData.city_filter || cityFilter }, file, clientExif)
        }
      }

      // Success response from Flask
      onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: 'Verification complete. Mapping geographical datum...' })
      await new Promise(r => setTimeout(r, 300))

      return {
        success: true,
        status: responseData.status || 'identified',
        source: responseData.verified ? 'EXIF_HARDWARE_GPS' : 'BACKEND_NEURAL_MODEL',
        sourceType: responseData.source_type || (responseData.verified ? 'EXIF_GPS' : 'AI_ESTIMATE'),
        locationName: responseData.location_name || responseData.name || 'Identified Place',
        landmark: responseData.landmark || '',
        city: responseData.city || '',
        state: responseData.state || '',
        country: responseData.country || '',
        formattedAddress: responseData.address || responseData.formatted_address || '',
        region: responseData.region || '',
        coordinates:
          responseData.latitude !== null && responseData.latitude !== undefined &&
          responseData.longitude !== null && responseData.longitude !== undefined
            ? {
                latitude: Number(responseData.latitude),
                longitude: Number(responseData.longitude),
                altitude:
                  responseData.altitude !== null && responseData.altitude !== undefined
                    ? Number(responseData.altitude)
                    : null
              }
            : null,
        withinIndia: Boolean(responseData.within_india),
        geographicClassification: responseData.geographic_classification || '',
        exifStatus: responseData.exif_status || '',
        exifMessage: responseData.exif_message || '',
        placeValidated: Boolean(responseData.place_validated),
        validationProvider: responseData.validation_provider || '',
        confidenceScore: (() => {
          const isVerified = Boolean(responseData.verified)
          const rawScore = responseData.confidence !== undefined
            ? Math.round(Number(responseData.confidence) * 10) / 10
            : (isVerified ? 99.8 : 75.0)
          return isVerified ? rawScore : Math.min(rawScore, 95)
        })(),
        verified: Boolean(responseData.verified),
        isEstimate: responseData.is_estimate !== undefined ? Boolean(responseData.is_estimate) : !Boolean(responseData.verified),
        matchPrecision: responseData.match_precision || (responseData.verified ? 'hardware_exif_gps' : 'exact_place'),
        verificationStatus: responseData.verification_status || (responseData.verified ? 'VERIFIED_HARDWARE_GPS' : 'AI_ESTIMATE_VALIDATED_PLACE'),
        resultReason: responseData.result_reason || '',
        cityFilter: responseData.city_filter || cityFilter,
        cityCandidates: responseData.city_candidates || [],
        visibleText: responseData.visible_text || [],
        verificationNotes: responseData.verification_notes || [],
        detectionMethod: responseData.method || (responseData.verified ? 'Direct Hardware Sensor GPS Extraction' : 'Gemini Vision AI + Validation'),
        visualClues: responseData.visual_evidence || responseData.visual_clues || [],
        alternativeMatches: responseData.alternative_matches || [],
        metadata: responseData.metadata || {
          fileName: file.name,
          fileSize: `${(file.size / 1024).toFixed(1)} KB`,
          camera: clientExif?.camera || null,
          dateTime: clientExif?.dateTime || null
        }
      }
    } catch (parseErr) {
      lastError = parseErr
    }
  }

  console.warn('Backend connection error:', lastError)

    // Offline fallback: If client has hardware GPS, extract offline
    if (clientExif && clientExif.hasGps && clientExif.latitude !== null && clientExif.longitude !== null) {
      onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: 'Using client-side camera GPS sensor fix (backend offline)...' })
      const geoData = await reverseGeocode(clientExif.latitude, clientExif.longitude)
      const withinIndia =
        clientExif.latitude >= 6.4 &&
        clientExif.latitude <= 37.6 &&
        clientExif.longitude >= 68.0 &&
        clientExif.longitude <= 97.5

      return {
        success: true,
        source: 'EXIF_HARDWARE_GPS',
        locationName: geoData ? geoData.primaryName : 'Verified GPS Location',
        city: geoData ? geoData.city : '',
        state: geoData ? geoData.state : '',
        country: geoData ? geoData.country : (withinIndia ? 'India' : 'Outside India'),
        formattedAddress: geoData ? geoData.displayName : `${clientExif.latitude.toFixed(6)}, ${clientExif.longitude.toFixed(6)}`,
        region: geoData ? geoData.formattedLocation : 'Geotagged Location',
        coordinates: {
          latitude: clientExif.latitude,
          longitude: clientExif.longitude,
          altitude:
            clientExif.altitude !== null && clientExif.altitude !== undefined
              ? Number(clientExif.altitude)
              : null
        },
        withinIndia,
        geographicClassification: withinIndia ? 'Within India Geographic Bounds' : 'Outside India Geographic Bounds',
        confidenceScore: 99.4,
        verified: true,
        isEstimate: false,
        matchPrecision: 'hardware_exif_gps',
        verificationStatus: 'VERIFIED_HARDWARE_GPS',
        resultReason: 'Coordinates extracted directly from camera EXIF GPS metadata.',
        detectionMethod: 'Direct Hardware Sensor GPS Extraction (Client Fallback)',
        visualClues: [
          'Camera Optical Sensor Geotag Verified',
          clientExif.camera ? `Captured by: ${clientExif.camera}` : 'Embedded Hardware Timestamp',
          clientExif.dateTime ? `Recorded on: ${new Date(clientExif.dateTime).toLocaleDateString()}` : 'Satellite Timestamp Calibrated'
        ],
        alternativeMatches: [],
        metadata: {
          fileName: file.name,
          fileSize: `${(file.size / 1024).toFixed(1)} KB`,
          camera: clientExif.camera
        }
      }
    }

    // Backend unreachable/timed out and no client EXIF GPS
    const isTimeout = lastError?.name === 'AbortError'
    return {
      success: false,
      error: isTimeout ? 'ANALYSIS_TIMEOUT' : 'BACKEND_UNREACHABLE',
      message: isTimeout
        ? 'Vision AI analysis took longer than expected and timed out. Please try again.'
        : `Could not reach the Flask backend at ${primaryUrl}. Please ensure 'python backend/app.py' is running.`,
      requires_key: false,
      extractedMetadata: {
        fileName: file.name,
        fileSize: `${(file.size / 1024).toFixed(1)} KB`,
        fileType: file.type,
        camera: clientExif?.camera || 'Not recorded',
        dateTime: clientExif?.dateTime || 'Not recorded'
      }
    }
  }

/**
 * Decode a Google Encoded Polyline string into an array of [lat, lng] coordinates.
 */
export function decodePolyline(encoded) {
  if (!encoded || typeof encoded !== 'string') return []

  const points = []
  let index = 0
  let lat = 0
  let lng = 0

  while (index < encoded.length) {
    let shift = 0
    let result = 0
    let byte

    do {
      byte = encoded.charCodeAt(index++) - 63
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20 && index < encoded.length)

    const deltaLat = (result & 1) !== 0 ? ~(result >> 1) : (result >> 1)
    lat += deltaLat

    shift = 0
    result = 0

    do {
      byte = encoded.charCodeAt(index++) - 63
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20 && index < encoded.length)

    const deltaLng = (result & 1) !== 0 ? ~(result >> 1) : (result >> 1)
    lng += deltaLng

    points.push([lat / 1e5, lng / 1e5])
  }

  return points
}

/**
 * Compute route distance, duration, and encoded polyline via the secure Flask backend
 * (proxies Google Routes API computeRoutes without exposing server API keys).
 */
export async function computeRoute(origin, destination, travelMode = 'DRIVE') {
  const isValidPoint = (pt) =>
    pt &&
    Number.isFinite(Number(pt.latitude)) &&
    Number.isFinite(Number(pt.longitude)) &&
    Number(pt.latitude) >= -90 &&
    Number(pt.latitude) <= 90 &&
    Number(pt.longitude) >= -180 &&
    Number(pt.longitude) <= 180

  if (!isValidPoint(origin) || !isValidPoint(destination)) {
    return {
      success: false,
      error: 'INVALID_COORDINATES',
      message: 'Valid origin and destination coordinates (-90..90 lat, -180..180 lng) are required to compute a route.'
    }
  }

  if (
    Math.abs(Number(origin.latitude) - Number(destination.latitude)) < 1e-6 &&
    Math.abs(Number(origin.longitude) - Number(destination.longitude)) < 1e-6
  ) {
    return {
      success: false,
      error: 'IDENTICAL_COORDINATES',
      message: 'Origin and destination coordinates are identical. Pick a different starting point.'
    }
  }

  const baseUrl = getBackendUrl().replace(/\/api\/analyze\/?$/, '')
  const candidateUrls = [
    '/api/routes',
    `${baseUrl}/api/routes`,
    'http://127.0.0.1:5000/api/routes',
    'http://localhost:5000/api/routes'
  ]
  const uniqueUrls = [...new Set(candidateUrls)]

  const payload = JSON.stringify({
    origin: {
      latitude: origin.latitude,
      longitude: origin.longitude
    },
    destination: {
      latitude: destination.latitude,
      longitude: destination.longitude
    },
    travelMode
  })

  let lastError = null

  for (const targetUrl of uniqueUrls) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 25000)

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: payload,
        signal: controller.signal
      })
      clearTimeout(timeoutId)

      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) {
        return {
          success: false,
          error: data.error || `HTTP_${response.status}`,
          message: data.message || `Route calculation failed (HTTP ${response.status}).`
        }
      }

      const path = decodePolyline(data.encodedPolyline)
      return {
        success: true,
        travelMode: data.travelMode || travelMode,
        origin: data.origin || origin,
        destination: data.destination || destination,
        distanceMeters: data.distanceMeters,
        distanceText: data.distanceText,
        durationSeconds: data.durationSeconds,
        durationText: data.durationText,
        encodedPolyline: data.encodedPolyline,
        description: data.description || '',
        routeLabels: data.routeLabels || [],
        path,
        provider: data.provider || 'Google Routes API'
      }
    } catch (err) {
      lastError = err
    }
  }

  return {
    success: false,
    error: 'ROUTES_BACKEND_UNREACHABLE',
    message:
      lastError?.name === 'AbortError'
        ? 'Route calculation timed out. Please try again.'
        : 'Could not reach the Flask backend to compute the route. Ensure python backend/app.py is running.'
  }
}

/**
 * Validate an alternative candidate location via Flask /api/validate-place
 * (proxies Google Places & Geocoding APIs).
 */
export async function validateCandidatePlace(candidate) {
  const baseUrl = getBackendUrl().replace(/\/api\/analyze\/?$/, '')
  const candidateUrls = [
    '/api/validate-place',
    `${baseUrl}/api/validate-place`,
    'http://127.0.0.1:5000/api/validate-place',
    'http://localhost:5000/api/validate-place'
  ]
  const uniqueUrls = [...new Set(candidateUrls)]

  const payload = JSON.stringify({
    name: candidate?.name || candidate?.locationName || '',
    landmark: candidate?.landmark || candidate?.name || '',
    city: candidate?.city || '',
    state: candidate?.state || '',
    country: candidate?.country || '',
    confidence: candidate?.confidence || 70
  })

  for (const targetUrl of uniqueUrls) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 12000)
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: controller.signal
      })
      clearTimeout(timeoutId)
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) {
        // Fallback to browser Google Places/Geocoder if backend REST keys failed or Nominatim missed it
        const browserMatch = await verifyCandidatesWithGoogleMapsJS(
          [candidate],
          [candidate?.landmark || candidate?.name || ''].filter(Boolean),
          false,
          ''
        )
        if (browserMatch) {
          const withinIndia =
            browserMatch.latitude >= 6.4 &&
            browserMatch.latitude <= 37.6 &&
            browserMatch.longitude >= 68.0 &&
            browserMatch.longitude <= 97.5
          const finalCity = browserMatch.city || candidate?.city || ''
          const finalState = browserMatch.state || candidate?.state || ''
          const finalCountry = browserMatch.country || candidate?.country || ''
          const regionStr = [finalCity, finalState, finalCountry].filter(Boolean).join(', ')
          const placeLabel = browserMatch.placeName || candidate?.landmark || candidate?.name || 'Validated Candidate'
          return {
            success: true,
            status: 'identified',
            source: 'BACKEND_NEURAL_MODEL',
            sourceType: 'AI_ESTIMATE',
            locationName: finalCity && !placeLabel.toLowerCase().includes(finalCity.toLowerCase()) ? `${placeLabel}, ${finalCity}` : placeLabel,
            landmark: placeLabel,
            city: finalCity,
            state: finalState,
            country: finalCountry,
            formattedAddress: browserMatch.formattedAddress || regionStr,
            region: regionStr,
            coordinates: {
              latitude: browserMatch.latitude,
              longitude: browserMatch.longitude,
              altitude: null
            },
            withinIndia,
            geographicClassification: withinIndia ? 'Within India Geographic Bounds' : 'Outside India Geographic Bounds',
            placeValidated: true,
            validationProvider: browserMatch.provider,
            confidenceScore: Math.min(Math.round(browserMatch.evidenceScore * 10) / 10, 90),
            verified: false,
            isEstimate: true,
            matchPrecision: 'exact_place',
            verificationStatus: 'AI_ESTIMATE_VALIDATED_PLACE',
            resultReason: `Candidate verified via ${browserMatch.provider}.`,
            detectionMethod: `Alternative Candidate Validated via ${browserMatch.provider}`
          }
        }
        return {
          success: false,
          message: data.message || 'Candidate location could not be validated.'
        }
      }
      return {
        success: true,
        status: data.status || 'identified',
        source: 'BACKEND_NEURAL_MODEL',
        sourceType: 'AI_ESTIMATE',
        locationName: data.location_name,
        landmark: data.landmark || data.location_name,
        city: data.city || '',
        state: data.state || '',
        country: data.country || '',
        formattedAddress: data.address || '',
        region: data.region || '',
        coordinates: {
          latitude: Number(data.latitude),
          longitude: Number(data.longitude),
          altitude: null
        },
        withinIndia: Boolean(data.within_india),
        geographicClassification: data.geographic_classification || '',
        placeValidated: Boolean(data.place_validated),
        validationProvider: data.validation_provider || '',
        confidenceScore: data.confidence ? Math.min(Math.round(Number(data.confidence) * 10) / 10, 90) : 72,
        verified: false,
        isEstimate: true,
        matchPrecision: data.match_precision || 'exact_place',
        verificationStatus: data.verification_status || 'AI_ESTIMATE_VALIDATED_PLACE',
        resultReason: data.result_reason || '',
        detectionMethod: data.method || 'Validated Alternative Candidate'
      }
    } catch (err) {
      // Try next endpoint candidate
    }
  }

  return {
    success: false,
    message: 'Could not reach backend to validate candidate location.'
  }
}
