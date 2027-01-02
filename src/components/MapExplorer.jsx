import React, { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  Navigation,
  MapPin,
  Copy,
  Check,
  ExternalLink,
  Compass,
  Layers,
  RotateCcw,
  Globe2,
  Loader2,
  Clock,
  Star,
  Phone
} from 'lucide-react'
import { getPublicClientConfig, loadGoogleMapsSdk } from '../services/api'

const INDIA_BOUNDS = {
  south: 6.5,
  west: 68.0,
  north: 37.2,
  east: 97.5
}
const INDIA_CENTER = { lat: 22.5937, lng: 78.9629 }

const DARK_MAP_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#21241f' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#21241f' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9ca398' }] },
  {
    featureType: 'road',
    elementType: 'geometry',
    stylers: [{ color: '#353a31' }]
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry',
    stylers: [{ color: '#4a5343' }]
  },
  {
    featureType: 'water',
    elementType: 'geometry',
    stylers: [{ color: '#172125' }]
  },
  {
    featureType: 'poi.park',
    elementType: 'geometry',
    stylers: [{ color: '#263024' }]
  }
]

function isValidLatLng(lat, lng) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  )
}

// Convert decimal coordinates to Degrees, Minutes, Seconds (DMS)
function toDMS(deg, isLat) {
  if (deg === undefined || deg === null || isNaN(deg)) return '0° 0\' 0" N'
  const absolute = Math.abs(deg)
  const degrees = Math.floor(absolute)
  const minutesNotTruncated = (absolute - degrees) * 60
  const minutes = Math.floor(minutesNotTruncated)
  const seconds = Math.floor((minutesNotTruncated - minutes) * 60)
  const direction = isLat ? (deg >= 0 ? 'N' : 'S') : (deg >= 0 ? 'E' : 'W')
  return `${degrees}° ${minutes}' ${seconds}" ${direction}`
}

