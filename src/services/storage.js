const STORAGE_KEY_HISTORY = 'geolocate_history_v1'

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
  try {
    const history = getAnalysisHistory()
    // Prepend new item
    const newItem = {
      id: item.id || `geo_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: item.timestamp || new Date().toISOString(),
      imageName: item.imageName,
      imageSize: item.imageSize,
      imagePreview: item.imagePreview, // Persistent base64 data URL
      locationName: item.locationName,
      region: item.region,
      country: item.country,
      coordinates: item.coordinates,
      confidenceScore: item.confidenceScore,
      detectionMethod: item.detectionMethod,
      visualClues: item.visualClues
    }
    const updated = [newItem, ...history].slice(0, 25) // Keep last 25 analyses
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updated))
    return updated
  } catch (err) {
    console.error('Failed to save analysis to history:', err)
    return getAnalysisHistory()
  }
}

export function deleteHistoryItem(id) {
  try {
    const history = getAnalysisHistory()
    const updated = history.filter(item => item.id !== id)
    localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updated))
    return updated
  } catch (err) {
    console.error('Failed to delete history item:', err)
    return getAnalysisHistory()
  }
}

export function clearAllHistory() {
  localStorage.removeItem(STORAGE_KEY_HISTORY)
  return []
}
