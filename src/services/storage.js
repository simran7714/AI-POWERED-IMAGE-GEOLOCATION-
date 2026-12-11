import { getBackendUrl } from './api'

const STORAGE_KEY_HISTORY = 'geolocate_history_v1'

function getHistoryEndpointCandidates(suffix = '') {
  const baseUrl = getBackendUrl().replace(/\/api\/analyze\/?$/, '')
  const candidates = [
    `/api/history${suffix}`,
    `${baseUrl}/api/history${suffix}`,
    `http://127.0.0.1:5000/api/history${suffix}`,
    `http://localhost:5000/api/history${suffix}`
  ]
  return [...new Set(candidates)]
}

async function requestHistoryApi(suffix = '', options = {}) {
  const urls = getHistoryEndpointCandidates(suffix)
  for (const targetUrl of urls) {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 6000)
      const resp = await fetch(targetUrl, {
        ...options,
        signal: controller.signal
      })
      clearTimeout(timeoutId)
      const data = await resp.json().catch(() => ({}))
      if (resp.ok && data.success) {
        return { ok: true, data }
      }
      if (resp.status >= 400 && resp.status < 500) {
        return { ok: false, data }
      }
    } catch (err) {
      // Try next endpoint candidate
    }
  }
  return { ok: false }
}

/**
 * Generate a persistent, compact Base64 thumbnail data URL from an image File or Blob.
 * Scales the image to at most maxDimension to keep localStorage footprint minimal (~12-25 KB).
 */
export function createImageThumbnail(file, maxDimension = 320, quality = 0.82) {
  return new Promise((resolve) => {
    if (!file || !(file instanceof Blob)) {
      resolve(null)
      return
    }

    const reader = new FileReader()
    reader.onload = (e) => {
      const img = new Image()
      img.onload = () => {
        let width = img.naturalWidth || img.width
        let height = img.naturalHeight || img.height

        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width)
            width = maxDimension
          } else {
            width = Math.round((width * maxDimension) / height)
            height = maxDimension
          }
        }

        const canvas = document.createElement('canvas')
        canvas.width = Math.max(width, 1)
        canvas.height = Math.max(height, 1)
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height)
          try {
            const dataUrl = canvas.toDataURL('image/jpeg', quality)
            resolve(dataUrl)
            return
          } catch (err) {
            console.warn('Canvas export failed, using full data url:', err)
          }
        }
        resolve(e.target.result)
      }
      img.onerror = () => resolve(e.target.result)
      img.src = e.target.result
    }
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

export function getAnalysisHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HISTORY)
    return raw ? JSON.parse(raw) : []
  } catch (err) {
    console.error('Failed to load analysis history:', err)
    return []
  }
}

export function saveAnalysisToHistory(item) {
  let updated = getAnalysisHistory()
  const newItem = {
    id: item.id || `geo_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: item.timestamp || new Date().toISOString(),
    imageName: item.imageName,
    imageSize: item.imageSize,
    imagePreview: item.imagePreview, // Persistent base64 data URL
    locationName: item.locationName,
    landmark: item.landmark || '',
    city: item.city || '',
    state: item.state || '',
    country: item.country || '',
    region: item.region || '',
    formattedAddress: item.formattedAddress || '',
    coordinates: item.coordinates,
    withinIndia: Boolean(item.withinIndia),
    verified: Boolean(item.verified),
    placeValidated: Boolean(item.placeValidated),
    placeVerifiedByGoogle: Boolean(item.placeVerifiedByGoogle),
    validationProvider: item.validationProvider || '',
    verificationStatus: item.verificationStatus || '',
    googlePlaceDetails: item.googlePlaceDetails || null,
    resultReason: item.resultReason || '',
    verificationFacts: item.verificationFacts || [],
    aiVisualClues: item.aiVisualClues || [],
    sourceType: item.sourceType || (item.verified ? 'EXIF_GPS' : 'AI_ESTIMATE'),
    confidenceScore: item.confidenceScore,
    detectionMethod: item.detectionMethod,
    visualClues: item.visualClues || [],
    alternativeMatches: item.alternativeMatches || []
  }

  try {
    updated = [newItem, ...updated.filter(x => x.id !== newItem.id)].slice(0, 25)
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updated))
  } catch (err) {
    console.error('Failed to save analysis to localStorage:', err)
  }

  // Background sync to Supabase via secure Flask backend
  requestHistoryApi('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(newItem)
  }).catch((err) => {
    console.warn('Supabase history sync notice:', err)
  })

  return updated
}

export async function fetchAnalysisHistory() {
  const res = await requestHistoryApi('', { method: 'GET' })
  if (res.ok && Array.isArray(res.data?.history)) {
    try {
      localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(res.data.history.slice(0, 25)))
    } catch (err) {
      console.warn('Could not cache Supabase history locally:', err)
    }
    return { history: res.data.history, cloudSynced: true }
  }
  return { history: getAnalysisHistory(), cloudSynced: false }
}

export function deleteHistoryItem(id) {
  let updated = getAnalysisHistory()
  try {
    updated = updated.filter(item => item.id !== id)
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updated))
  } catch (err) {
    console.error('Failed to delete local history item:', err)
  }
  return updated
}

export async function deleteHistoryItemAsync(id) {
  const updated = deleteHistoryItem(id)
  await requestHistoryApi(`/${encodeURIComponent(id)}`, { method: 'DELETE' })
  return updated
}

export function clearAllHistory() {
  localStorage.removeItem(STORAGE_KEY_HISTORY)
  return []
}

export async function clearAllHistoryAsync() {
  clearAllHistory()
  await requestHistoryApi('', { method: 'DELETE' })
  return []
}
