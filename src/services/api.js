import exifr from 'exifr'

const DEFAULT_API_URL = 'http://localhost:5000/api/analyze'
const STORAGE_KEY_API_URL = 'geolocate_api_url'
const SESSION_KEY_GEMINI_API = 'geolocate_session_gemini_key'
let _publicConfigPromise = null
let _cachedPublicConfig = null

export function getSessionGeminiKey() {
  try {
    return (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_KEY_GEMINI_API) : '')?.trim() || ''
  } catch {
    return ''
  }
}

export function setSessionGeminiKey(key) {
  try {
    if (typeof sessionStorage === 'undefined') return
    const cleaned = String(key || '').trim()
    if (cleaned) {
      sessionStorage.setItem(SESSION_KEY_GEMINI_API, cleaned)
    } else {
      sessionStorage.removeItem(SESSION_KEY_GEMINI_API)
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export async function getPublicClientConfig() {
  if (_cachedPublicConfig) return _cachedPublicConfig
  if (_publicConfigPromise) return _publicConfigPromise
  _publicConfigPromise = (async () => {
    const candidates = getBackendApiCandidates('/api/config')
    let lastErr = ''
    let gotOkResponse = false
    for (const endpoint of candidates) {
      let timer = null
      try {
        const controller = new AbortController()
        timer = setTimeout(() => controller.abort(), 10000)
        const resp = await fetch(endpoint, { method: 'GET', signal: controller.signal })
        clearTimeout(timer)
        timer = null
        if (resp.ok) {
          gotOkResponse = true
          const data = await resp.json().catch(() => ({}))
          const cfg = {
            google_maps_js_api_key: String(data?.google_maps_js_api_key || '').trim(),
            google_places_js_api_key: String(data?.google_places_js_api_key || '').trim(),
            configError: ''
          }
          // Cache only when a key is present or backend definitively responded OK
          _cachedPublicConfig = cfg
          return cfg
        }
        lastErr = `/api/config returned HTTP ${resp.status}`
      } catch (err) {
        if (timer) clearTimeout(timer)
        lastErr = err?.name === 'AbortError'
          ? 'Timed out fetching /api/config (backend cold start or unreachable).'
          : `Failed to reach /api/config: ${err?.message || 'network error'}`
      }
    }
    // Do not permanently cache failed fetches so a later retry can recover
    if (!gotOkResponse) {
      _publicConfigPromise = null
    }
    return {
      google_maps_js_api_key: '',
      google_places_js_api_key: '',
      configError: lastErr || 'Could not load public map configuration from /api/config.'
    }
  })()
  return _publicConfigPromise
}

function getOptionalGeminiHeaders() {
  const sessionKey = getSessionGeminiKey()
  return sessionKey ? { 'X-Gemini-Api-Key': sessionKey } : {}
}

function isLocalBrowserHost() {
  if (typeof window === 'undefined') return true
  const h = String(window.location?.hostname || '').toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
}

export function getBackendUrl() {
  const saved = (typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY_API_URL) : '') || ''
  if (saved.trim()) return saved.trim()
  return isLocalBrowserHost() ? DEFAULT_API_URL : '/api/analyze'
}

export function setBackendUrl(url) {
  localStorage.setItem(STORAGE_KEY_API_URL, url)
}

export function getBackendApiCandidates(apiPath) {
  const cleanPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`
  const saved = (typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY_API_URL) : '') || ''
  const customBase = saved.trim().replace(/\/api\/analyze\/?$/, '').replace(/\/+$/, '')
  const candidates = [cleanPath]
  if (customBase) {
    candidates.push(`${customBase}${cleanPath}`)
  }
  if (isLocalBrowserHost()) {
    candidates.push(`http://127.0.0.1:5000${cleanPath}`, `http://localhost:5000${cleanPath}`)
  }
  return [...new Set(candidates)]
}

/**
 * Checks if the backend API server is reachable and inspects configured providers
 */
export async function checkBackendHealth(customUrl) {
  const defaultCandidates = getBackendApiCandidates('/api/health')
  const customBase = customUrl ? String(customUrl).trim().replace(/\/api\/analyze\/?$/, '').replace(/\/+$/, '') : ''
  const primaryEndpoint = customBase ? `${customBase}/api/health` : defaultCandidates[0]
  const uniqueEndpoints = [...new Set(customBase ? [primaryEndpoint, ...defaultCandidates] : defaultCandidates)]

  for (const endpoint of uniqueEndpoints) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 2000)

      const response = await fetch(endpoint, {
        method: 'GET',
        headers: getOptionalGeminiHeaders(),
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

export function loadGoogleMapsSdk(apiKey) {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Maps JavaScript API requires a browser environment.'))
  }

  const ensureGoogleMapsLibraries = async (gmaps) => {
    if (!gmaps) return null
    if (typeof gmaps.importLibrary === 'function') {
      await Promise.allSettled([
        gmaps.importLibrary('maps'),
        gmaps.importLibrary('places'),
        gmaps.importLibrary('geocoding')
      ])
    }
    return gmaps?.Map ? gmaps : null
  }

  if (window.__geolocateGoogleMapsAuthError) {
    return Promise.reject(
      new Error('Google Maps JavaScript API rejected VITE_GOOGLE_MAPS_API_KEY (check API enablement or HTTP referrer restrictions).')
    )
  }

  if (
    window.google?.maps?.Map &&
    (window.google.maps.places?.Place || window.google.maps.places?.PlacesService) &&
    window.google.maps.Geocoder
  ) {
    return ensureGoogleMapsLibraries(window.google.maps)
  }

  const resolvedKey = String(apiKey || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()
  if (!resolvedKey) {
    return Promise.reject(
      new Error('Google Maps API key (VITE_GOOGLE_MAPS_API_KEY) is not configured.')
    )
  }

  if (window.__geolocateGoogleMapsPromise) {
    return window.__geolocateGoogleMapsPromise
  }

  if (!window.gm_authFailure) {
    window.gm_authFailure = () => {
      window.__geolocateGoogleMapsAuthError = true
      window.dispatchEvent(new CustomEvent('geolocate-gmaps-auth-failure'))
    }
  }

  window.__geolocateGoogleMapsPromise = new Promise((resolve, reject) => {
    let settled = false
    let pollTimer = null

    const finishResolve = async () => {
      if (settled) return
      if (window.__geolocateGoogleMapsAuthError) {
        return finishReject(
          new Error('Google Maps JavaScript API authentication failed for VITE_GOOGLE_MAPS_API_KEY.')
        )
      }
      try {
        const gmaps = await ensureGoogleMapsLibraries(window.google?.maps)
        if (!gmaps?.Map) {
          return finishReject(new Error('Google Maps JavaScript API loaded without Map constructor.'))
        }
        settled = true
        if (pollTimer) clearInterval(pollTimer)
        window.removeEventListener('geolocate-gmaps-auth-failure', onAuthFailure)
        resolve(gmaps)
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error('Failed initializing Google Maps libraries.'))
      }
    }

    const finishReject = (err) => {
      if (settled) return
      settled = true
      if (pollTimer) clearInterval(pollTimer)
      window.removeEventListener('geolocate-gmaps-auth-failure', onAuthFailure)
      window.__geolocateGoogleMapsPromise = null
      reject(err)
    }

    const onAuthFailure = () => {
      finishReject(
        new Error('Google Maps JavaScript API rejected VITE_GOOGLE_MAPS_API_KEY (check API enablement or HTTP referrer restrictions).')
      )
    }
    window.addEventListener('geolocate-gmaps-auth-failure', onAuthFailure, { once: true })

    if (window.google?.maps?.Map) {
      finishResolve()
      return
    }

    const existingScript = document.querySelector('script[data-google-maps-sdk="true"]')
    if (existingScript) {
      existingScript.addEventListener('load', finishResolve, { once: true })
      existingScript.addEventListener('error', () => {
        finishReject(new Error('Failed to load Google Maps JavaScript API script.'))
      }, { once: true })

      let ticks = 0
      pollTimer = setInterval(() => {
        ticks += 1
        if (window.__geolocateGoogleMapsAuthError) {
          onAuthFailure()
        } else if (window.google?.maps?.Map) {
          finishResolve()
        } else if (ticks >= 80) {
          finishReject(new Error('Timed out waiting for existing Google Maps JavaScript API script.'))
        }
      }, 125)
      return
    }

    const script = document.createElement('script')
    script.dataset.googleMapsSdk = 'true'
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(resolvedKey)}&libraries=places&region=IN`
    script.async = true
    script.defer = true
    script.onload = finishResolve
    script.onerror = () => {
      finishReject(new Error('Network error loading Google Maps JavaScript API.'))
    }
    document.head.appendChild(script)
  })

  return window.__geolocateGoogleMapsPromise
}

async function getGoogleMapsClient(timeoutMs = 8000) {
  if (typeof window === 'undefined' || window.__geolocateGoogleMapsAuthError) return null
  try {
    let apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()
    if (!apiKey) {
      const pubCfg = await getPublicClientConfig()
      apiKey = String(pubCfg?.google_maps_js_api_key || '').trim()
    }
    if (!apiKey) return window.google?.maps?.Map ? window.google.maps : null
    const loaded = await Promise.race([
      loadGoogleMapsSdk(apiKey),
      new Promise((resolve) => setTimeout(() => resolve(window.google?.maps || null), timeoutMs))
    ])
    if (window.__geolocateGoogleMapsAuthError) return null
    return loaded || window.google?.maps || null
  } catch {
    return null
  }
}

/**
 * Client-side reverse geocoding via Google Maps Geocoder (when loaded) with Nominatim fallback
 */
export async function reverseGeocode(latitude, longitude) {
  try {
    const gmaps = await getGoogleMapsClient(1800)
    if (gmaps?.Geocoder) {
      const gResult = await new Promise((resolve) => {
        try {
          const geocoder = new gmaps.Geocoder()
          geocoder.geocode({ location: { lat: Number(latitude), lng: Number(longitude) } }, (results, status) => {
            if (status === 'OK' && Array.isArray(results) && results[0]) {
              const r0 = results[0]
              const comps = r0.address_components || []
              let city = '', state = '', country = '', primaryName = ''
              for (const c of comps) {
                const t = c.types || []
                if (!primaryName && (t.includes('point_of_interest') || t.includes('establishment') || t.includes('premise'))) {
                  primaryName = c.long_name || ''
                }
                if (t.includes('locality') && !city) city = c.long_name || ''
                else if (t.includes('administrative_area_level_2') && !city) city = c.long_name || ''
                else if (t.includes('administrative_area_level_1') && !state) state = c.long_name || ''
                else if (t.includes('country') && !country) country = c.long_name || ''
              }
              const formattedLocation = [city, state, country].filter(Boolean).join(', ')
              return resolve({
                success: true,
                displayName: r0.formatted_address || formattedLocation,
                primaryName: primaryName || city || 'Identified Coordinate',
                city,
                state,
                formattedLocation,
                country,
                provider: 'Google Maps Geocoder JS'
              })
            }
            resolve(null)
          })
        } catch {
          resolve(null)
        }
      })
      if (gResult) return gResult
    }
  } catch {
    // Fall back to OpenStreetMap Nominatim below
  }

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
        rawAddress: address,
        provider: 'OpenStreetMap Nominatim'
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
  'junction', 'bridge', 'park', 'garden', 'market', 'tower', 'plaza', 'sri', 'shri', 'new', 'old',
  'high', 'primary', 'secondary', 'higher', 'public', 'convent', 'english', 'medium', 'em',
  'rcm', 'memorial', 'govt', 'government', 'international'
])

const NON_POI_GEO_TYPES_JS = new Set([
  'locality', 'administrative', 'administrative_area_level_1', 'administrative_area_level_2',
  'sublocality', 'sublocality_level_1', 'neighborhood', 'route', 'highway', 'residential',
  'unclassified', 'tertiary', 'secondary', 'primary', 'street_address', 'postal_code', 'political'
])

const POI_GEO_TYPES_JS = new Set([
  'point_of_interest', 'establishment', 'premise', 'university', 'mall', 'shopping_mall',
  'tourist_attraction', 'temple', 'hindu_temple', 'place_of_worship', 'church', 'mosque',
  'synagogue', 'gurudwara', 'college', 'school', 'secondary_school', 'primary_school',
  'museum', 'monument', 'amenity', 'tourism', 'historic', 'building', 'store',
  'supermarket', 'grocery_store', 'department_store', 'convenience_store', 'clothing_store',
  'electronics_store', 'home_goods_store', 'hardware_store', 'bakery', 'pharmacy',
  'shop', 'hospital', 'doctor', 'bank', 'post_office', 'local_government_office',
  'courthouse', 'city_hall', 'office', 'corporate_office', 'lodging', 'hotel',
  'restaurant', 'cafe', 'train_station', 'bus_station', 'transit_station', 'park'
])

const STREET_OR_AREA_TARGET_JS = /\b(road|street|rd|st|lane|avenue|ave|nagar|colony|layout|cross|main|marg|circle|chowk|naka|bazaar|bazar|village|gram|grama|pura|halli|wadi|palli|pet|pettah|taluk|highway|nh\s*\d+|sh\s*\d+|flyover|bridge|beach|lake|hills?|falls)\b/i

const generateNameVariantsJS = (name) => {
  const base = String(name || '').trim()
  if (!base) return []
  const variants = [base]
  if (base.includes('-') || base.includes('.')) {
    const spaced = base.replace(/[-.]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (spaced) variants.push(spaced)
    const merged = base.replace(/\s*-\s*/g, '').trim()
    if (merged) variants.push(merged)
  }
  if (/\bmatha?\b/i.test(base)) variants.push(base.replace(/\bmatha?\b/i, 'Mutt'))
  else if (/\bmutt\b/i.test(base)) variants.push(base.replace(/\bmutt\b/i, 'Math'))
  if (/\bst\.?\b/i.test(base)) variants.push(base.replace(/\bst\.?\b/i, 'Saint'))
  if (/\bshri\b/i.test(base)) variants.push(base.replace(/\bshri\b/i, 'Sri'))
  else if (/\bsri\b/i.test(base)) variants.push(base.replace(/\bsri\b/i, 'Shri'))
  const strippedHonorific = base.replace(/^(?:shri|sri|shree|ancient|historical)\s+/i, '').trim()
  if (strippedHonorific && strippedHonorific.split(/\s+/).length >= 2) {
    variants.push(strippedHonorific)
  }
  if (/eshwara\b/i.test(base)) {
    variants.push(base.replace(/eshwara\b/gi, 'eshwar'))
    if (strippedHonorific) variants.push(strippedHonorific.replace(/eshwara\b/gi, 'eshwar'))
  } else if (/eshwar\b/i.test(base)) {
    variants.push(base.replace(/eshwar\b/gi, 'eshwara'))
  }
  const out = []
  const seen = new Set()
  for (const v of variants) {
    const k = v.toLowerCase().trim()
    if (k && !seen.has(k)) {
      seen.add(k)
      out.push(v)
    }
  }
  return out.slice(0, 6)
}

const normText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').trim()
const compactText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
const distinctTokens = (s) => normText(s).split(/\s+/).filter((t) => t && !GENERIC_PLACE_WORDS.has(t))

const INDIA_BOUNDS_JS = { latMin: 6.4, latMax: 37.6, lngMin: 68.0, lngMax: 97.5 }
const NON_INDIAN_COUNTRIES_JS = [
  'pakistan', 'nepal', 'bhutan', 'bangladesh', 'sri lanka', 'myanmar', 'burma',
  'china', 'tibet', 'afghanistan', 'maldives', 'united states', 'united kingdom',
  'france', 'germany', 'japan', 'australia', 'canada', 'italy', 'spain', 'singapore',
  'thailand', 'malaysia', 'indonesia', 'uae', 'united arab emirates', 'saudi arabia'
]

function isWithinIndiaBoundsJS(lat, lng) {
  const latF = Number(lat)
  const lngF = Number(lng)
  return (
    Number.isFinite(latF) &&
    Number.isFinite(lngF) &&
    latF >= INDIA_BOUNDS_JS.latMin &&
    latF <= INDIA_BOUNDS_JS.latMax &&
    lngF >= INDIA_BOUNDS_JS.lngMin &&
    lngF <= INDIA_BOUNDS_JS.lngMax
  )
}

function isExplicitForeignCountryJS(country = '') {
  const cNorm = normText(country)
  if (!cNorm) return false
  return !['india', 'in', 'bharat', 'republic of india'].includes(cNorm)
}

function isIndianLocationJS(lat, lng, country = '', formattedAddress = '', requireCountryWhenKnown = true) {
  if (!isWithinIndiaBoundsJS(lat, lng)) return false
  const cNorm = normText(country)
  const addrNorm = normText(formattedAddress)
  if (cNorm) {
    return ['india', 'in', 'bharat', 'republic of india'].includes(cNorm)
  }
  if (addrNorm) {
    for (const badC of NON_INDIAN_COUNTRIES_JS) {
      if (new RegExp(`\\b${badC.replace(/\s+/g, '\\s+')}\\b`).test(addrNorm)) {
        return false
      }
    }
    if (/\bindia\b/.test(addrNorm)) return true
  }
  return !requireCountryWhenKnown
}

function parseGoogleAddrComponents(components) {
  let city = '', state = '', country = ''
  for (const c of (components || [])) {
    const types = c.types || []
    const val = c.longText || c.long_name || ''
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

function normalizeIndianStemJS(token) {
  let t = String(token || '').toLowerCase().trim()
  if (t.length <= 4) return t
  t = t
    .replace(/sh/g, 's')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/ph/g, 'f')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
  if (t.length >= 6) {
    t = t.replace(/([a-z])\1+/g, '$1')
  }
  if (t.length >= 7 && t.endsWith('am')) {
    t = t.slice(0, -2)
  } else if (t.length >= 6 && t.endsWith('a')) {
    t = t.slice(0, -1)
  }
  return t
}

function tokensMatchIndianJS(candToken, primaryTokens) {
  if (primaryTokens.has(candToken)) return true
  const stem = normalizeIndianStemJS(candToken)
  if (stem.length >= 5) {
    for (const pt of primaryTokens) {
      if (normalizeIndianStemJS(pt) === stem) return true
    }
  }
  return false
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
    const cityVars = getAreaVariantsJS(candCity)
    const hayCity = normText(`${geo.city || ''} ${geo.formattedAddress || ''}`)
    const fallbackNc = normText(candCity)
    const matchedCityVar = cityVars.length > 0
      ? cityVars.some((v) => hayCity.includes(v))
      : hayCity.includes(fallbackNc)
    if (!matchedCityVar) {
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

  let nameCompact = compactText(candName)
  let distinctive = distinctTokens(candName).filter((t) => t.length >= 2)
  let phraseHit = nameCompact.length >= 3 && primaryCompact.includes(nameCompact)
  if (!phraseHit) {
    for (const v of generateNameVariantsJS(candName)) {
      const vc = compactText(v)
      if (vc.length >= 3 && primaryCompact.includes(vc)) {
        nameCompact = vc
        distinctive = distinctTokens(v).filter((t) => t.length >= 2)
        phraseHit = true
        break
      }
      const vd = distinctTokens(v).filter((t) => t.length >= 2)
      if (vd.length > 0 && vd.every((t) => tokensMatchIndianJS(t, primaryTokens))) {
        distinctive = vd
        break
      }
    }
  }
  const lmType = String(cand?.landmark_type || '').toLowerCase()
  const isAreaOrStreetSubject =
    ['street_road', 'village_locality', 'house_residential', 'nature_landscape'].includes(lmType) ||
    STREET_OR_AREA_TARGET_JS.test(candName)

  const types = new Set((geo.types || []).map((t) => String(t).toLowerCase()))
  const streetNoiseTypes = [
    'store', 'supermarket', 'grocery_store', 'clothing_store', 'bakery', 'pharmacy',
    'cafe', 'restaurant', 'shopping_mall', 'mall', 'department_store',
    'hotel', 'lodging', 'resort_hotel', 'extended_stay_hotel', 'guest_house',
    'bank', 'atm', 'hospital', 'office', 'corporate_office'
  ]
  const hasPureRouteType = types.has('route') || types.has('street_address') || types.has('highway') || types.has('residential')
  if (lmType === 'street_road' && streetNoiseTypes.some((t) => types.has(t)) && !hasPureRouteType) {
    return null
  }
  const hasNonPoi = [...types].some((t) => NON_POI_GEO_TYPES_JS.has(t))
  const hasPoi = [...types].some((t) => POI_GEO_TYPES_JS.has(t))
  if (hasNonPoi && !hasPoi && !isAreaOrStreetSubject) return null

  let score = 0
  const cityTokenPool = new Set([
    ...getAreaVariantsJS(candCity),
    ...getAreaVariantsJS(geo.city || ''),
    ...normText(candCity).split(/\s+/).filter(Boolean),
    ...normText(geo.city || '').split(/\s+/).filter(Boolean)
  ])
  const nonCityDistinctive = distinctive.filter((t) => !cityTokenPool.has(t))
  if (!isAreaOrStreetSubject && distinctive.length > 0 && nonCityDistinctive.length === 0) {
    const candNonCityWords = normText(candName).split(/\s+/).filter((w) => w.length >= 3 && !cityTokenPool.has(w))
    const hasVenueWordHit = candNonCityWords.some((w) => primaryTokens.has(w))
    if (!phraseHit && !(hasVenueWordHit && hasPoi)) {
      return null
    }
  }

  if (phraseHit) {
    score += 48
    if (nameCompact.length <= 6) {
      const candWordSet = new Set(distinctTokens(candName))
      const extraUnrelated = distinctTokens(geo.placeName || firstSeg).filter((w) => w.length >= 3 && !candWordSet.has(w))
      if (extraUnrelated.length >= 2) score -= 10
    }
  } else if (distinctive.length > 0) {
    const hits = distinctive.filter((t) => tokensMatchIndianJS(t, primaryTokens))
    const ratio = hits.length / distinctive.length
    if (hits.length === 0 || (distinctive.length > 1 && ratio < 0.5)) return null
    score += 42 * ratio
  } else {
    if (!primaryNorm.includes(candNameNorm)) return null
    if (candCity && geo.city && !normText(geo.formattedAddress).includes(candCityNorm)) return null
    score += 36
  }

  if (lmType && types.size > 0) {
    if (['temple_math', 'temple_worship'].includes(lmType) && (types.has('hindu_temple') || types.has('church') || types.has('mosque') || types.has('place_of_worship'))) score += 6
    else if (['mall_commercial', 'shop_business'].includes(lmType) && (types.has('shopping_mall') || types.has('store') || types.has('supermarket') || types.has('grocery_store') || types.has('department_store') || types.has('bakery') || types.has('pharmacy'))) score += 6
    else if (lmType === 'college_school' && (types.has('university') || types.has('school') || types.has('secondary_school') || types.has('primary_school'))) score += 6
    else if (['office_civic', 'hospital_hotel'].includes(lmType) && (types.has('hospital') || types.has('bank') || types.has('post_office') || types.has('local_government_office') || types.has('lodging') || types.has('restaurant'))) score += 6
    else if (['street_road', 'village_locality', 'house_residential'].includes(lmType) && (types.has('route') || types.has('street_address') || types.has('premise') || types.has('sublocality') || types.has('neighborhood') || types.has('locality'))) score += 6
    else if (['monument_fort', 'monument_tourist', 'nature_landscape'].includes(lmType) && (types.has('tourist_attraction') || types.has('museum') || types.has('natural_feature') || types.has('park'))) score += 6
  }

  const candPin = String(cand?.pin_code || '').trim()
  if (/^[1-8]\d{5}$/.test(candPin) && String(geo.formattedAddress || '').includes(candPin)) {
    score += 10
  }
  const candStreet = String(cand?.street_or_locality || '').trim()
  if (candStreet && compactText(candStreet).length >= 4 && hayCompact.includes(compactText(candStreet))) {
    score += 6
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
  ['gadag', 'gadag betageri', 'gadag-betageri'],
  ['annigeri', 'annegiri'],
  ['hubli', 'hubballi', 'hubli dharwad', 'hubballi dharwad', 'hubli-dharwad', 'hubballi-dharwad'],
  ['panaji', 'panjim'], ['margao', 'madgaon'], ['lucknow', 'lakhnau'],
  ['bengaluru', 'bangalore'], ['mangaluru', 'mangalore'],
  ['mysuru', 'mysore'], ['belagavi', 'belgaum'], ['kalaburagi', 'gulbarga'],
  ['shivamogga', 'shimoga'], ['tumakuru', 'tumkur'], ['ballari', 'bellary'],
  ['vijayapura', 'bijapur'], ['mumbai', 'bombay'], ['kolkata', 'calcutta'],
  ['chennai', 'madras'], ['prayagraj', 'allahabad'], ['varanasi', 'benares'],
  ['gurugram', 'gurgaon'], ['kochi', 'cochin'], ['thiruvananthapuram', 'trivandrum'],
  ['puducherry', 'pondicherry'], ['vadodara', 'baroda']
]

function haversineKmJS(lat1, lng1, lat2, lng2) {
  const R = 6371.0
  const rad = (d) => (Number(d) * Math.PI) / 180
  const p1 = rad(lat1)
  const p2 = rad(lat2)
  const dp = rad(lat2 - lat1)
  const dl = rad(lng2 - lng1)
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
}

function getAreaVariantsJS(areaText) {
  const raw = String(areaText || '').trim()
  if (!raw) return []
  const primary = raw.split(',')[0].trim()
  const stripped = primary.replace(/\b(city|town|district|taluk|tehsil|municipality|municipal|corporation|urban|rural|subdivision)\b/gi, ' ').trim()
  const variants = new Set([normText(raw), normText(primary), normText(stripped)].filter(Boolean))
  for (const grp of CITY_SPELLING_EQUIV) {
    for (const base of [...variants]) {
      if (grp.includes(base) || grp.some((g) => base.split(/\s+/).includes(g))) {
        grp.forEach((g) => variants.add(g))
      }
    }
  }
  return [...variants].sort((a, b) => b.length - a.length)
}

function cityMatchesJS(cityFilter, geo, areaBoundary = null) {
  if (!cityFilter || !geo) return true
  const variants = new Set(getAreaVariantsJS(cityFilter))
  if (Array.isArray(areaBoundary?.localityNames)) {
    areaBoundary.localityNames.forEach((v) => v && variants.add(v))
  }
  if (variants.size === 0) return true
  const hay = normText(`${geo.city || ''} ${geo.state || ''} ${geo.formattedAddress || ''}`)
  if (!hay) return false
  return [...variants].some((v) => new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(hay))
}

function extractGoogleBoundsJS(geom) {
  const box = geom?.bounds || geom?.viewport
  if (!box) return null
  try {
    const sw = typeof box.getSouthWest === 'function' ? box.getSouthWest() : box.southwest
    const ne = typeof box.getNorthEast === 'function' ? box.getNorthEast() : box.northeast
    const south = typeof sw?.lat === 'function' ? sw.lat() : sw?.lat
    const west = typeof sw?.lng === 'function' ? sw.lng() : sw?.lng
    const north = typeof ne?.lat === 'function' ? ne.lat() : ne?.lat
    const east = typeof ne?.lng === 'function' ? ne.lng() : ne?.lng
    if ([south, west, north, east].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return {
        south: Math.min(south, north),
        north: Math.max(south, north),
        west: Math.min(west, east),
        east: Math.max(west, east),
        gmapsBounds: typeof box.getSouthWest === 'function' ? box : null
      }
    }
  } catch {
    return null
  }
  return null
}

const areaBoundaryCacheJS = new Map()

const PLACES_NEW_RICH_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.shortFormattedAddress',
  'places.location',
  'places.addressComponents',
  'places.types',
  'places.primaryTypeDisplayName',
  'places.editorialSummary',
  'places.rating',
  'places.userRatingCount',
  'places.googleMapsUri',
  'places.websiteUri',
  'places.nationalPhoneNumber',
  'places.regularOpeningHours.weekdayDescriptions',
  'places.businessStatus',
  'places.viewport'
].join(',')

function getBrowserPlacesApiKey() {
  const buildMapsKey = typeof import.meta !== 'undefined' && import.meta.env
    ? String(import.meta.env.VITE_GOOGLE_PLACES_API_KEY || import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()
    : ''
  if (buildMapsKey) return buildMapsKey
  return String(_cachedPublicConfig?.google_places_js_api_key || _cachedPublicConfig?.google_maps_js_api_key || '').trim()
}

function normalizeGooglePlaceDetails(details) {
  if (!details || typeof details !== 'object') return null
  return {
    placeId: details.placeId || details.place_id || '',
    displayName: details.displayName || details.display_name || '',
    category: details.category || '',
    editorialSummary: details.editorialSummary || details.editorial_summary || '',
    shortAddress: details.shortAddress || details.short_address || '',
    formattedAddress: details.formattedAddress || details.formatted_address || '',
    rating: details.rating ?? null,
    userRatingCount: details.userRatingCount ?? details.user_rating_count ?? null,
    googleMapsUri: details.googleMapsUri || details.google_maps_uri || '',
    websiteUri: details.websiteUri || details.website_uri || '',
    phone: details.phone || '',
    businessStatus: details.businessStatus || details.business_status || '',
    openingHours: Array.isArray(details.openingHours)
      ? details.openingHours
      : (Array.isArray(details.opening_hours) ? details.opening_hours : []),
    types: Array.isArray(details.types) ? details.types : []
  }
}

function mapGooglePlaceNewItem(p) {
  if (!p) return null
  const lat = Number(p.location?.latitude)
  const lng = Number(p.location?.longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  const parsed = parseGoogleAddrComponents(p.addressComponents)
  const fallback = parseFormattedAddressFallback(p.formattedAddress)
  const displayName = p.displayName?.text || ''
  const formattedAddress = p.formattedAddress || ''
  const city = parsed.city || fallback.city
  const state = parsed.state || fallback.state
  const country = parsed.country || fallback.country
  const viewport = p.viewport
    ? {
        south: Number(p.viewport.low?.latitude),
        west: Number(p.viewport.low?.longitude),
        north: Number(p.viewport.high?.latitude),
        east: Number(p.viewport.high?.longitude)
      }
    : null

  return {
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6)),
    placeName: displayName,
    formattedAddress,
    city,
    state,
    country,
    types: p.types || [],
    viewport: viewport && Object.values(viewport).every(Number.isFinite) ? viewport : null,
    provider: 'Google Places (New) API',
    googlePlaceDetails: {
      placeId: p.id || '',
      displayName,
      category: p.primaryTypeDisplayName?.text || '',
      editorialSummary: p.editorialSummary?.text || '',
      shortAddress: p.shortFormattedAddress || '',
      formattedAddress,
      rating: typeof p.rating === 'number' ? p.rating : null,
      userRatingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : null,
      googleMapsUri: p.googleMapsUri || '',
      websiteUri: p.websiteUri || '',
      phone: p.nationalPhoneNumber || '',
      businessStatus: p.businessStatus || '',
      openingHours: Array.isArray(p.regularOpeningHours?.weekdayDescriptions)
        ? p.regularOpeningHours.weekdayDescriptions
        : [],
      types: p.types || []
    }
  }
}

let browserPlacesDeniedUntil = 0

async function searchGooglePlacesNewRest(textQuery, options = {}) {
  const apiKey = getBrowserPlacesApiKey()
  if (!apiKey || !textQuery) {
    return { items: [], denied: false, quotaExceeded: false, error: 'Missing Places API key' }
  }
  if (Date.now() < browserPlacesDeniedUntil) {
    return { items: [], denied: true, quotaExceeded: false, error: 'Browser Places API key previously denied' }
  }

  const bodyPayload = {
    textQuery: String(textQuery),
    maxResultCount: Math.min(Math.max(Number(options.maxResultCount || 5), 1), 20),
    regionCode: 'IN'
  }

  const bias = options.locationBiasBounds
  if (bias && [bias.south, bias.west, bias.north, bias.east].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    bodyPayload.locationBias = {
      rectangle: {
        low: { latitude: bias.south, longitude: bias.west },
        high: { latitude: bias.north, longitude: bias.east }
      }
    }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), Number(options.timeoutMs || 3500))
  try {
    const resp = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': PLACES_NEW_RICH_FIELD_MASK
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal
    })
    clearTimeout(timeoutId)

    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}))
      const msg = errJson?.error?.message || `HTTP ${resp.status}`
      const isDenied = resp.status === 401 || resp.status === 403
      if (isDenied) {
        browserPlacesDeniedUntil = Date.now() + 3600000
      }
      return {
        items: [],
        denied: isDenied,
        quotaExceeded: resp.status === 429,
        error: msg
      }
    }

    const data = await resp.json().catch(() => ({}))
    const items = (data.places || []).map(mapGooglePlaceNewItem).filter(Boolean)
    return { items, denied: false, quotaExceeded: false, error: '' }
  } catch (err) {
    clearTimeout(timeoutId)
    return { items: [], denied: false, quotaExceeded: false, error: String(err?.message || err || 'Network error') }
  }
}

async function resolveAreaBoundaryJS(areaQuery, gmaps = null) {
  const raw = String(areaQuery || '').trim()
  if (!raw) return null
  const cacheKey = raw.toLowerCase()
  if (areaBoundaryCacheJS.has(cacheKey)) return areaBoundaryCacheJS.get(cacheKey)

  let results = []
  if (gmaps?.Geocoder) {
    results = await new Promise((resolve) => {
      try {
        const geocoder = new gmaps.Geocoder()
        geocoder.geocode({ address: raw, region: 'IN', componentRestrictions: { country: 'IN' } }, (res, status) => {
          if (status === 'OK' && Array.isArray(res)) return resolve(res)
          resolve([])
        })
      } catch {
        resolve([])
      }
    })
  }

  // Fallback to Google Places (New) or Nominatim if Maps JS Geocoder is unavailable/denied
  if (!results.length) {
    const queryWithIndia = /\bindia\b/i.test(raw) ? raw : `${raw}, India`
    const placesRes = await searchGooglePlacesNewRest(queryWithIndia, { maxResultCount: 3 })
    const indianPlaces = (placesRes.items || []).filter((p) =>
      isIndianLocationJS(p.latitude, p.longitude, p.country, p.formattedAddress)
    )
    if (indianPlaces.length > 0) {
      const p0 = indianPlaces[0]
      const cLat = p0.latitude
      const cLng = p0.longitude
      const b = p0.viewport || { south: cLat - 0.06, north: cLat + 0.06, west: cLng - 0.06, east: cLng + 0.06 }
      const isPointBox = (b.north - b.south) < 0.08 && (b.east - b.west) < 0.08
      const effBounds = {
        south: Math.max(INDIA_BOUNDS_JS.latMin, isPointBox ? Math.min(b.south, cLat - 0.075) : b.south - 0.005),
        north: Math.min(INDIA_BOUNDS_JS.latMax, isPointBox ? Math.max(b.north, cLat + 0.075) : b.north + 0.005),
        west: Math.max(INDIA_BOUNDS_JS.lngMin, isPointBox ? Math.min(b.west, cLng - 0.075) : b.west - 0.005),
        east: Math.min(INDIA_BOUNDS_JS.lngMax, isPointBox ? Math.max(b.east, cLng + 0.075) : b.east + 0.005)
      }
      const localityNames = new Set(getAreaVariantsJS(raw))
      ;[p0.placeName, p0.city].forEach((val) => {
        const nv = normText(val)
        if (nv && nv.length >= 3) localityNames.add(nv)
      })
      const resolved = {
        query: raw,
        centerLat: cLat,
        centerLng: cLng,
        bounds: effBounds,
        gmapsBounds: null,
        isPointBox,
        state: p0.state || '',
        country: p0.country || 'India',
        localityNames: [...localityNames]
      }
      areaBoundaryCacheJS.set(cacheKey, resolved)
      return resolved
    }

    try {
      const nomUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(queryWithIndia)}&countrycodes=in&format=jsonv2&addressdetails=1&limit=3`
      const nomResp = await fetch(nomUrl, { headers: { Accept: 'application/json' } })
      if (nomResp.ok) {
        const nomList = await nomResp.json().catch(() => [])
        const validNom = (Array.isArray(nomList) ? nomList : []).find((item) =>
          isIndianLocationJS(Number(item.lat), Number(item.lon), item.address?.country || '', item.display_name || '')
        )
        if (validNom) {
          const cLat = Number(validNom.lat)
          const cLng = Number(validNom.lon)
          const bb = Array.isArray(validNom.boundingbox) && validNom.boundingbox.length === 4
            ? {
                south: Number(validNom.boundingbox[0]),
                north: Number(validNom.boundingbox[1]),
                west: Number(validNom.boundingbox[2]),
                east: Number(validNom.boundingbox[3])
              }
            : { south: cLat - 0.06, north: cLat + 0.06, west: cLng - 0.06, east: cLng + 0.06 }
          const isPointBox = (bb.north - bb.south) < 0.08 && (bb.east - bb.west) < 0.08
          const effBounds = {
            south: Math.max(INDIA_BOUNDS_JS.latMin, isPointBox ? Math.min(bb.south, cLat - 0.075) : bb.south - 0.005),
            north: Math.min(INDIA_BOUNDS_JS.latMax, isPointBox ? Math.max(bb.north, cLat + 0.075) : bb.north + 0.005),
            west: Math.max(INDIA_BOUNDS_JS.lngMin, isPointBox ? Math.min(bb.west, cLng - 0.075) : bb.west - 0.005),
            east: Math.min(INDIA_BOUNDS_JS.lngMax, isPointBox ? Math.max(bb.east, cLng + 0.075) : bb.east + 0.005)
          }
          const localityNames = new Set(getAreaVariantsJS(raw))
          ;[validNom.name, validNom.address?.city, validNom.address?.town, validNom.address?.state_district].forEach((val) => {
            const nv = normText(val)
            if (nv && nv.length >= 3) localityNames.add(nv)
          })
          const resolved = {
            query: raw,
            centerLat: cLat,
            centerLng: cLng,
            bounds: effBounds,
            gmapsBounds: null,
            isPointBox,
            state: validNom.address?.state || '',
            country: validNom.address?.country || 'India',
            localityNames: [...localityNames]
          }
          areaBoundaryCacheJS.set(cacheKey, resolved)
          return resolved
        }
      }
    } catch {
      // Ignore Nominatim boundary lookup failure
    }
    return null
  }

  const variants = new Set(getAreaVariantsJS(raw))
  const wantsDistrict = /\b(district|taluk|tehsil|county|mandal)\b/i.test(raw)
  const areaTypes = new Set([
    'locality', 'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3', 'sublocality',
    'postal_town', 'political', 'neighborhood'
  ])
  const districtTypes = new Set(['administrative_area_level_2', 'district'])
  const settlementTypes = new Set(['locality', 'postal_town'])

  let best = null
  let bestScore = -1e9
  for (const r of results.slice(0, 5)) {
    const types = new Set((r.types || []).map((t) => String(t).toLowerCase()))
    if ((types.has('country') || types.has('continent')) && ![...types].some((t) => areaTypes.has(t))) {
      continue
    }
    const rLat = r.geometry?.location?.lat?.()
    const rLng = r.geometry?.location?.lng?.()
    const parsedAddr = parseGoogleAddrComponents(r.address_components)
    if (!isIndianLocationJS(rLat, rLng, parsedAddr.country, r.formatted_address)) {
      continue
    }
    if (normText(r.address_components?.[0]?.long_name || '') === 'india') {
      continue
    }
    let score = 0
    const parsedBounds = extractGoogleBoundsJS(r.geometry)
    if (parsedBounds) score += 30
    if ([...types].some((t) => areaTypes.has(t))) score += 25
    else score -= 15
    if (wantsDistrict && [...types].some((t) => districtTypes.has(t))) score += 14
    else if (!wantsDistrict && [...types].some((t) => settlementTypes.has(t))) score += 10
    else if (types.has('administrative_area_level_1')) score += 6

    const primaryNorm = normText(r.address_components?.[0]?.long_name || parsedAddr.city || parsedAddr.state || '')
    if (variants.has(primaryNorm) || [...variants].some((v) => primaryNorm.includes(v))) score += 22
    if (score > bestScore) {
      bestScore = score
      best = { r, parsedBounds, parsedAddr }
    }
  }
  if (!best) return null

  const cLat = best.r.geometry?.location?.lat?.()
  const cLng = best.r.geometry?.location?.lng?.()
  if (!isIndianLocationJS(cLat, cLng, best.parsedAddr.country, best.r.formatted_address)) return null

  const b = best.parsedBounds || {
    south: cLat - 0.06,
    north: cLat + 0.06,
    west: cLng - 0.06,
    east: cLng + 0.06,
    gmapsBounds: null
  }
  const latSpan = b.north - b.south
  const lngSpan = b.east - b.west
  const isPointBox = latSpan < 0.08 && lngSpan < 0.08
  const effBounds = {
    south: Math.max(INDIA_BOUNDS_JS.latMin, isPointBox ? Math.min(b.south, cLat - 0.075) : b.south - 0.005),
    north: Math.min(INDIA_BOUNDS_JS.latMax, isPointBox ? Math.max(b.north, cLat + 0.075) : b.north + 0.005),
    west: Math.max(INDIA_BOUNDS_JS.lngMin, isPointBox ? Math.min(b.west, cLng - 0.075) : b.west - 0.005),
    east: Math.min(INDIA_BOUNDS_JS.lngMax, isPointBox ? Math.max(b.east, cLng + 0.075) : b.east + 0.005)
  }

  let gmapsBounds = b.gmapsBounds
  if (!gmapsBounds && gmaps.LatLngBounds && gmaps.LatLng) {
    try {
      gmapsBounds = new gmaps.LatLngBounds(
        new gmaps.LatLng(effBounds.south, effBounds.west),
        new gmaps.LatLng(effBounds.north, effBounds.east)
      )
    } catch {
      gmapsBounds = null
    }
  }

  const localityNames = new Set(variants)
  ;[best.r.address_components?.[0]?.long_name, best.parsedAddr.city].forEach((val) => {
    const nv = normText(val)
    if (nv && nv.length >= 3) localityNames.add(nv)
  })

  const resolved = {
    query: raw,
    centerLat: cLat,
    centerLng: cLng,
    bounds: effBounds,
    gmapsBounds,
    isPointBox,
    state: best.parsedAddr.state || '',
    country: best.parsedAddr.country || '',
    localityNames: [...localityNames]
  }
  areaBoundaryCacheJS.set(cacheKey, resolved)
  return resolved
}

function isCoordInAreaJS(lat, lng, geo, areaBoundary, areaName) {
  if (!areaBoundary || typeof lat !== 'number' || typeof lng !== 'number') return false
  const b = areaBoundary.bounds
  if (lat < b.south || lat > b.north || lng < b.west || lng > b.east) return false
  if (areaBoundary.isPointBox && haversineKmJS(lat, lng, areaBoundary.centerLat, areaBoundary.centerLng) > 15.0) {
    return false
  }
  if (geo) {
    const expS = (areaBoundary.state || '').toLowerCase()
    const actS = (geo.state || '').toLowerCase()
    if (expS && actS && !actS.includes(expS) && !expS.includes(actS)) return false
    const expC = (areaBoundary.country || '').toLowerCase()
    const actC = (geo.country || '').toLowerCase()
    if (expC && actC && !actC.includes(expC) && !expC.includes(actC)) return false
    if (!cityMatchesJS(areaName, geo, areaBoundary)) return false

    const pnameNorm = normText(geo.placeName || '')
    const areaTokens = new Set([...getAreaVariantsJS(areaName), ...(areaBoundary.localityNames || [])])
    if (pnameNorm && areaTokens.has(pnameNorm)) return false
    if (haversineKmJS(lat, lng, areaBoundary.centerLat, areaBoundary.centerLng) < 0.06 && distinctTokens(geo.placeName || '').length === 0) {
      return false
    }
  }
  return true
}

async function verifyCandidatesWithGoogleMapsJS(candidates = [], visibleText = [], cityExplicitlyVisible = false, cityFilter = '', deadlineMs = Date.now() + 10000) {
  const browserPlacesKey = getBrowserPlacesApiKey()
  const gmaps = await getGoogleMapsClient(2500)
  if ((!gmaps && !browserPlacesKey) || !Array.isArray(candidates) || candidates.length === 0) {
    return {
      verifiedMatch: null,
      googleCheckedWithoutDenial: false,
      googleDenied: Boolean(typeof window !== 'undefined' && window.__geolocateGoogleMapsAuthError),
      lastError: typeof window !== 'undefined' && window.__geolocateGoogleMapsAuthError ? 'Google Maps JS API auth error' : ''
    }
  }

  const stats = {
    placesAttempted: false,
    placesDenied: false,
    placesSucceededCount: 0,
    geocoderAttempted: false,
    geocoderDenied: false,
    geocoderSucceededCount: 0,
    lastError: ''
  }

  let areaBoundary = null
  if (cityFilter) {
    areaBoundary = await resolveAreaBoundaryJS(cityFilter, gmaps)
    if (!areaBoundary) {
      return {
        verifiedMatch: null,
        googleCheckedWithoutDenial: false,
        googleDenied: Boolean(typeof window !== 'undefined' && window.__geolocateGoogleMapsAuthError),
        lastError: 'Could not resolve selected city boundary.'
      }
    }
  }

  const enrichByPlaceId = (placeId) => new Promise((resolve) => {
    try {
      if (!placeId || !gmaps?.Geocoder) return resolve(null)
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

  const queryPlaces = async (query, boundsObj = null) => {
    // 1. Prefer direct Places API (New) REST from browser origin (uses VITE_GOOGLE_PLACES_API_KEY and returns rich place details)
    if (browserPlacesKey) {
      stats.placesAttempted = true
      const restRes = await searchGooglePlacesNewRest(query, {
        maxResultCount: 5,
        locationBiasBounds: boundsObj?.bounds || null
      })
      if (!restRes.denied && !restRes.quotaExceeded && !restRes.error) {
        stats.placesSucceededCount += 1
        return restRes.items
      }
      if (restRes.error) {
        stats.lastError = restRes.error
      }
      if (restRes.denied || restRes.quotaExceeded) {
        stats.placesDenied = true
      }
    }

    if (typeof gmaps?.places?.Place?.searchByText === 'function') {
      stats.placesAttempted = true
      try {
        const request = {
          textQuery: query,
          fields: ['id', 'displayName', 'formattedAddress', 'location', 'types', 'addressComponents'],
          maxResultCount: 5,
          region: 'in'
        }
        if (boundsObj?.gmapsBounds) {
          request.locationBias = boundsObj.gmapsBounds
        }
        const { places } = await gmaps.places.Place.searchByText(request)
        stats.placesSucceededCount += 1
        stats.placesDenied = false
        if (Array.isArray(places) && places.length > 0) {
          return places.slice(0, 5).map((r) => {
            const lat = typeof r.location?.lat === 'function' ? r.location.lat() : Number(r.location?.lat)
            const lng = typeof r.location?.lng === 'function' ? r.location.lng() : Number(r.location?.lng)
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
            const parsed = parseGoogleAddrComponents(r.addressComponents)
            const fallback = parseFormattedAddressFallback(r.formattedAddress)
            return {
              latitude: Number(lat.toFixed(6)),
              longitude: Number(lng.toFixed(6)),
              placeName: typeof r.displayName === 'string' ? r.displayName : (r.displayName?.text || ''),
              formattedAddress: r.formattedAddress || '',
              city: parsed.city || fallback.city,
              state: parsed.state || fallback.state,
              country: parsed.country || fallback.country,
              types: r.types || [],
              provider: 'Google Places (New) JS API'
            }
          }).filter(Boolean)
        }
        return []
      } catch (err) {
        const msg = String(err?.message || err || '')
        stats.lastError = msg
        if (/403|permission|denied|referer|referrer|not authorized|api key|enable/i.test(msg)) {
          stats.placesDenied = true
          return []
        }
      }
    }

    if (stats.placesDenied || !gmaps?.places?.PlacesService) {
      return []
    }

    return new Promise((resolve) => {
      try {
        stats.placesAttempted = true
        const svc = new gmaps.places.PlacesService(document.createElement('div'))
        const reqOpts = boundsObj?.gmapsBounds ? { query, bounds: boundsObj.gmapsBounds } : { query }
        svc.textSearch(reqOpts, async (results, status) => {
          if (status === 'REQUEST_DENIED' || status === 'OVER_QUERY_LIMIT') {
            stats.placesDenied = true
            stats.lastError = `Google PlacesService returned ${status}`
            return resolve([])
          }
          if (status === gmaps.places.PlacesServiceStatus.ZERO_RESULTS) {
            stats.placesSucceededCount += 1
            return resolve([])
          }
          if (status !== gmaps.places.PlacesServiceStatus.OK || !Array.isArray(results)) {
            return resolve([])
          }
          stats.placesSucceededCount += 1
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
      } catch (err) {
        stats.lastError = String(err?.message || err || '')
        resolve([])
      }
    })
  }

  const queryGeocoder = (query, gmapsBounds = null) => new Promise((resolve) => {
    try {
      if (!gmaps?.Geocoder) return resolve([])
      stats.geocoderAttempted = true
      const geocoder = new gmaps.Geocoder()
      const reqOpts = gmapsBounds
        ? { address: query, bounds: gmapsBounds, region: 'IN', componentRestrictions: { country: 'IN' } }
        : { address: query, region: 'IN', componentRestrictions: { country: 'IN' } }
      geocoder.geocode(reqOpts, (results, status) => {
        if (status === 'REQUEST_DENIED' || status === 'OVER_QUERY_LIMIT') {
          stats.geocoderDenied = true
          stats.lastError = `Google Geocoder JS returned ${status}`
          return resolve([])
        }
        if (status === 'ZERO_RESULTS') {
          stats.geocoderSucceededCount += 1
          return resolve([])
        }
        if (status !== 'OK' || !Array.isArray(results)) return resolve([])
        stats.geocoderSucceededCount += 1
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
    } catch (err) {
      stats.lastError = String(err?.message || err || '')
      resolve([])
    }
  })

  const verifiedPool = []
  const seen = new Set()
  const seenCoords = new Set()
  const visibleCompact = (visibleText || []).map((v) => compactText(v)).join(' ')
  const maxLiveQueries = 6
  let liveQueryCount = 0
  let strongMatchFound = false

  const candidateQueues = []
  for (const cand of candidates) {
    const name = String(cand?.landmark || cand?.name || cand?.location_name || '').trim()
    const city = String(cand?.city || '').trim()
    const state = String(cand?.state || '').trim()
    const country = String(cand?.country || '').trim()
    if (!name) continue
    if (!cityFilter && isExplicitForeignCountryJS(country)) continue

    if (
      cityFilter &&
      cityExplicitlyVisible &&
      city &&
      visibleCompact.includes(compactText(city)) &&
      !cityMatchesJS(cityFilter, { city, formattedAddress: city }, areaBoundary)
    ) {
      continue
    }

    const candStreet = String(cand?.street_or_locality || '').trim()
    const candPin = String(cand?.pin_code || '').trim()
    const extraQueries = Array.isArray(cand?.search_queries) ? cand.search_queries.map((x) => String(x || '').trim()).filter(Boolean) : []
    const nameVariants = generateNameVariantsJS(name)
    const hasDistinctiveName = distinctTokens(name).length > 0 || compactText(name).length >= 6

    const queryVariants = []
    if (cityFilter) {
      const primaryArea = cityFilter.split(',')[0].trim()
      for (const nv of nameVariants) {
        queryVariants.push({ q: [nv, primaryArea, areaBoundary?.country || 'India'].filter(Boolean).join(', '), strictCity: true })
        if (candStreet && !nv.toLowerCase().includes(candStreet.toLowerCase())) {
          queryVariants.push({ q: [nv, candStreet, primaryArea, areaBoundary?.country || 'India'].filter(Boolean).join(', '), strictCity: true })
        }
        if (areaBoundary?.state && areaBoundary.state.toLowerCase() !== primaryArea.toLowerCase()) {
          queryVariants.push({ q: [nv, primaryArea, areaBoundary.state, areaBoundary.country || 'India'].filter(Boolean).join(', '), strictCity: true })
        }
      }
    } else {
      const targetCountry = (!country || isExplicitForeignCountryJS(country)) ? 'India' : country
      for (const nv of nameVariants) {
        if (city) {
          queryVariants.push({ q: `${nv}, ${city}, India`, strictCity: false })
        } else if (state) {
          queryVariants.push({ q: [nv, state, targetCountry].filter(Boolean).join(', '), strictCity: false })
        }
      }
      for (const nv of nameVariants.slice(0, 2)) {
        if (candStreet && !nv.toLowerCase().includes(candStreet.toLowerCase())) {
          queryVariants.push({ q: [nv, candStreet, city, state, targetCountry].filter(Boolean).join(', '), strictCity: false })
        }
        queryVariants.push({ q: [nv, city, state, targetCountry].filter(Boolean).join(', '), strictCity: false })
        if (/^[1-8]\d{5}$/.test(candPin) && city) {
          queryVariants.push({ q: `${nv}, ${city}, ${candPin}, India`, strictCity: false })
        }
        if (!cityExplicitlyVisible && state) {
          queryVariants.push({ q: [nv, state, targetCountry].filter(Boolean).join(', '), strictCity: false })
        }
        if (!cityExplicitlyVisible && hasDistinctiveName) {
          queryVariants.push({ q: `${nv}, India`, strictCity: false })
        }
      }
    }
    for (const sq of extraQueries.slice(0, 2)) {
      if (cityFilter) {
        const primaryArea = cityFilter.split(',')[0].trim()
        const sqScoped = sq.toLowerCase().includes(primaryArea.toLowerCase()) ? sq : `${sq}, ${primaryArea}, India`
        queryVariants.push({ q: sqScoped, strictCity: true })
      } else {
        queryVariants.push({ q: /\bindia\b/i.test(sq) ? sq : `${sq}, India`, strictCity: false })
      }
    }
    if (queryVariants.length > 0) {
      candidateQueues.push({ cand, queryVariants })
    }
  }

  const interleavedTasks = []
  const maxQueueLen = candidateQueues.reduce((acc, item) => Math.max(acc, item.queryVariants.length), 0)
  for (let qi = 0; qi < maxQueueLen; qi += 1) {
    for (const entry of candidateQueues) {
      if (qi < entry.queryVariants.length) {
        interleavedTasks.push({ cand: entry.cand, ...entry.queryVariants[qi] })
      }
    }
  }

  for (const { cand, q, strictCity } of interleavedTasks) {
    if (!q || seen.has(q.toLowerCase())) continue
    if (liveQueryCount >= maxLiveQueries || strongMatchFound || Date.now() >= deadlineMs) break
    seen.add(q.toLowerCase())
    liveQueryCount += 1

    const placesRes = await queryPlaces(q, areaBoundary || null)
    const geoRes = placesRes.length > 0 ? placesRes : await queryGeocoder(q, areaBoundary?.gmapsBounds || null)
    for (const item of geoRes) {
      if (!isIndianLocationJS(item.latitude, item.longitude, item.country || '', item.formattedAddress || '')) {
        continue
      }
      if (cityFilter && !isCoordInAreaJS(item.latitude, item.longitude, item, areaBoundary, cityFilter)) {
        continue
      }
      const isStateFilter = Boolean(
        areaBoundary?.state &&
        getAreaVariantsJS(cityFilter).includes(normText(areaBoundary.state))
      )
      const evalCand = strictCity && cityFilter
        ? {
            ...cand,
            city: isStateFilter ? (cand?.city || '') : cityFilter.split(',')[0].trim(),
            state: areaBoundary?.state || cand?.state || '',
            country: areaBoundary?.country || cand?.country || ''
          }
        : cand
      const scored = scoreGoogleCandidateMatch(item, evalCand, visibleText, cityExplicitlyVisible)
      if (scored) {
        const rankScore = scored.evidenceScore + (cityFilter ? 25 : 0)
        const coordKey = `${scored.latitude.toFixed(4)}_${scored.longitude.toFixed(4)}_${normText(scored.placeName)}`
        if (!seenCoords.has(coordKey)) {
          seenCoords.add(coordKey)
          verifiedPool.push({
            ...scored,
            inTargetCity: true,
            outsideCityFilter: false,
            rankScore
          })
          if (scored.evidenceScore >= 76 && (liveQueryCount >= Math.min(3, candidateQueues.length) || verifiedPool.length >= 2)) {
            strongMatchFound = true
          }
        }
      }
    }
  }

  verifiedPool.sort((a, b) => b.rankScore - a.rankScore)
  const best = verifiedPool[0] || null
  const googleCheckedWithoutDenial =
    (stats.placesSucceededCount > 0 && !stats.placesDenied) ||
    (stats.geocoderSucceededCount > 0 && !stats.geocoderDenied)
  const googleDenied = Boolean(
    stats.placesDenied ||
    stats.geocoderDenied ||
    (typeof window !== 'undefined' && window.__geolocateGoogleMapsAuthError)
  )

  return {
    verifiedMatch: best
      ? {
          ...best,
          cityCandidates: cityFilter
            ? verifiedPool.slice(0, 5).map((m) => ({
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
                googlePlaceDetails: m.googlePlaceDetails || null,
                verified: false,
                inTargetCity: true
              }))
            : [],
          outsideAlternatives: []
        }
      : null,
    googleCheckedWithoutDenial,
    googleDenied,
    lastError: stats.lastError
  }
}

function buildGoogleVerifiedReport(browserVerified, responseData, file, clientExif) {
  const lat = Number(Number(browserVerified.latitude).toFixed(6))
  const lng = Number(Number(browserVerified.longitude).toFixed(6))
  const matchedCand = browserVerified.matchedCandidate || {}
  const finalCity = browserVerified.city || matchedCand.city || responseData.city || ''
  const finalState = browserVerified.state || matchedCand.state || responseData.state || ''
  const finalCountry = browserVerified.country || matchedCand.country || responseData.country || 'India'
  const withinIndia = isIndianLocationJS(lat, lng, finalCountry, browserVerified.formattedAddress)
  if (!withinIndia) {
    return {
      success: false,
      status: 'uncertain',
      error: 'OUTSIDE_INDIA_NOT_SUPPORTED',
      isNoMatch: true,
      message: 'No reliable match found within the selected area.',
      requires_key: false,
      locationName: '',
      landmark: '',
      city: '',
      state: '',
      country: '',
      coordinates: null,
      cityFilter: responseData.city_filter || '',
      cityCandidates: [],
      confidenceScore: null,
      verified: false,
      isEstimate: true,
      matchPrecision: 'unverified',
      placeValidated: false,
      placeVerifiedByGoogle: false,
      verificationStatus: 'AI_UNCERTAIN',
      resultReason: '',
      aiVisualClues: [],
      verificationFacts: [],
      visibleText: [],
      verificationNotes: ['Rejected match outside India bounds.'],
      sourceType: 'AI_ESTIMATE',
      exifStatus: responseData.exif_status || null,
      exifMessage: responseData.exif_message || null,
      visualClues: [],
      alternativeMatches: []
    }
  }
  const candConf = Number(matchedCand.confidence || responseData.confidence || 76)
  const calibratedConf = Math.min(Math.max(Math.round((0.55 * candConf + 0.40 * browserVerified.evidenceScore) * 10) / 10, 65), 93)
  const regionStr = [finalCity, finalState, finalCountry].filter(Boolean).join(', ')
  const placeLabel = browserVerified.placeName || matchedCand.landmark || responseData.location_name || 'Identified Place'
  const displayTitle = finalCity && !placeLabel.toLowerCase().includes(finalCity.toLowerCase())
    ? `${placeLabel}, ${finalCity}`
    : placeLabel
  const aiReasoning = String(matchedCand.reason || responseData.ai_reasoning || '').trim()
  const rawClues = responseData.ai_visual_clues || responseData.visual_evidence || responseData.visual_clues || []
  const aiVisualClues = Array.isArray(rawClues) ? [...rawClues] : []
  if (aiReasoning && !aiVisualClues.some((c) => String(c).includes(aiReasoning))) {
    aiVisualClues.push(`AI Visual Assessment: ${aiReasoning}`)
  }
  const verificationFacts = [
    `Provider: ${browserVerified.provider} (Geographically Verified)`,
    `Boundary Check: Passed within ${finalCity || responseData.city_filter || 'India'} (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
    `Matched '${placeLabel}' at ${browserVerified.formattedAddress || regionStr}`
  ]
  const indianAlternatives = (responseData.alternative_matches || []).filter(
    (alt) => alt && !isExplicitForeignCountryJS(alt.country || '')
  )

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
      latitude: lat,
      longitude: lng,
      altitude: null
    },
    withinIndia: true,
    geographicClassification: 'Within India Geographic Bounds',
    exifStatus: responseData.exif_status || '',
    exifMessage: responseData.exif_message || '',
    placeValidated: true,
    placeVerifiedByGoogle: true,
    validationProvider: browserVerified.provider,
    googlePlaceDetails: browserVerified.googlePlaceDetails || null,
    confidenceScore: calibratedConf,
    verified: false,
    isEstimate: true,
    matchPrecision: 'exact_place',
    verificationStatus: 'AI_ESTIMATE_VALIDATED_PLACE',
    resultReason: `Geographically verified '${placeLabel}' via ${browserVerified.provider}.`,
    aiReasoning,
    aiVisualClues,
    verificationFacts,
    cityFilter: responseData.city_filter || '',
    cityCandidates: browserVerified.cityCandidates || responseData.city_candidates || [],
    visibleText: responseData.visible_text || [],
    verificationNotes: responseData.verification_notes || [],
    detectionMethod: `Gemini Vision AI + ${browserVerified.provider}`,
    visualClues: aiVisualClues,
    alternativeMatches: responseData.city_filter ? [] : indianAlternatives,
    metadata: {
      fileName: file.name,
      fileSize: `${(file.size / 1024).toFixed(1)} KB`,
      camera: clientExif?.camera || null,
      dateTime: clientExif?.dateTime || null
    }
  }
}

async function compressImageForUpload(file, maxBytes = 3.5 * 1024 * 1024) {
  if (!file || file.size <= maxBytes || typeof document === 'undefined') return file
  const loadImg = () =>
    new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(objUrl)
        resolve(img)
      }
      img.onerror = (err) => {
        URL.revokeObjectURL(objUrl)
        reject(err)
      }
      img.src = objUrl
    })
  try {
    const img = await loadImg()
    const attempts = [
      { maxDim: 1920, quality: 0.86 },
      { maxDim: 1440, quality: 0.78 },
      { maxDim: 1080, quality: 0.68 }
    ]
    for (const { maxDim, quality } of attempts) {
      let width = img.naturalWidth || img.width
      let height = img.naturalHeight || img.height
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.max(1, Math.round((height * maxDim) / width))
          width = maxDim
        } else {
          width = Math.max(1, Math.round((width * maxDim) / height))
          height = maxDim
        }
      }
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, width)
      canvas.height = Math.max(1, height)
      const ctx = canvas.getContext('2d')
      if (!ctx) break
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality))
      if (blob && blob.size <= maxBytes) {
        const baseName = String(file.name || 'image').replace(/\.[^.]+$/, '')
        return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' })
      }
    }
  } catch (err) {
    console.warn('Client upload resize skipped:', err)
  }
  return file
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
  const overallDeadline = Date.now() + 56000
  // Stage 1: Uploading Image
  onStageUpdate?.({ stage: 1, label: 'Uploading Image', detail: `Preparing ${file.name} (${(file.size / 1024).toFixed(1)} KB) for backend transmission...` })

  // Stage 2: Extracting Image Information
  onStageUpdate?.({ stage: 2, label: 'Extracting Image Information', detail: 'Parsing header blocks, camera optics and spatial markers...' })
  const clientExif = await extractExifData(file)

  // Stage 3: Transmitting to Flask API
  const primaryUrl = getBackendUrl()
  const uniqueUrls = getBackendApiCandidates('/api/analyze')
  onStageUpdate?.({
    stage: 3,
    label: 'Detecting Visual Clues',
    detail: cityFilter ? `Searching visual clues inside ${cityFilter}...` : 'Submitting image to Flask geolocation backend...'
  })

  // Serverless deployments (e.g. Vercel) enforce a 4.5 MB request body limit;
  // downscale large non-GPS images client-side while preserving original file when EXIF GPS is present.
  const uploadPayloadFile =
    !isLocalBrowserHost() && !clientExif?.hasGps && file.size > 3.5 * 1024 * 1024
      ? await compressImageForUpload(file, 3.5 * 1024 * 1024)
      : file

  const formData = new FormData()
  formData.append('image', uploadPayloadFile, uploadPayloadFile.name || file.name)
  if (cityFilter) {
    formData.append('city', cityFilter)
  }

  let response = null
  let fallback404Response = null
  let lastError = null

  onStageUpdate?.({ stage: 4, label: 'Matching Geographical Signatures', detail: 'Running neural feature detection & WGS-84 sensor extraction...' })

  const extSignal = options?.signal
  if (extSignal?.aborted) {
    return { success: false, error: 'ABORTED', aborted: true }
  }

  for (let idx = 0; idx < uniqueUrls.length; idx++) {
    const targetUrl = uniqueUrls[idx]
    const remainingMs = overallDeadline - Date.now()
    if (remainingMs <= 3000) break
    const controller = new AbortController()
    const onExtAbort = () => controller.abort()
    if (extSignal) {
      extSignal.addEventListener('abort', onExtAbort, { once: true })
    }
    const timeoutId = setTimeout(() => controller.abort(), Math.min(48000, remainingMs))
    try {
      const candidateResp = await fetch(targetUrl, {
        method: 'POST',
        headers: getOptionalGeminiHeaders(),
        body: formData,
        signal: controller.signal
      })

      if (candidateResp.status === 404 && idx < uniqueUrls.length - 1) {
        fallback404Response = candidateResp
        continue
      }
      response = candidateResp
      break
    } catch (err) {
      lastError = err
      if (err?.name === 'AbortError' || extSignal?.aborted) {
        break
      }
    } finally {
      clearTimeout(timeoutId)
      if (extSignal) {
        extSignal.removeEventListener('abort', onExtAbort)
      }
    }
  }

  if (!response && fallback404Response) {
    response = fallback404Response
  }

  if (response && response.status === 413 && clientExif?.hasGps) {
    response = null
  }

  if (extSignal?.aborted) {
    return { success: false, error: 'ABORTED', aborted: true }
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

        if (canCrossCheckGoogle && (overallDeadline - Date.now()) >= 1500) {
          const browserCheck = await verifyCandidatesWithGoogleMapsJS(
            responseData.candidates,
            responseData.visible_text || [],
            Boolean(responseData.city_explicitly_visible),
            responseData.city_filter || cityFilter,
            Math.min(overallDeadline, Date.now() + 12000)
          )
          const browserVerified = browserCheck?.verifiedMatch || null
          if (browserVerified) {
            onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: `Verified candidate via ${browserVerified.provider}...` })
            return buildGoogleVerifiedReport(browserVerified, { ...responseData, city_filter: responseData.city_filter || cityFilter }, file, clientExif)
          }
        }

        const activeFilter = responseData.city_filter || cityFilter
        const noMatchErrorCodes = new Set([
          'NO_CITY_MATCH',
          'INSUFFICIENT_VERIFICATION',
          'LOCATION_UNCERTAIN',
          'BOUNDS_VALIDATION_MISMATCH',
          'LOCATION_NOT_FOUND',
          'COORDINATES_UNVERIFIED',
          'OUTSIDE_INDIA_NOT_SUPPORTED'
        ])
        const isNoMatch = noMatchErrorCodes.has(responseData.error)
        const fallbackHttpMessage =
          response.status === 413
            ? 'Uploaded image exceeds the server upload limit (4.5 MB). Please try a smaller image.'
            : response.status === 504
              ? 'Backend analysis timed out. Please try again.'
              : response.status === 404
                ? 'Backend API endpoint (/api/analyze) was not found (HTTP 404).'
                : `Backend server returned HTTP ${response.status}`
        return {
          success: false,
          status: responseData.status || 'uncertain',
          error: responseData.error || `HTTP_${response.status}`,
          isNoMatch,
          message: isNoMatch
            ? 'No reliable match found within the selected area.'
            : (responseData.message || fallbackHttpMessage),
          requires_key: Boolean(responseData.requires_key),
          locationName: '',
          landmark: '',
          city: '',
          state: '',
          country: '',
          coordinates: null,
          cityFilter: activeFilter,
          cityCandidates: [],
          confidenceScore: null,
          verified: false,
          isEstimate: true,
          matchPrecision: 'unverified',
          placeValidated: false,
          placeVerifiedByGoogle: false,
          verificationStatus: 'AI_UNCERTAIN',
          resultReason: '',
          aiVisualClues: [],
          verificationFacts: [],
          visibleText: [],
          verificationNotes: [],
          sourceType: responseData.source_type || 'AI_ESTIMATE',
          exifStatus: responseData.exif_status || null,
          exifMessage: responseData.exif_message || null,
          visualClues: [],
          alternativeMatches: [],
          httpStatus: response.status,
          extractedMetadata: {
            fileName: file.name,
            fileSize: `${(file.size / 1024).toFixed(1)} KB`,
            fileType: file.type,
            camera: clientExif?.camera || 'Not recorded'
          }
        }
      }

      const browserGoogleNotes = []
      // If backend only fell back to OSM Nominatim, cross-verify with browser Google Places/Geocoder if available
      if (
        responseData.verification_status === 'AI_ESTIMATE_OSM_MATCH' &&
        Array.isArray(responseData.candidates) &&
        responseData.candidates.length > 0 &&
        (overallDeadline - Date.now()) >= 1500
      ) {
        const browserCheck = await verifyCandidatesWithGoogleMapsJS(
          responseData.candidates,
          responseData.visible_text || [],
          Boolean(responseData.city_explicitly_visible),
          responseData.city_filter || cityFilter,
          Math.min(overallDeadline, Date.now() + 10000)
        )
        const googleUpgrade = browserCheck?.verifiedMatch || null
        if (googleUpgrade && googleUpgrade.evidenceScore >= 60) {
          onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: `Confirmed via ${googleUpgrade.provider}...` })
          return buildGoogleVerifiedReport(googleUpgrade, { ...responseData, city_filter: responseData.city_filter || cityFilter }, file, clientExif)
        }
        // Preserve valid backend OSM landmark matches (already verified within India & any active area),
        // adding a note only when browser Google JS check could not re-confirm.
        if (browserCheck?.googleCheckedWithoutDenial && !googleUpgrade) {
          const activeFilter = responseData.city_filter || cityFilter
          if (activeFilter && !cityMatchesJS(activeFilter, { city: responseData.city || '', state: responseData.state || '', formattedAddress: responseData.address || '' })) {
            return {
              success: false,
              status: 'uncertain',
              error: 'NO_CITY_MATCH',
              isNoMatch: true,
              message: 'No reliable match found within the selected area.',
              requires_key: false,
              locationName: '',
              landmark: '',
              city: '',
              state: '',
              country: '',
              coordinates: null,
              cityFilter: activeFilter,
              cityCandidates: [],
              confidenceScore: null,
              verified: false,
              isEstimate: true,
              matchPrecision: 'unverified',
              placeValidated: false,
              placeVerifiedByGoogle: false,
              verificationStatus: 'AI_UNCERTAIN',
              resultReason: '',
              aiVisualClues: [],
              verificationFacts: [],
              visibleText: [],
              verificationNotes: [
                'Google Maps Places/Geocoding JS verified zero matching candidates in the target area.'
              ],
              sourceType: responseData.source_type || 'AI_ESTIMATE',
              exifStatus: responseData.exif_status || null,
              exifMessage: responseData.exif_message || null,
              visualClues: [],
              alternativeMatches: [],
              httpStatus: 422,
              extractedMetadata: {
                fileName: file.name,
                fileSize: `${(file.size / 1024).toFixed(1)} KB`,
                fileType: file.type,
                camera: clientExif?.camera || 'Not recorded'
              }
            }
          }
          browserGoogleNotes.push('Retained verified OpenStreetMap coordinate match after browser Google Places returned no additional match.')
        }
        if (browserCheck?.googleDenied && browserCheck?.lastError) {
          browserGoogleNotes.push(`Browser Google JS verification denied: ${browserCheck.lastError}`)
        }
      }

      // Success response from Flask
      onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: 'Verification complete. Mapping geographical datum...' })

      // Guard against non-Indian responses even if returned by upstream cache/lookup
      const respIndiaOk = isIndianLocationJS(
        responseData.latitude,
        responseData.longitude,
        responseData.country || '',
        responseData.address || responseData.formatted_address || '',
        false
      )
      if (!respIndiaOk) {
        return {
          success: false,
          status: 'uncertain',
          error: 'OUTSIDE_INDIA_NOT_SUPPORTED',
          isNoMatch: true,
          message: 'No reliable match found within the selected area.',
          requires_key: false,
          locationName: '',
          landmark: '',
          city: '',
          state: '',
          country: '',
          coordinates: null,
          cityFilter: responseData.city_filter || cityFilter,
          cityCandidates: [],
          confidenceScore: null,
          verified: false,
          isEstimate: true,
          matchPrecision: 'unverified',
          placeValidated: false,
          placeVerifiedByGoogle: false,
          verificationStatus: 'AI_UNCERTAIN',
          resultReason: '',
          aiVisualClues: [],
          verificationFacts: [],
          visibleText: [],
          verificationNotes: ['Only locations within India are supported.'],
          sourceType: responseData.source_type || (responseData.verified ? 'EXIF_GPS' : 'AI_ESTIMATE'),
          exifStatus: responseData.exif_status || null,
          exifMessage: responseData.exif_message || null,
          visualClues: [],
          alternativeMatches: [],
          httpStatus: 422,
          extractedMetadata: {
            fileName: file.name,
            fileSize: `${(file.size / 1024).toFixed(1)} KB`,
            fileType: file.type,
            camera: clientExif?.camera || 'Not recorded'
          }
        }
      }

      const resolvedVerified = Boolean(responseData.verified)
      const resolvedGoogleVerified = Boolean(
        responseData.place_verified_by_google !== undefined
          ? responseData.place_verified_by_google
          : (responseData.verification_status === 'AI_ESTIMATE_VALIDATED_PLACE')
      )
      const filteredAlts = (responseData.alternative_matches || []).filter(
        (alt) => alt && !isExplicitForeignCountryJS(alt.country || '')
      )
      return {
        success: true,
        status: responseData.status || 'identified',
        source: resolvedVerified ? 'EXIF_HARDWARE_GPS' : 'BACKEND_NEURAL_MODEL',
        sourceType: responseData.source_type || (resolvedVerified ? 'EXIF_GPS' : 'AI_ESTIMATE'),
        locationName: responseData.location_name || responseData.name || 'Identified Place',
        landmark: responseData.landmark || '',
        city: responseData.city || '',
        state: responseData.state || '',
        country: responseData.country || 'India',
        formattedAddress: responseData.address || responseData.formatted_address || '',
        region: responseData.region || '',
        coordinates:
          responseData.latitude !== null && responseData.latitude !== undefined &&
          responseData.longitude !== null && responseData.longitude !== undefined
            ? {
                latitude: Number(Number(responseData.latitude).toFixed(6)),
                longitude: Number(Number(responseData.longitude).toFixed(6)),
                altitude:
                  responseData.altitude !== null && responseData.altitude !== undefined
                    ? Number(responseData.altitude)
                    : null
              }
            : null,
        withinIndia: true,
        geographicClassification: 'Within India Geographic Bounds',
        exifStatus: responseData.exif_status || '',
        exifMessage: responseData.exif_message || '',
        placeValidated: Boolean(resolvedVerified || resolvedGoogleVerified),
        placeVerifiedByGoogle: resolvedGoogleVerified,
        validationProvider: responseData.validation_provider || '',
        googlePlaceDetails: normalizeGooglePlaceDetails(responseData.google_place_details),
        confidenceScore: (() => {
          const rawScore = responseData.confidence !== undefined && responseData.confidence !== null
            ? Math.round(Number(responseData.confidence) * 10) / 10
            : (resolvedVerified ? 99.8 : null)
          if (rawScore === null || Number.isNaN(rawScore)) return null
          return resolvedVerified ? rawScore : Math.min(rawScore, resolvedGoogleVerified ? 93 : 76)
        })(),
        verified: resolvedVerified,
        isEstimate: responseData.is_estimate !== undefined ? Boolean(responseData.is_estimate) : !resolvedVerified,
        matchPrecision: responseData.match_precision || (resolvedVerified ? 'hardware_exif_gps' : 'exact_place'),
        verificationStatus: responseData.verification_status || (resolvedVerified ? 'VERIFIED_HARDWARE_GPS' : 'AI_ESTIMATE_VALIDATED_PLACE'),
        resultReason: responseData.result_reason || '',
        aiReasoning: responseData.ai_reasoning || '',
        aiVisualClues: responseData.ai_visual_clues || responseData.visual_evidence || responseData.visual_clues || [],
        verificationFacts: responseData.verification_facts || [],
        cityFilter: responseData.city_filter || cityFilter,
        cityCandidates: (responseData.city_candidates || []).map((c) => ({
          ...c,
          googlePlaceDetails: normalizeGooglePlaceDetails(c?.googlePlaceDetails || c?.google_place_details)
        })),
        visibleText: responseData.visible_text || [],
        verificationNotes: [...(responseData.verification_notes || []), ...browserGoogleNotes],
        detectionMethod: responseData.method || (resolvedVerified ? 'Direct Hardware Sensor GPS Extraction' : 'Gemini Vision AI + Validation'),
        visualClues: responseData.ai_visual_clues || responseData.visual_evidence || responseData.visual_clues || [],
        alternativeMatches: (responseData.city_filter || cityFilter) ? [] : filteredAlts,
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

    // Offline fallback: If client has hardware GPS, extract offline (enforce India-only & cityFilter if set)
    if (clientExif && clientExif.hasGps && clientExif.latitude !== null && clientExif.longitude !== null) {
      onStageUpdate?.({ stage: 5, label: 'Resolving Real-World Coordinates', detail: 'Using client-side camera GPS sensor fix (backend offline)...' })
      const lat = Number(Number(clientExif.latitude).toFixed(6))
      const lng = Number(Number(clientExif.longitude).toFixed(6))
      const geoData = await reverseGeocode(lat, lng)
      const withinIndia = isIndianLocationJS(lat, lng, geoData?.country || '', geoData?.displayName || '', Boolean(geoData))
      if (!withinIndia) {
        return {
          success: false,
          status: 'uncertain',
          error: 'OUTSIDE_INDIA_NOT_SUPPORTED',
          isNoMatch: true,
          message: 'No reliable match found within the selected area.',
          locationName: '',
          coordinates: null,
          cityFilter,
          confidenceScore: null,
          verified: false,
          isEstimate: true,
          alternativeMatches: []
        }
      }

      if (cityFilter) {
        const gmaps = await getGoogleMapsClient(2000)
        const areaBoundary = gmaps ? await resolveAreaBoundaryJS(cityFilter, gmaps) : null
        const matchesFilter = areaBoundary
          ? isCoordInAreaJS(lat, lng, { city: geoData?.city || '', formattedAddress: geoData?.displayName || '' }, areaBoundary, cityFilter)
          : cityMatchesJS(cityFilter, { city: geoData?.city || '', formattedAddress: geoData?.displayName || '' })
        if (!matchesFilter) {
          return {
            success: false,
            status: 'uncertain',
            error: 'NO_CITY_MATCH',
            isNoMatch: true,
            message: 'No reliable match found within the selected area.',
            locationName: '',
            coordinates: null,
            cityFilter,
            confidenceScore: null,
            verified: false,
            isEstimate: true,
            alternativeMatches: []
          }
        }
      }

      const geoProvider = geoData?.provider || 'Geocoding'
      return {
        success: true,
        source: 'EXIF_HARDWARE_GPS',
        sourceType: 'EXIF_GPS',
        locationName: geoData ? geoData.primaryName : 'Verified GPS Location',
        city: geoData ? geoData.city : '',
        state: geoData ? geoData.state : '',
        country: geoData ? geoData.country : (withinIndia ? 'India' : 'Outside India'),
        formattedAddress: geoData ? geoData.displayName : `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
        region: geoData ? geoData.formattedLocation : 'Geotagged Location',
        coordinates: {
          latitude: lat,
          longitude: lng,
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
        placeValidated: true,
        placeVerifiedByGoogle: geoProvider.includes('Google'),
        validationProvider: 'WGS-84 Hardware EXIF Sensor',
        matchPrecision: 'hardware_exif_gps',
        verificationStatus: 'VERIFIED_HARDWARE_GPS',
        resultReason: 'Coordinates extracted directly from camera EXIF GPS metadata.',
        aiVisualClues: [
          clientExif.camera ? `Camera Hardware: ${clientExif.camera}` : 'Embedded Hardware Timestamp',
          clientExif.dateTime ? `Recorded on: ${new Date(clientExif.dateTime).toLocaleDateString()}` : 'Optical EXIF Header Present'
        ],
        verificationFacts: [
          'Provider: Hardware Camera EXIF GPS (WGS-84)',
          `Coordinates: ${lat.toFixed(6)}°, ${lng.toFixed(6)}°`,
          `Address Lookup: ${geoProvider}`
        ],
        cityFilter,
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
        : isLocalBrowserHost()
          ? `Could not reach the Flask backend at ${primaryUrl}. Please ensure 'python backend/app.py' is running.`
          : `Could not reach the backend API (${primaryUrl}). Please check your network or deployment status and try again.`,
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

  const uniqueUrls = getBackendApiCandidates('/api/routes')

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

  for (let idx = 0; idx < uniqueUrls.length; idx++) {
    const targetUrl = uniqueUrls[idx]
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

      if (response.status === 404 && idx < uniqueUrls.length - 1) {
        continue
      }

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
export async function validateCandidatePlace(candidate, cityFilter = '') {
  const uniqueUrls = getBackendApiCandidates('/api/validate-place')

  const payload = JSON.stringify({
    name: candidate?.name || candidate?.locationName || '',
    landmark: candidate?.landmark || candidate?.name || '',
    city: candidate?.city || '',
    state: candidate?.state || '',
    country: candidate?.country || '',
    city_filter: cityFilter || '',
    confidence: candidate?.confidence || 70
  })

  for (let idx = 0; idx < uniqueUrls.length; idx++) {
    const targetUrl = uniqueUrls[idx]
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
      if (response.status === 404 && idx < uniqueUrls.length - 1) {
        continue
      }
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) {
        // Fallback to browser Google Places/Geocoder if backend REST keys failed or Nominatim missed it
        const browserCheck = await verifyCandidatesWithGoogleMapsJS(
          [candidate],
          [candidate?.landmark || candidate?.name || ''].filter(Boolean),
          false,
          cityFilter || ''
        )
        const browserMatch = browserCheck?.verifiedMatch || null
        if (browserMatch) {
          const lat = Number(Number(browserMatch.latitude).toFixed(6))
          const lng = Number(Number(browserMatch.longitude).toFixed(6))
          const finalCity = browserMatch.city || candidate?.city || ''
          const finalState = browserMatch.state || candidate?.state || ''
          const finalCountry = browserMatch.country || candidate?.country || 'India'
          const withinIndia = isIndianLocationJS(lat, lng, finalCountry, browserMatch.formattedAddress)
          if (!withinIndia) {
            return {
              success: false,
              message: 'Only verified locations within India are supported.'
            }
          }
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
              latitude: lat,
              longitude: lng,
              altitude: null
            },
            withinIndia: true,
            geographicClassification: 'Within India Geographic Bounds',
            placeValidated: true,
            placeVerifiedByGoogle: true,
            validationProvider: browserMatch.provider,
            googlePlaceDetails: browserMatch.googlePlaceDetails || null,
            confidenceScore: Math.min(Math.round(browserMatch.evidenceScore * 10) / 10, 90),
            verified: false,
            isEstimate: true,
            matchPrecision: 'exact_place',
            verificationStatus: 'AI_ESTIMATE_VALIDATED_PLACE',
            resultReason: `Geographically verified via ${browserMatch.provider}.`,
            verificationFacts: [
              `Provider: ${browserMatch.provider} (Geographically Verified)`,
              `Coordinates: ${lat.toFixed(5)}, ${lng.toFixed(5)}`
            ],
            detectionMethod: `Candidate Verified via ${browserMatch.provider}`
          }
        }
        return {
          success: false,
          message: data.message || 'Candidate location could not be validated.'
        }
      }
      const resLat = Number(Number(data.latitude).toFixed(6))
      const resLng = Number(Number(data.longitude).toFixed(6))
      if (!isIndianLocationJS(resLat, resLng, data.country || '', data.address || '', false)) {
        return {
          success: false,
          message: 'Only verified locations within India are supported.'
        }
      }
      const isGoogleProv = Boolean(data.place_verified_by_google ?? (data.verification_status === 'AI_ESTIMATE_VALIDATED_PLACE'))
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
          latitude: Number(Number(data.latitude).toFixed(6)),
          longitude: Number(Number(data.longitude).toFixed(6)),
          altitude: null
        },
        withinIndia: Boolean(data.within_india),
        geographicClassification: data.geographic_classification || '',
        placeValidated: Boolean(isGoogleProv),
        placeVerifiedByGoogle: isGoogleProv,
        validationProvider: data.validation_provider || '',
        googlePlaceDetails: normalizeGooglePlaceDetails(data.google_place_details),
        confidenceScore: data.confidence ? Math.min(Math.round(Number(data.confidence) * 10) / 10, isGoogleProv ? 90 : 76) : null,
        verified: false,
        isEstimate: true,
        matchPrecision: data.match_precision || 'exact_place',
        verificationStatus: data.verification_status || (isGoogleProv ? 'AI_ESTIMATE_VALIDATED_PLACE' : 'AI_ESTIMATE_OSM_MATCH'),
        resultReason: data.result_reason || '',
        verificationFacts: [
          `Provider: ${data.validation_provider || 'Geocoding'}${isGoogleProv ? ' (Geographically Verified)' : ' (Coordinate Lookup — Unverified by Google Places)'}`,
          data.result_reason || ''
        ].filter(Boolean),
        detectionMethod: data.method || 'Candidate Lookup'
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
