import React, { useEffect, useRef, useState } from 'react'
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
  AlertCircle,
  Clock,
  Star,
  Phone
} from 'lucide-react'
import { loadGoogleMapsSdk } from '../services/api'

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

function createMarkerIcon(gmaps, isDark = false, variant = 'target') {
  let fillColor = isDark ? '#A2B49A' : '#5F7758'
  if (variant === 'inspect') {
    fillColor = isDark ? '#E5A962' : '#D97706'
  }

  return {
    path: gmaps.SymbolPath.CIRCLE,
    scale: variant === 'target' ? 11 : 9,
    fillColor,
    fillOpacity: 1,
    strokeColor: isDark ? '#1D1F1B' : '#FFFFFF',
    strokeWeight: 3
  }
}

export default function MapExplorer({ locationData, darkMode }) {
  const mapContainerRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const infoWindowRef = useRef(null)
  const markerRef = useRef(null)
  const inspectMarkerRef = useRef(null)
  const circleRef = useRef(null)

  const [mapReady, setMapReady] = useState(false)
  const [mapLoadError, setMapLoadError] = useState(null)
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

  // Ref synced with latest darkMode for map click listener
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

  // Initialize Google Maps JS API Map
  useEffect(() => {
    let isCancelled = false
    const googleMapsKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()

    window.gm_authFailure = () => {
      window.__geolocateGoogleMapsAuthError = true
      window.dispatchEvent(new CustomEvent('geolocate-gmaps-auth-failure'))
      if (!isCancelled) {
        setMapLoadError(
          'Google Maps JavaScript API rejected VITE_GOOGLE_MAPS_API_KEY (check API enablement or HTTP referrer restrictions).'
        )
        setMapReady(false)
      }
    }

    loadGoogleMapsSdk(googleMapsKey)
      .then((gmaps) => {
        if (isCancelled || !mapContainerRef.current || mapInstanceRef.current) return

        const map = new gmaps.Map(mapContainerRef.current, {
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
        infoWindowRef.current = infoWindow

        map.addListener('click', (e) => {
          if (!e?.latLng) return
          const clickedLat = e.latLng.lat()
          const clickedLng = e.latLng.lng()
          if (!isValidLatLng(clickedLat, clickedLng)) return

          setInspectedCoords({
            latitude: clickedLat,
            longitude: clickedLng
          })

          if (inspectMarkerRef.current) {
            inspectMarkerRef.current.setMap(null)
          }

          const inspectMarker = new gmaps.Marker({
            position: { lat: clickedLat, lng: clickedLng },
            map,
            title: 'Selected Coordinate — Click to open in Google Maps',
            icon: createMarkerIcon(gmaps, darkModeRef.current, 'inspect')
          })

          const mapsUrl = buildGoogleMapsSearchUrl(clickedLat, clickedLng)
          const showInspectPopup = () => {
            infoWindow.setContent(`
              <div style="font-family: inherit; padding: 4px; color: #252722; min-width: 185px;">
                <b style="font-size: 13px; display: block; margin-bottom: 2px;">Selected Coordinate</b>
                <span style="font-size: 11px; color: #555; font-family: monospace; display: block;">${clickedLat.toFixed(6)}°, ${clickedLng.toFixed(6)}°</span>
                <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; margin-top: 6px; font-size: 11px; font-weight: 700; color: #3b5d3a; text-decoration: underline;">Open in Google Maps ↗</a>
              </div>
            `)
            infoWindow.open({ anchor: inspectMarker, map })
          }

          showInspectPopup()
          inspectMarker.addListener('click', () => {
            showInspectPopup()
            openLocationInGoogleMaps(clickedLat, clickedLng)
          })

          inspectMarkerRef.current = inspectMarker
        })

        mapInstanceRef.current = map
        setMapLoadError(null)
        setMapReady(true)
      })
      .catch((err) => {
        if (!isCancelled) {
          setMapLoadError(err?.message || 'Unable to load Google Maps JavaScript API.')
          setMapReady(false)
        }
      })

    return () => {
      isCancelled = true
      if (markerRef.current) markerRef.current.setMap(null)
      if (inspectMarkerRef.current) inspectMarkerRef.current.setMap(null)
      if (circleRef.current) circleRef.current.setMap(null)
      mapInstanceRef.current = null
      infoWindowRef.current = null
    }
  }, [])

  // Sync mapTypeId and theme styles when mapStyle or darkMode changes
  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map || !mapReady) return
    map.setMapTypeId(mapStyle === 'satellite' ? 'hybrid' : 'roadmap')
    map.setOptions({
      styles: darkMode && mapStyle === 'roadmap' ? DARK_MAP_STYLES : []
    })
  }, [mapStyle, darkMode, mapReady])

  // Update Target Marker, Accuracy Circle & Pan when locationData changes
  useEffect(() => {
    const map = mapInstanceRef.current
    const gmaps = window.google?.maps
    if (!map || !gmaps || !mapReady) return

    setInspectedCoords(null)

    if (hasResult) {
      const lat = parsedTargetLat
      const lng = parsedTargetLng

      if (inspectMarkerRef.current) {
        inspectMarkerRef.current.setMap(null)
        inspectMarkerRef.current = null
      }
      if (markerRef.current) markerRef.current.setMap(null)
      if (circleRef.current) circleRef.current.setMap(null)

      map.panTo({ lat, lng })
      map.setZoom(15)

      const marker = new gmaps.Marker({
        position: { lat, lng },
        map,
        title: `${locationData.locationName || 'Identified Location'} — Click to open in Google Maps`,
        icon: createMarkerIcon(gmaps, darkMode, 'target'),
        zIndex: 15
      })

      const mapsUrl = escapeHtml(locationData?.googlePlaceDetails?.googleMapsUri || buildGoogleMapsSearchUrl(lat, lng))
      const badgeText = locationData.verified
        ? 'Verified EXIF GPS'
        : (isGoogleValidated ? 'Google-Verified Match' : 'OSM Boundary Estimate (Unverified)')
      const safeTitle = escapeHtml(locationData.locationName || 'Identified Location')
      const safeRegion = escapeHtml(locationData.region || '')

      const openTargetPopup = () => {
        if (!infoWindowRef.current) return
        infoWindowRef.current.setContent(`
          <div style="font-family: inherit; padding: 4px; color: #252722; max-width: 240px;">
            <b style="font-size: 14px; display: block; margin-bottom: 3px;">${safeTitle}</b>
            <span style="font-size: 10px; font-weight: 700; text-transform: uppercase; color: ${locationData.verified || isGoogleValidated ? '#15803d' : '#b45309'}; display: block; margin-bottom: 4px;">${badgeText}</span>
            <span style="font-size: 11px; color: #555; font-family: monospace; display: block;">${lat.toFixed(6)}°, ${lng.toFixed(6)}°</span>
            ${safeRegion ? `<div style="font-size: 11px; color: #444; margin-top: 3px;">${safeRegion}</div>` : ''}
            <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; margin-top: 6px; font-size: 11px; font-weight: 700; color: #3b5d3a; text-decoration: underline;">Open in Google Maps ↗</a>
          </div>
        `)
        infoWindowRef.current.open({ anchor: marker, map })
      }

      openTargetPopup()
      marker.addListener('click', () => {
        openTargetPopup()
        openLocationInGoogleMaps(lat, lng)
      })

      const circle = new gmaps.Circle({
        map,
        center: { lat, lng },
        radius: locationData.verified ? 200 : (isGoogleValidated ? 350 : (isCityFallback ? 1500 : 600)),
        strokeColor: darkModeRef.current ? '#A2B49A' : '#5F7758',
        strokeOpacity: 0.7,
        strokeWeight: 1.5,
        fillColor: darkModeRef.current ? '#A2B49A' : '#82947C',
        fillOpacity: 0.14,
        clickable: false
      })

      markerRef.current = marker
      circleRef.current = circle
    } else {
      if (markerRef.current) {
        markerRef.current.setMap(null)
        markerRef.current = null
      }
      if (circleRef.current) {
        circleRef.current.setMap(null)
        circleRef.current = null
      }
    }
  }, [locationData, hasResult, parsedTargetLat, parsedTargetLng, isCityFallback, isGoogleValidated, mapReady])

  // Refresh marker/circle theme styling on darkMode change without clearing zoom
  useEffect(() => {
    const gmaps = window.google?.maps
    if (!gmaps || !mapReady) return
    if (markerRef.current) markerRef.current.setIcon(createMarkerIcon(gmaps, darkMode, 'target'))
    if (inspectMarkerRef.current) inspectMarkerRef.current.setIcon(createMarkerIcon(gmaps, darkMode, 'inspect'))
    if (circleRef.current) {
      circleRef.current.setOptions({
        strokeColor: darkMode ? '#A2B49A' : '#5F7758',
        fillColor: darkMode ? '#A2B49A' : '#82947C'
      })
    }
  }, [darkMode, mapReady])

  const handleCopyCoords = () => {
    const text = `${activeLat.toFixed(6)}, ${activeLng.toFixed(6)}`
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }

  const handleRecenter = () => {
    const map = mapInstanceRef.current
    const gmaps = window.google?.maps
    if (!map || !gmaps) return

    if (hasResult) {
      map.panTo({ lat: parsedTargetLat, lng: parsedTargetLng })
      map.setZoom(15)
    } else if (hasInspected) {
      map.panTo({ lat: Number(inspectedCoords.latitude), lng: Number(inspectedCoords.longitude) })
      map.setZoom(13)
    } else {
      map.fitBounds(INDIA_BOUNDS)
    }
  }

  return (
    <section id="map-explorer" className="py-16 md:py-24 bg-cream/30 dark:bg-dark-graphite/30 border-t border-softgrey/60 dark:border-dark-border relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-cream dark:bg-dark-graphite border border-softgrey dark:border-dark-border text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
              <span>GOOGLE MAPS ENGINE</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
              Interactive Map Explorer
            </h2>
            <p className="text-sm sm:text-base text-charcoal/70 dark:text-dark-warmwhite/70">
              Visualize identified locations on Google Maps and click the pin to verify coordinates in Google Maps.
            </p>
          </div>

          {/* Map Layer Mode Selector: Google Maps vs Satellite Imagery */}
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
              <span>Google Maps</span>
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

        {/* Map & Details Container */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">

          {/* MAP CANVAS (LEFT 8 COLUMNS) */}
          <div className="lg:col-span-8 relative min-h-[480px] lg:min-h-[580px] rounded-3xl overflow-hidden border border-softgrey dark:border-dark-border shadow-warm-lg bg-cream dark:bg-dark-charcoal">

            {/* Google Maps DOM Element */}
            <div
              ref={mapContainerRef}
              className="w-full h-full min-h-[480px] lg:min-h-[580px]"
              style={{ zIndex: 1 }}
            />

            {/* Loading / Error State Overlay for Google Maps JS API */}
            {!mapReady && (
              <div className="absolute inset-0 z-10 flex items-center justify-center p-6 bg-cream/90 dark:bg-dark-charcoal/90 backdrop-blur-xs">
                <div className="max-w-md text-center space-y-2 p-5 rounded-2xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-md">
                  {mapLoadError ? (
                    <>
                      <AlertCircle className="w-6 h-6 text-red-500 mx-auto" />
                      <h4 className="text-sm font-bold text-charcoal dark:text-dark-warmwhite">
                        Google Maps Could Not Initialize
                      </h4>
                      <p className="text-xs text-charcoal/70 dark:text-dark-warmwhite/70 leading-relaxed">
                        {mapLoadError}
                      </p>
                    </>
                  ) : (
                    <>
                      <Loader2 className="w-6 h-6 text-sage animate-spin mx-auto" />
                      <p className="text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                        Loading Google Maps JavaScript API...
                      </p>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Top-Right HUD Controls */}
            <div className="absolute top-4 right-4 z-20 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  const map = mapInstanceRef.current
                  if (map) map.setZoom((map.getZoom() || 5) + 1)
                }}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center font-bold text-lg hover:bg-cream transition-colors"
                title="Zoom In"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => {
                  const map = mapInstanceRef.current
                  if (map) map.setZoom(Math.max((map.getZoom() || 5) - 1, 2))
                }}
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
                  <span>Google Maps Ready</span>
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
                    : (hasInspected ? 'Selected Map Coordinate' : 'Target Unspecified (Google Maps)')}
                </h3>
                <p className="text-xs text-charcoal/65 dark:text-dark-warmwhite/65">
                  {hasResult
                    ? (locationData.formattedAddress || locationData.region)
                    : (hasInspected ? 'User-selected point on Google Maps' : 'Click anywhere on the map or analyze an image above to pinpoint location.')}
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
