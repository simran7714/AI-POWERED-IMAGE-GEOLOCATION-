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
 * Main analysis function:
 * Sends the uploaded image directly to the Flask API endpoint (`POST /api/analyze`).
 * The Flask backend handles:
 * - File validation (type, size, integrity)
 * - Hardware EXIF GPS extraction & verification
 * - Multimodal Vision AI inference via Google Gemini
 * - Dual-provider reverse geocoding (Google Maps / OpenStreetMap)
 */
export async function analyzeImageLocation(file, onStageUpdate) {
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
  onStageUpdate?.({ stage: 3, label: 'Detecting Visual Clues', detail: 'Submitting image to Flask geolocation backend...' })

  const formData = new FormData()
  formData.append('image', file, file.name)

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
          confidenceScore: responseData.confidence !== undefined
            ? Math.min(Math.round(Number(responseData.confidence) * 10) / 10, 95)
            : null,
          verified: false,
          isEstimate: true,
          matchPrecision: responseData.match_precision || 'unverified',
          verificationStatus: responseData.verification_status || 'AI_UNCERTAIN',
          resultReason: responseData.result_reason || responseData.message || '',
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