function buildGoogleMapsSearchUrl(lat, lng) {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function getMarkerPalette(isDark = false, variant = 'target') {
  let fillColor = isDark ? '#A2B49A' : '#5F7758'
  if (variant === 'inspect') {
    fillColor = isDark ? '#E5A962' : '#D97706'
  }
  return {
    fillColor,
    strokeColor: isDark ? '#1D1F1B' : '#FFFFFF'
  }
}

function createGoogleMarkerIcon(gmaps, isDark = false, variant = 'target') {
  const { fillColor, strokeColor } = getMarkerPalette(isDark, variant)
  return {
    path: gmaps.SymbolPath.CIRCLE,
    scale: variant === 'target' ? 11 : 9,
    fillColor,
    fillOpacity: 1,
    strokeColor,
    strokeWeight: 3
  }
}

function createLeafletMarkerOptions(isDark = false, variant = 'target') {
  const { fillColor, strokeColor } = getMarkerPalette(isDark, variant)
  return {
    radius: variant === 'target' ? 10 : 8,
    fillColor,
    fillOpacity: 1,
    color: strokeColor,
    weight: 3
  }
}

function getLeafletTileConfig(mapStyle, isDark) {
  if (mapStyle === 'satellite') {
    return {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      options: {
        maxZoom: 19,
        attribution: 'Tiles &copy; Esri'
      }
    }
  }
  if (isDark) {
    return {
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      options: {
        subdomains: 'abcd',
        maxZoom: 20,
        attribution: '&copy; OpenStreetMap &copy; CARTO'
      }
    }
  }
  return {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    options: {
      subdomains: 'abcd',
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap &copy; CARTO'
    }
  }
}

function buildInspectPopupHtml(lat, lng) {
  const mapsUrl = buildGoogleMapsSearchUrl(lat, lng)
  return `
    <div style="font-family: inherit; padding: 4px; color: #252722; min-width: 185px;">
      <b style="font-size: 13px; display: block; margin-bottom: 2px;">Selected Coordinate</b>
      <span style="font-size: 11px; color: #555; font-family: monospace; display: block;">${lat.toFixed(6)}°, ${lng.toFixed(6)}°</span>
      <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; margin-top: 6px; font-size: 11px; font-weight: 700; color: #3b5d3a; text-decoration: underline;">Open in Google Maps ↗</a>
    </div>
  `
}

function buildTargetPopupHtml(locationData, lat, lng, isGoogleValidated) {
  const mapsUrl = escapeHtml(locationData?.googlePlaceDetails?.googleMapsUri || buildGoogleMapsSearchUrl(lat, lng))
  const badgeText = locationData.verified
    ? 'Verified EXIF GPS'
    : (isGoogleValidated ? 'Google-Verified Match' : 'OSM Boundary Estimate (Unverified)')
  const safeTitle = escapeHtml(locationData.locationName || 'Identified Location')
  const safeRegion = escapeHtml(locationData.region || '')
  return `
    <div style="font-family: inherit; padding: 4px; color: #252722; max-width: 240px;">
      <b style="font-size: 14px; display: block; margin-bottom: 3px;">${safeTitle}</b>
      <span style="font-size: 10px; font-weight: 700; text-transform: uppercase; color: ${locationData.verified || isGoogleValidated ? '#15803d' : '#b45309'}; display: block; margin-bottom: 4px;">${badgeText}</span>
      <span style="font-size: 11px; color: #555; font-family: monospace; display: block;">${lat.toFixed(6)}°, ${lng.toFixed(6)}°</span>
      ${safeRegion ? `<div style="font-size: 11px; color: #444; margin-top: 3px;">${safeRegion}</div>` : ''}
      <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; margin-top: 6px; font-size: 11px; font-weight: 700; color: #3b5d3a; text-decoration: underline;">Open in Google Maps ↗</a>
    </div>
  `
}

export default function MapExplorer({ locationData, darkMode }) {
  const googleContainerRef = useRef(null)
  const leafletContainerRef = useRef(null)

  const googleMapRef = useRef(null)
  const googleInfoWindowRef = useRef(null)
  const googleMarkerRef = useRef(null)
  const googleInspectMarkerRef = useRef(null)
  const googleCircleRef = useRef(null)

  const leafletMapRef = useRef(null)
  const leafletTileRef = useRef(null)
  const leafletMarkerRef = useRef(null)
  const leafletInspectMarkerRef = useRef(null)
  const leafletCircleRef = useRef(null)

  const [engineMode, setEngineMode] = useState('loading') // 'loading' | 'google' | 'leaflet'
  const [googleMapsError, setGoogleMapsError] = useState('')
  const [mapStyle, setMapStyle] = useState('roadmap') // 'roadmap' | 'satellite'
  const [copied, setCopied] = useState(false)
  const [inspectedCoords, setInspectedCoords] = useState(null)

  const parsedTargetLat = locationData?.coordinates ? Number(locationData.coordinates.latitude) : NaN
  const parsedTargetLng = locationData?.coordinates ? Number(locationData.coordinates.longitude) : NaN
  const hasResult = Boolean(locationData?.coordinates && isValidLatLng(parsedTargetLat, parsedTargetLng))

  const hasInspected = Boolean(
    inspectedCoords &&
    isValidLatLng(Number(inspectedCoords.latitude), Number(inspectedCoords.longitude))
  )
  const hasActiveTarget = hasResult || hasInspected

  const activeLat = hasResult
    ? parsedTargetLat
    : (hasInspected ? Number(inspectedCoords.latitude) : INDIA_CENTER.lat)

  const activeLng = hasResult
    ? parsedTargetLng
    : (hasInspected ? Number(inspectedCoords.longitude) : INDIA_CENTER.lng)

  const isCityFallback = Boolean(
    locationData &&
    (locationData.verificationStatus === 'UNVERIFIED_CITY_ESTIMATE' ||
      locationData.matchPrecision === 'city_fallback')
  )
  const isGoogleValidated = Boolean(
    locationData &&
    !locationData.verified &&
    !isCityFallback &&
    (locationData.placeVerifiedByGoogle || locationData.verificationStatus === 'AI_ESTIMATE_VALIDATED_PLACE')
  )

  const displayConfidence = (() => {
    if (!hasResult) return null
    if (locationData.confidenceScore === undefined || locationData.confidenceScore === null) {
      return locationData.verified ? 99.8 : null
    }
    const raw = Number(locationData.confidenceScore)
    if (Number.isNaN(raw)) return null
    return locationData.verified ? raw : Math.min(raw, isGoogleValidated ? 93 : 76)
  })()

  // Refs synced with latest props for map click listeners
  const darkModeRef = useRef(darkMode)
  useEffect(() => { darkModeRef.current = darkMode }, [darkMode])

  const openLocationInGoogleMaps = (latArg, lngArg) => {
    if (latArg === undefined && lngArg === undefined && hasResult && locationData?.googlePlaceDetails?.googleMapsUri) {
      window.open(locationData.googlePlaceDetails.googleMapsUri, '_blank', 'noopener,noreferrer')
      return
    }
    const lat = latArg !== undefined ? Number(latArg) : activeLat
    const lng = lngArg !== undefined ? Number(lngArg) : activeLng
    if (!isValidLatLng(lat, lng)) return
    window.open(buildGoogleMapsSearchUrl(lat, lng), '_blank', 'noopener,noreferrer')
  }

  // Try Google Maps JS API first; fall back automatically to Leaflet if no key or auth fails
  useEffect(() => {
    let isCancelled = false

    const cleanupGoogle = () => {
      if (googleMarkerRef.current) googleMarkerRef.current.setMap(null)
      if (googleInspectMarkerRef.current) googleInspectMarkerRef.current.setMap(null)
      if (googleCircleRef.current) googleCircleRef.current.setMap(null)
      googleMarkerRef.current = null
      googleInspectMarkerRef.current = null
      googleCircleRef.current = null
      googleMapRef.current = null
      googleInfoWindowRef.current = null
    }

    const fallbackToLeaflet = (reason = '') => {
      if (isCancelled) return
      cleanupGoogle()
      if (reason) setGoogleMapsError(reason)
      setEngineMode('leaflet')
    }

    const originHint = typeof window !== 'undefined' ? window.location.origin : 'this domain'
    const authFailureMsg = `Google Maps JavaScript API rejected VITE_GOOGLE_MAPS_API_KEY on ${originHint}. Verify that Maps JavaScript API is enabled, billing/quota is active, and HTTP referrer restrictions allow ${originHint}/* in Google Cloud Console.`

    const onExternalAuthFailure = () => {
      fallbackToLeaflet(authFailureMsg)
    }
    window.addEventListener('geolocate-gmaps-auth-failure', onExternalAuthFailure)

    const initMapEngine = async () => {
      let googleMapsKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()
      let configError = ''
      if (!googleMapsKey) {
        const pubCfg = await getPublicClientConfig()
        googleMapsKey = String(pubCfg?.google_maps_js_api_key || '').trim()
        configError = String(pubCfg?.configError || '').trim()
      }

      if (isCancelled) return
      if (!googleMapsKey) {
        const missingMsg = configError
          ? `VITE_GOOGLE_MAPS_API_KEY is not set in the frontend build, and fallback /api/config failed (${configError}). Add VITE_GOOGLE_MAPS_API_KEY in Vercel Environment Variables and redeploy.`
          : 'VITE_GOOGLE_MAPS_API_KEY is not configured. Add it in Vercel Project Settings → Environment Variables and redeploy to enable Google Maps.'
        fallbackToLeaflet(missingMsg)
        return
      }
      if (window.__geolocateGoogleMapsAuthError) {
        fallbackToLeaflet(authFailureMsg)
        return
      }

      window.gm_authFailure = () => {
        window.__geolocateGoogleMapsAuthError = true
        window.dispatchEvent(new CustomEvent('geolocate-gmaps-auth-failure'))
        fallbackToLeaflet(authFailureMsg)
      }

      try {
        const gmaps = await loadGoogleMapsSdk(googleMapsKey)
        if (isCancelled || !googleContainerRef.current || googleMapRef.current || window.__geolocateGoogleMapsAuthError) {
          if (window.__geolocateGoogleMapsAuthError) fallbackToLeaflet(authFailureMsg)
          return
        }

        const map = new gmaps.Map(googleContainerRef.current, {
          center: hasResult ? { lat: parsedTargetLat, lng: parsedTargetLng } : INDIA_CENTER,
          zoom: hasResult ? 15 : 5,
          minZoom: 2,
          maxZoom: 20,
          mapTypeId: mapStyle === 'satellite' ? 'hybrid' : 'roadmap',
          disableDefaultUI: true,
          clickableIcons: true,
          gestureHandling: 'greedy',
          styles: darkModeRef.current && mapStyle === 'roadmap' ? DARK_MAP_STYLES : []
        })

        if (!hasResult) {
          map.fitBounds(INDIA_BOUNDS)
        }

        const infoWindow = new gmaps.InfoWindow()
        googleInfoWindowRef.current = infoWindow

        map.addListener('click', (e) => {
          if (!e?.latLng) return
          const clickedLat = e.latLng.lat()
          const clickedLng = e.latLng.lng()
          if (!isValidLatLng(clickedLat, clickedLng)) return

          setInspectedCoords({ latitude: clickedLat, longitude: clickedLng })

          if (googleInspectMarkerRef.current) {
            googleInspectMarkerRef.current.setMap(null)
          }

          const inspectMarker = new gmaps.Marker({
            position: { lat: clickedLat, lng: clickedLng },
            map,
            title: 'Selected Coordinate — Click to open in Google Maps',
            icon: createGoogleMarkerIcon(gmaps, darkModeRef.current, 'inspect')
          })

          const showInspectPopup = () => {
            infoWindow.setContent(buildInspectPopupHtml(clickedLat, clickedLng))
            infoWindow.open({ anchor: inspectMarker, map })
          }

          showInspectPopup()
          inspectMarker.addListener('click', () => {
            showInspectPopup()
            openLocationInGoogleMaps(clickedLat, clickedLng)
          })

          googleInspectMarkerRef.current = inspectMarker
        })

        googleMapRef.current = map
        setGoogleMapsError('')
        setEngineMode('google')
        requestAnimationFrame(() => {
          if (isCancelled || !googleMapRef.current) return
          gmaps.event.trigger(googleMapRef.current, 'resize')
          if (hasResult) {
            googleMapRef.current.setCenter({ lat: parsedTargetLat, lng: parsedTargetLng })
          } else {
            googleMapRef.current.fitBounds(INDIA_BOUNDS)
          }
        })
      } catch (err) {
        fallbackToLeaflet(err?.message || 'Failed to initialize Google Maps JavaScript API.')
      }
    }

    initMapEngine()

    return () => {
      isCancelled = true
      window.removeEventListener('geolocate-gmaps-auth-failure', onExternalAuthFailure)
      cleanupGoogle()
    }
  }, [])

  // Initialize Leaflet fallback when engineMode switches to 'leaflet'
  useEffect(() => {
    if (engineMode !== 'leaflet' || !leafletContainerRef.current || leafletMapRef.current) return

    const map = L.map(leafletContainerRef.current, {
      center: hasResult ? [parsedTargetLat, parsedTargetLng] : [INDIA_CENTER.lat, INDIA_CENTER.lng],
      zoom: hasResult ? 15 : 5,
      minZoom: 2,
      maxZoom: 20,
      zoomControl: false
    })

    if (!hasResult) {
      map.fitBounds([
        [INDIA_BOUNDS.south, INDIA_BOUNDS.west],
        [INDIA_BOUNDS.north, INDIA_BOUNDS.east]
      ])
    }

    const tileCfg = getLeafletTileConfig(mapStyle, darkModeRef.current)
    leafletTileRef.current = L.tileLayer(tileCfg.url, tileCfg.options).addTo(map)

    map.on('click', (e) => {
      const clickedLat = e?.latlng?.lat
      const clickedLng = e?.latlng?.lng
      if (!isValidLatLng(clickedLat, clickedLng)) return

      setInspectedCoords({ latitude: clickedLat, longitude: clickedLng })

      if (leafletInspectMarkerRef.current) {
        leafletInspectMarkerRef.current.remove()
      }

      const inspectMarker = L.circleMarker(
        [clickedLat, clickedLng],
        createLeafletMarkerOptions(darkModeRef.current, 'inspect')
      ).addTo(map)

      inspectMarker.bindPopup(buildInspectPopupHtml(clickedLat, clickedLng)).openPopup()
      leafletInspectMarkerRef.current = inspectMarker
    })

    leafletMapRef.current = map
    requestAnimationFrame(() => map.invalidateSize())
    setTimeout(() => map.invalidateSize(), 120)

    return () => {
      if (leafletMarkerRef.current) leafletMarkerRef.current.remove()
      if (leafletInspectMarkerRef.current) leafletInspectMarkerRef.current.remove()
      if (leafletCircleRef.current) leafletCircleRef.current.remove()
      leafletMarkerRef.current = null
      leafletInspectMarkerRef.current = null
      leafletCircleRef.current = null
      leafletTileRef.current = null
      map.remove()
      leafletMapRef.current = null
    }
  }, [engineMode])

  // Sync layer style & dark mode for Google Maps or Leaflet
  useEffect(() => {
    if (engineMode === 'google' && googleMapRef.current) {
      googleMapRef.current.setMapTypeId(mapStyle === 'satellite' ? 'hybrid' : 'roadmap')
      googleMapRef.current.setOptions({
        styles: darkMode && mapStyle === 'roadmap' ? DARK_MAP_STYLES : []
      })
    } else if (engineMode === 'leaflet' && leafletMapRef.current) {
      if (leafletTileRef.current) {
        leafletTileRef.current.remove()
      }
      const tileCfg = getLeafletTileConfig(mapStyle, darkMode)
      leafletTileRef.current = L.tileLayer(tileCfg.url, tileCfg.options).addTo(leafletMapRef.current)
    }
  }, [mapStyle, darkMode, engineMode])

  // Update Target Marker, Accuracy Circle & Pan when locationData changes
  useEffect(() => {
    if (engineMode === 'loading') return
    setInspectedCoords(null)

    const radiusMeters = hasResult
      ? (locationData.verified ? 200 : (isGoogleValidated ? 350 : (isCityFallback ? 1500 : 600)))
      : 0

    if (engineMode === 'google') {
      const map = googleMapRef.current
      const gmaps = window.google?.maps
      if (!map || !gmaps) return

      if (googleInspectMarkerRef.current) {
        googleInspectMarkerRef.current.setMap(null)
        googleInspectMarkerRef.current = null
      }
      if (googleMarkerRef.current) {
        googleMarkerRef.current.setMap(null)
        googleMarkerRef.current = null
      }
      if (googleCircleRef.current) {
        googleCircleRef.current.setMap(null)
        googleCircleRef.current = null
      }

      if (!hasResult) return

      const lat = parsedTargetLat
      const lng = parsedTargetLng
      map.panTo({ lat, lng })
      map.setZoom(15)

      const marker = new gmaps.Marker({
        position: { lat, lng },
        map,
        title: `${locationData.locationName || 'Identified Location'} — Click to open in Google Maps`,
        icon: createGoogleMarkerIcon(gmaps, darkModeRef.current, 'target'),
        zIndex: 15
      })

      const openTargetPopup = () => {
        if (!googleInfoWindowRef.current) return
        googleInfoWindowRef.current.setContent(buildTargetPopupHtml(locationData, lat, lng, isGoogleValidated))
        googleInfoWindowRef.current.open({ anchor: marker, map })
      }

      openTargetPopup()
      marker.addListener('click', () => {
        openTargetPopup()
        openLocationInGoogleMaps(lat, lng)
      })

      googleMarkerRef.current = marker
      googleCircleRef.current = new gmaps.Circle({
        map,
        center: { lat, lng },
        radius: radiusMeters,
        strokeColor: darkModeRef.current ? '#A2B49A' : '#5F7758',
        strokeOpacity: 0.7,
        strokeWeight: 1.5,
        fillColor: darkModeRef.current ? '#A2B49A' : '#82947C',
        fillOpacity: 0.14,
        clickable: false
      })
    } else if (engineMode === 'leaflet') {
      const map = leafletMapRef.current
      if (!map) return

      if (leafletInspectMarkerRef.current) {
        leafletInspectMarkerRef.current.remove()
        leafletInspectMarkerRef.current = null
      }
      if (leafletMarkerRef.current) {
        leafletMarkerRef.current.remove()
        leafletMarkerRef.current = null
      }
      if (leafletCircleRef.current) {
        leafletCircleRef.current.remove()
        leafletCircleRef.current = null
      }

      if (!hasResult) return

      const lat = parsedTargetLat
      const lng = parsedTargetLng
      map.setView([lat, lng], 15, { animate: true })

      const circle = L.circle([lat, lng], {
        radius: radiusMeters,
        color: darkModeRef.current ? '#A2B49A' : '#5F7758',
        opacity: 0.7,
        weight: 1.5,
        fillColor: darkModeRef.current ? '#A2B49A' : '#82947C',
        fillOpacity: 0.14
      }).addTo(map)

      const marker = L.circleMarker(
        [lat, lng],
        createLeafletMarkerOptions(darkModeRef.current, 'target')
      ).addTo(map)

      marker.bindPopup(buildTargetPopupHtml(locationData, lat, lng, isGoogleValidated)).openPopup()
      leafletMarkerRef.current = marker
      leafletCircleRef.current = circle
    }
  }, [locationData, hasResult, parsedTargetLat, parsedTargetLng, isCityFallback, isGoogleValidated, engineMode])

  // Refresh marker/circle theme styling on darkMode change without resetting zoom
  useEffect(() => {
    if (engineMode === 'google') {
      const gmaps = window.google?.maps
      if (!gmaps) return
      if (googleMarkerRef.current) googleMarkerRef.current.setIcon(createGoogleMarkerIcon(gmaps, darkMode, 'target'))
      if (googleInspectMarkerRef.current) googleInspectMarkerRef.current.setIcon(createGoogleMarkerIcon(gmaps, darkMode, 'inspect'))
      if (googleCircleRef.current) {
        googleCircleRef.current.setOptions({
          strokeColor: darkMode ? '#A2B49A' : '#5F7758',
          fillColor: darkMode ? '#A2B49A' : '#82947C'
        })
      }
    } else if (engineMode === 'leaflet') {
      if (leafletMarkerRef.current) leafletMarkerRef.current.setStyle(createLeafletMarkerOptions(darkMode, 'target'))
      if (leafletInspectMarkerRef.current) leafletInspectMarkerRef.current.setStyle(createLeafletMarkerOptions(darkMode, 'inspect'))
      if (leafletCircleRef.current) {
        leafletCircleRef.current.setStyle({
          color: darkMode ? '#A2B49A' : '#5F7758',
          fillColor: darkMode ? '#A2B49A' : '#82947C'
        })
      }
    }
  }, [darkMode, engineMode])

  const handleCopyCoords = () => {
    const text = `${activeLat.toFixed(6)}, ${activeLng.toFixed(6)}`
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }

  const handleZoomDelta = (delta) => {
    if (engineMode === 'google' && googleMapRef.current) {
      const cur = googleMapRef.current.getZoom() || 5
      googleMapRef.current.setZoom(Math.min(20, Math.max(2, cur + delta)))
    } else if (engineMode === 'leaflet' && leafletMapRef.current) {
      const cur = leafletMapRef.current.getZoom() || 5
      leafletMapRef.current.setZoom(Math.min(20, Math.max(2, cur + delta)))
    }
  }

  const handleRecenter = () => {
    if (engineMode === 'google' && googleMapRef.current) {
      const map = googleMapRef.current
      if (hasResult) {
        map.panTo({ lat: parsedTargetLat, lng: parsedTargetLng })
        map.setZoom(15)
      } else if (hasInspected) {
        map.panTo({ lat: Number(inspectedCoords.latitude), lng: Number(inspectedCoords.longitude) })
        map.setZoom(13)
      } else {
        map.fitBounds(INDIA_BOUNDS)
      }
    } else if (engineMode === 'leaflet' && leafletMapRef.current) {
      const map = leafletMapRef.current
      if (hasResult) {
        map.setView([parsedTargetLat, parsedTargetLng], 15, { animate: true })
      } else if (hasInspected) {
        map.setView([Number(inspectedCoords.latitude), Number(inspectedCoords.longitude)], 13, { animate: true })
      } else {
        map.fitBounds([
          [INDIA_BOUNDS.south, INDIA_BOUNDS.west],
          [INDIA_BOUNDS.north, INDIA_BOUNDS.east]
        ])
      }
    }
  }

  const engineLabel = engineMode === 'google' ? 'Google Maps' : 'Interactive Map'
  const engineBadge = engineMode === 'google' ? 'GOOGLE MAPS ENGINE' : 'LEAFLET GIS ENGINE'
  const mapReady = engineMode === 'google' || engineMode === 'leaflet'

  return (
    <section id="map-explorer" className="py-16 md:py-24 bg-cream/30 dark:bg-dark-graphite/30 border-t border-softgrey/60 dark:border-dark-border relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-cream dark:bg-dark-graphite border border-softgrey dark:border-dark-border text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
              <span>{engineBadge}</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
              Interactive Map Explorer
            </h2>
            <p className="text-sm sm:text-base text-charcoal/70 dark:text-dark-warmwhite/70">
              Visualize identified locations on the interactive map and click any pin to open coordinates in Google Maps.
            </p>
          </div>

          {/* Map Layer Mode Selector: Street / Google Maps vs Satellite Imagery */}
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-sm self-start">
            <button
              type="button"
              onClick={() => setMapStyle('roadmap')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all ${mapStyle === 'roadmap'
                ? 'bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal font-bold shadow-xs'
                : 'text-charcoal/70 dark:text-dark-warmwhite/70 hover:bg-cream dark:hover:bg-dark-charcoal'
                }`}
            >
              <Globe2 className="w-3.5 h-3.5" />
              <span>{engineMode === 'google' ? 'Google Maps' : 'Terrain Map'}</span>
            </button>
            <button
              type="button"
              onClick={() => setMapStyle('satellite')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all ${mapStyle === 'satellite'
                ? 'bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal font-bold shadow-xs'
                : 'text-charcoal/70 dark:text-dark-warmwhite/70 hover:bg-cream dark:hover:bg-dark-charcoal'
                }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Satellite Imagery</span>
            </button>
          </div>
        </div>

        {/* Google Maps Diagnostic Notice (only shown when falling back to Leaflet due to an error/missing key) */}
        {engineMode === 'leaflet' && googleMapsError && (
          <div
            role="status"
            className="mb-6 px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5"
          >
            <Globe2 className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-0.5">
              <p className="font-semibold">Google Maps unavailable — showing Leaflet fallback map</p>
              <p className="text-amber-800/85 dark:text-amber-200/85 leading-snug">{googleMapsError}</p>
            </div>
          </div>
        )}

        {/* Map & Details Container */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">

          {/* MAP CANVAS (LEFT 8 COLUMNS) */}
          <div className="lg:col-span-8 relative min-h-[480px] lg:min-h-[580px] rounded-3xl overflow-hidden border border-softgrey dark:border-dark-border shadow-warm-lg bg-cream dark:bg-dark-charcoal">

            {/* Google Maps DOM Element (kept rendered with real dimensions during 'loading' so Map initializes properly) */}
            <div
              ref={googleContainerRef}
              className={engineMode === 'leaflet' ? 'hidden' : 'w-full h-full min-h-[480px] lg:min-h-[580px]'}
              style={{ zIndex: 1 }}
            />

            {/* Leaflet Fallback DOM Element */}
            <div
              ref={leafletContainerRef}
              className={engineMode === 'leaflet' ? 'w-full h-full min-h-[480px] lg:min-h-[580px]' : 'hidden'}
              style={{ zIndex: 1 }}
            />

            {/* Loading Overlay */}
            {!mapReady && (
              <div className="absolute inset-0 z-10 flex items-center justify-center p-6 bg-cream/90 dark:bg-dark-charcoal/90 backdrop-blur-xs">
                <div className="max-w-md text-center space-y-2 p-5 rounded-2xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-md">
                  <Loader2 className="w-6 h-6 text-sage animate-spin mx-auto" />
                  <p className="text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                    Initializing Interactive Map Explorer...
                  </p>
                </div>
              </div>
            )}

            {/* Top-Right HUD Controls */}
            <div className="absolute top-4 right-4 z-20 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => handleZoomDelta(1)}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center font-bold text-lg hover:bg-cream transition-colors"
                title="Zoom In"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => handleZoomDelta(-1)}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center font-bold text-lg hover:bg-cream transition-colors"
                title="Zoom Out"
              >
                -
              </button>
              <button
                type="button"
                onClick={handleRecenter}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center hover:bg-cream transition-colors"
                title="Recenter Map"
              >
                <RotateCcw className="w-4 h-4 text-sage" />
              </button>
            </div>

            {/* Bottom-Left Coordinate Badge */}
            <div className="absolute bottom-4 left-4 z-20 px-3.5 py-2 rounded-xl bg-white/90 dark:bg-dark-graphite/90 backdrop-blur-md border border-softgrey dark:border-dark-border shadow-warm-sm text-xs font-mono text-charcoal dark:text-dark-warmwhite flex items-center gap-2">
              <Compass className="w-4 h-4 text-sage shrink-0" />
              <span>
                {`${activeLat.toFixed(5)}°, ${activeLng.toFixed(5)}°`}
                {hasResult ? ' (Identified Location)' : (hasInspected ? ' (Clicked Point)' : ' (Map Center)')}
              </span>
            </div>

            {/* Top-Left HUD: Interactive Helper */}
            {!hasResult && !hasInspected && mapReady && (
              <div className="absolute top-4 left-4 z-20 max-w-xs p-3.5 rounded-2xl bg-white/95 dark:bg-dark-charcoal/95 backdrop-blur-md border border-softgrey dark:border-dark-border shadow-warm-md">
                <div className="flex items-center gap-2 text-xs font-bold font-mono text-charcoal dark:text-dark-warmwhite uppercase mb-1">
                  <MapPin className="w-3.5 h-3.5 text-sage" />
                  <span>{engineLabel} Ready</span>
                </div>
                <p className="text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70">
                  Upload an image in the module above or click anywhere on the map to inspect coordinates.
                </p>
              </div>
            )}

          </div>

          {/* LOCATION DETAILS & ACTION PANEL (RIGHT 4 COLUMNS) */}
          <div className="lg:col-span-4 flex flex-col justify-between space-y-6">

            <div className="rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border p-6 shadow-warm-md space-y-5">

              {/* Header Title */}
              <div className="space-y-1">
                {hasResult && (
                  <div>
                    <span className={`inline-block text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${locationData.verified
                        ? 'bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30'
                        : (isCityFallback
                            ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30')
                      }`}>
                      {locationData.verified
                        ? 'Verified EXIF GPS'
                        : (isGoogleValidated ? 'Google-Verified Match' : 'OSM Boundary Estimate (Unverified)')}
                    </span>
                  </div>
                )}

                <h3 className="text-xl sm:text-2xl font-extrabold text-charcoal dark:text-dark-warmwhite">
                  {hasResult
                    ? locationData.locationName
                    : (hasInspected ? 'Selected Map Coordinate' : `Target Unspecified (${engineLabel})`)}
                </h3>
                <p className="text-xs text-charcoal/65 dark:text-dark-warmwhite/65">
                  {hasResult
                    ? (locationData.formattedAddress || locationData.region)
                    : (hasInspected ? `User-selected point on ${engineLabel}` : 'Click anywhere on the map or analyze an image above to pinpoint location.')}
                </p>

                {hasResult && locationData.googlePlaceDetails && (
                  <div className="mt-2 p-3 rounded-xl bg-cream/65 dark:bg-dark-charcoal/65 border border-sage/35 dark:border-dark-sage/30 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {locationData.googlePlaceDetails.category && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-sage/15 text-sage dark:text-dark-sage font-semibold">
                            {locationData.googlePlaceDetails.category}
                          </span>
                        )}
                        {locationData.googlePlaceDetails.businessStatus === 'OPERATIONAL' && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                            Operational
                          </span>
                        )}
                      </div>
                      {locationData.googlePlaceDetails.rating != null && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 dark:text-amber-400 font-mono">
                          <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                          <span>{locationData.googlePlaceDetails.rating}</span>
                          {locationData.googlePlaceDetails.userRatingCount != null && (
                            <span className="text-[10px] font-normal text-charcoal/60 dark:text-dark-warmwhite/60">
                              ({locationData.googlePlaceDetails.userRatingCount.toLocaleString()})
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                    {locationData.googlePlaceDetails.editorialSummary && (
                      <p className="text-[11px] text-charcoal/80 dark:text-dark-warmwhite/80 leading-snug">
                        {locationData.googlePlaceDetails.editorialSummary}
                      </p>
                    )}
                    {Array.isArray(locationData.googlePlaceDetails.openingHours) && locationData.googlePlaceDetails.openingHours.length > 0 && (
                      <div className="flex items-start gap-1.5 text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70">
                        <Clock className="w-3 h-3 text-sage shrink-0 mt-0.5" />
                        <span>{locationData.googlePlaceDetails.openingHours[0]}</span>
                      </div>
                    )}
                    {(locationData.googlePlaceDetails.phone || locationData.googlePlaceDetails.websiteUri) && (
                      <div className="flex items-center gap-3 flex-wrap text-[11px] pt-0.5">
                        {locationData.googlePlaceDetails.phone && (
                          <span className="inline-flex items-center gap-1 font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                            <Phone className="w-3 h-3 text-sage" />
                            {locationData.googlePlaceDetails.phone}
                          </span>
                        )}
                        {locationData.googlePlaceDetails.websiteUri && (
                          <a
                            href={locationData.googlePlaceDetails.websiteUri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-sage dark:text-dark-sage hover:underline"
                          >
                            <span>Website</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Coordinates Card */}
              <div className="p-4 rounded-2xl bg-cream/70 dark:bg-dark-charcoal/70 border border-softgrey/80 dark:border-dark-border space-y-3">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-charcoal/50 dark:text-dark-warmwhite/50 uppercase font-semibold">WGS-84 Coordinates</span>
                  <button
                    type="button"
                    onClick={handleCopyCoords}
                    className="flex items-center gap-1 text-sage dark:text-dark-sage hover:underline"
                    title="Copy Coordinates to Clipboard"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="font-mono space-y-1">
                  <div className="text-sm font-bold text-charcoal dark:text-dark-warmwhite">
                    {activeLat.toFixed(6)}° Lat, {activeLng.toFixed(6)}° Lng
                  </div>
                  <div className="text-xs text-charcoal/60 dark:text-dark-warmwhite/60">
                    {toDMS(activeLat, true)} • {toDMS(activeLng, false)}
                  </div>
                </div>

                {hasResult && locationData.coordinates?.altitude !== null && locationData.coordinates?.altitude !== undefined && (
                  <div className="pt-2 border-t border-softgrey/40 dark:border-dark-border text-xs flex justify-between text-charcoal/70 dark:text-dark-warmwhite/70">
                    <span>Elevation Datum:</span>
                    <span className="font-mono font-semibold">{Math.round(locationData.coordinates.altitude)} meters ASL</span>
                  </div>
                )}
              </div>

              {/* Details & Confidence Indicator (only when valid verified confidence exists) */}
              {hasResult && (displayConfidence !== null || locationData.country) && (
                <div className="space-y-4">
                  {displayConfidence !== null && (
                    <div>
                      <div className="flex justify-between text-xs mb-1.5">
                        <span className="text-charcoal/70 dark:text-dark-warmwhite/70 font-medium">
                          {locationData.verified
                            ? 'GPS Precision'
                            : (isGoogleValidated ? 'Verified Match Confidence' : 'Estimate Confidence (Unverified)')}
                        </span>
                        <span className="font-mono font-bold text-sage dark:text-dark-sage">{displayConfidence}%</span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-softgrey dark:bg-dark-charcoal overflow-hidden">
                        <div
                          className="h-full bg-sage dark:bg-dark-sage rounded-full transition-all duration-500"
                          style={{ width: `${Math.min(Math.max(displayConfidence, 0), 100)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {locationData.country && (
                    <div className="pt-2 border-t border-softgrey/60 dark:border-dark-border text-xs flex justify-between">
                      <span className="text-charcoal/60 dark:text-dark-warmwhite/60">Territory / Country:</span>
                      <span className="font-medium text-charcoal dark:text-dark-warmwhite">{locationData.country}</span>
                    </div>
                  )}
                </div>
              )}

              {/* External Coordinate Link */}
              <button
                type="button"
                disabled={!hasActiveTarget}
                onClick={() => openLocationInGoogleMaps()}
                className="w-full py-2.5 px-3 rounded-xl font-semibold text-xs border border-softgrey dark:border-dark-border bg-cream/60 dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:pointer-events-none"
                title={hasActiveTarget ? buildGoogleMapsSearchUrl(activeLat, activeLng) : 'Analyze an image or select a point first'}
              >
                <Navigation className="w-3.5 h-3.5 text-sage" />
                <span>Google Maps</span>
                <ExternalLink className="w-3 h-3 opacity-60" />
              </button>

            </div>

          </div>

        </div>

      </div>
    </section>
  )
}
