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
  Route,
  Car,
  Footprints,
  Bike,
  Clock,
  LocateFixed,
  Loader2,
  AlertCircle,
  X,
  Star,
  Phone,
  Search,
  Building2
} from 'lucide-react'
import { computeRoute, loadGoogleMapsSdk, fetchGoogleLocationContents } from '../services/api'

const INDIA_BOUNDS = {
  south: 6.5,
  west: 68.0,
  north: 37.2,
  east: 97.5
}
const INDIA_CENTER = { lat: 22.5937, lng: 78.9629 }

const TRAVEL_MODES = [
  { id: 'DRIVE', label: 'Drive', icon: Car },
  { id: 'TWO_WHEELER', label: '2-Wheeler', icon: Navigation },
  { id: 'WALK', label: 'Walk', icon: Footprints },
  { id: 'BICYCLE', label: 'Cycle', icon: Bike }
]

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
  } else if (variant === 'origin') {
    fillColor = isDark ? '#60A5FA' : '#2563EB'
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

const PLACE_EXPLORER_CATEGORIES = [
  { id: 'all', label: 'All Highlights' },
  { id: 'landmarks', label: 'Landmarks & Temples' },
  { id: 'markets', label: 'Markets & Shops' },
  { id: 'civic', label: 'Transit & Civic' },
  { id: 'nearby', label: 'Nearby Spots' }
]

export default function MapExplorer({ locationData, darkMode, onSelectPlace }) {
  const mapContainerRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const infoWindowRef = useRef(null)
  const markerRef = useRef(null)
  const inspectMarkerRef = useRef(null)
  const circleRef = useRef(null)
  const routeCasingRef = useRef(null)
  const routeLineRef = useRef(null)
  const originMarkerRef = useRef(null)

  const [mapReady, setMapReady] = useState(false)
  const [mapLoadError, setMapLoadError] = useState(null)
  const [mapStyle, setMapStyle] = useState('roadmap') // 'roadmap' | 'satellite'
  const [copied, setCopied] = useState(false)
  const [inspectedCoords, setInspectedCoords] = useState(null)

  // Google Routes API state
  const [originCoords, setOriginCoords] = useState(null)
  const [isPickingOrigin, setIsPickingOrigin] = useState(false)
  const [travelMode, setTravelMode] = useState('DRIVE')
  const [routeLoading, setRouteLoading] = useState(false)
  const [routeError, setRouteError] = useState(null)
  const [routeInfo, setRouteInfo] = useState(null)

  // Google Location Contents & Area Explorer state
  const [explorerArea, setExplorerArea] = useState('Gadag, Karnataka')
  const [explorerQuery, setExplorerQuery] = useState('')
  const [explorerCategory, setExplorerCategory] = useState('all')
  const [explorerLoading, setExplorerLoading] = useState(false)
  const [explorerError, setExplorerError] = useState('')
  const [explorerData, setExplorerData] = useState({ areaOverview: null, places: [] })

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

  // Refs synced with latest state for map click listener
  const isPickingOriginRef = useRef(isPickingOrigin)
  const darkModeRef = useRef(darkMode)
  const activeDestRef = useRef({ latitude: activeLat, longitude: activeLng, hasTarget: hasActiveTarget })
  const travelModeRef = useRef(travelMode)

  useEffect(() => { isPickingOriginRef.current = isPickingOrigin }, [isPickingOrigin])
  useEffect(() => { darkModeRef.current = darkMode }, [darkMode])
  useEffect(() => {
    activeDestRef.current = { latitude: activeLat, longitude: activeLng, hasTarget: hasActiveTarget }
  }, [activeLat, activeLng, hasActiveTarget])
  useEffect(() => { travelModeRef.current = travelMode }, [travelMode])

  const openLocationInGoogleMaps = (latArg, lngArg) => {
    if (latArg === undefined && lngArg === undefined && hasResult && locationData?.googlePlaceDetails?.googleMapsUri) {
      window.open(locationData.googlePlaceDetails.googleMapsUri, '_blank', 'noopener,noreferrer')
      return
    }
    const lat = latArg !== undefined ? Number(latArg) : activeLat
    const lng = lngArg !== undefined ? Number(lngArg) : activeLng
    if (!isValidLatLng(lat, lng)) {
      setRouteError('Valid latitude and longitude coordinates are required to open Google Maps.')
      return
    }
    window.open(buildGoogleMapsSearchUrl(lat, lng), '_blank', 'noopener,noreferrer')
  }

  const loadAreaLocationContents = async (areaOverride, categoryOverride, searchOverride, latOverride, lngOverride) => {
    const targetArea = String(areaOverride !== undefined ? areaOverride : explorerArea).trim()
    const targetCategory = categoryOverride !== undefined ? categoryOverride : explorerCategory
    const targetSearch = String(searchOverride !== undefined ? searchOverride : explorerQuery).trim()
    const targetLat = latOverride !== undefined ? latOverride : (hasResult ? parsedTargetLat : null)
    const targetLng = lngOverride !== undefined ? lngOverride : (hasResult ? parsedTargetLng : null)

    if (!targetArea && (targetLat === null || targetLng === null)) return

    setExplorerLoading(true)
    setExplorerError('')
    const res = await fetchGoogleLocationContents({
      areaQuery: targetArea,
      searchQuery: targetSearch,
      latitude: targetLat,
      longitude: targetLng,
      category: targetCategory
    })
    setExplorerLoading(false)

    if (!res.success && res.error) {
      setExplorerError(res.error)
    }
    setExplorerData({
      areaOverview: res.areaOverview || null,
      places: res.places || []
    })
  }

  // Sync area explorer when locationData updates, or load Gadag, Karnataka initially
  useEffect(() => {
    const cityLabel = [locationData?.city || locationData?.cityFilter, locationData?.state]
      .filter(Boolean)
      .join(', ')
    const nextArea = cityLabel || 'Gadag, Karnataka'
    setExplorerArea(nextArea)
    setExplorerQuery('')
    loadAreaLocationContents(
      nextArea,
      explorerCategory,
      '',
      hasResult ? parsedTargetLat : null,
      hasResult ? parsedTargetLng : null
    )
  }, [locationData?.city, locationData?.cityFilter, locationData?.state, hasResult, parsedTargetLat, parsedTargetLng])

  const handlePlotGooglePlace = (placeItem) => {
    if (!placeItem || typeof placeItem.latitude !== 'number' || typeof placeItem.longitude !== 'number') return
    const lat = Number(placeItem.latitude.toFixed(6))
    const lng = Number(placeItem.longitude.toFixed(6))
    const finalCity = placeItem.city || explorerArea.split(',')[0].trim()
    const finalState = placeItem.state || ''
    const finalCountry = placeItem.country || 'India'
    const region = [finalCity, finalState, finalCountry].filter(Boolean).join(', ')
    const title = placeItem.placeName || 'Google Place'
    const displayTitle = finalCity && !title.toLowerCase().includes(finalCity.toLowerCase())
      ? `${title}, ${finalCity}`
      : title

    const placeReport = {
      success: true,
      status: 'identified',
      source: 'GOOGLE_PLACES_EXPLORER',
      sourceType: 'GOOGLE_PLACES',
      locationName: displayTitle,
      landmark: title,
      city: finalCity,
      state: finalState,
      country: finalCountry,
      formattedAddress: placeItem.formattedAddress || region,
      region,
      coordinates: {
        latitude: lat,
        longitude: lng,
        altitude: null
      },
      withinIndia: true,
      geographicClassification: 'Within India Geographic Bounds',
      placeValidated: true,
      placeVerifiedByGoogle: true,
      validationProvider: placeItem.provider || 'Google Places (New) API',
      googlePlaceDetails: placeItem.googlePlaceDetails || null,
      confidenceScore: 93,
      verified: false,
      isEstimate: false,
      matchPrecision: 'exact_place',
      verificationStatus: 'AI_ESTIMATE_VALIDATED_PLACE',
      resultReason: `Selected verified Google Place '${title}' (${placeItem.formattedAddress || region}).`,
      verificationFacts: [
        `Provider: ${placeItem.provider || 'Google Places (New) API'} (Geographically Verified)`,
        `Coordinates: ${lat.toFixed(5)}°, ${lng.toFixed(5)}°`,
        placeItem.formattedAddress ? `Address: ${placeItem.formattedAddress}` : ''
      ].filter(Boolean),
      aiVisualClues: placeItem.googlePlaceDetails?.editorialSummary
        ? [placeItem.googlePlaceDetails.editorialSummary]
        : [],
      detectionMethod: 'Google Places (New) Area Explorer'
    }

    if (typeof onSelectPlace === 'function') {
      onSelectPlace(placeReport)
    } else if (mapInstanceRef.current) {
      mapInstanceRef.current.panTo({ lat, lng })
      mapInstanceRef.current.setZoom(16)
    }
  }

  const clearRouteLayers = () => {
    if (routeCasingRef.current) {
      routeCasingRef.current.setMap(null)
      routeCasingRef.current = null
    }
    if (routeLineRef.current) {
      routeLineRef.current.setMap(null)
      routeLineRef.current = null
    }
    if (originMarkerRef.current) {
      originMarkerRef.current.setMap(null)
      originMarkerRef.current = null
    }
  }

  const handleClearRoute = () => {
    clearRouteLayers()
    setRouteInfo(null)
    setRouteError(null)
    setIsPickingOrigin(false)
  }

  const executeRouteCalculation = async (originPoint, destinationPoint, modeToUse) => {
    if (!originPoint || !destinationPoint) return
    const oLat = Number(originPoint.latitude)
    const oLng = Number(originPoint.longitude)
    const dLat = Number(destinationPoint.latitude)
    const dLng = Number(destinationPoint.longitude)

    if (!isValidLatLng(oLat, oLng) || !isValidLatLng(dLat, dLng)) {
      setRouteError('Invalid origin or destination coordinates.')
      return
    }

    if (Math.abs(oLat - dLat) < 1e-6 && Math.abs(oLng - dLng) < 1e-6) {
      setRouteError('Origin and destination coordinates are identical. Pick a different starting point.')
      return
    }

    setRouteLoading(true)
    setRouteError(null)

    const res = await computeRoute(
      { latitude: oLat, longitude: oLng },
      { latitude: dLat, longitude: dLng },
      modeToUse
    )
    setRouteLoading(false)

    if (!res.success) {
      setRouteInfo(null)
      clearRouteLayers()
      setRouteError(res.message || 'Unable to compute route.')
      return
    }

    setRouteInfo(res)
  }

  const handleCalculateRoute = (overrideMode) => {
    const modeToUse = typeof overrideMode === 'string' ? overrideMode : travelMode
    setRouteError(null)

    if (!hasActiveTarget) {
      setRouteError('Analyze an image or click a destination on the map before calculating a route.')
      return
    }

    const destination = { latitude: activeLat, longitude: activeLng }
    if (!isValidLatLng(destination.latitude, destination.longitude)) {
      setRouteError('Destination coordinates are invalid.')
      return
    }

    if (originCoords) {
      executeRouteCalculation(originCoords, destination, modeToUse)
      return
    }

    if (!navigator.geolocation) {
      setRouteError('Browser geolocation is unavailable. Click "Pick Start on Map" to choose a starting point.')
      return
    }

    setRouteLoading(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const currentOrigin = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          source: 'gps'
        }
        setOriginCoords(currentOrigin)
        executeRouteCalculation(currentOrigin, destination, modeToUse)
      },
      () => {
        setRouteLoading(false)
        setRouteError('Location permission denied or unavailable. Click "Pick Start on Map" to choose an origin point.')
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 180000 }
    )
  }

  const handleTravelModeChange = (newMode) => {
    setTravelMode(newMode)
    if (routeInfo && originCoords && hasActiveTarget) {
      executeRouteCalculation(originCoords, { latitude: activeLat, longitude: activeLng }, newMode)
    }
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

          if (isPickingOriginRef.current) {
            const pickedOrigin = {
              latitude: clickedLat,
              longitude: clickedLng,
              source: 'map'
            }
            setOriginCoords(pickedOrigin)
            setIsPickingOrigin(false)
            if (activeDestRef.current.hasTarget) {
              executeRouteCalculation(pickedOrigin, activeDestRef.current, travelModeRef.current)
            } else {
              setRouteError('Origin saved. Analyze an image or click a destination on the map to compute a route.')
            }
            return
          }

          setInspectedCoords({
            latitude: clickedLat,
            longitude: clickedLng
          })
          clearRouteLayers()
          setRouteInfo(null)
          setRouteError(null)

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
      clearRouteLayers()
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

  // Render decoded Google Routes API polyline + origin marker on Google Map
  useEffect(() => {
    const map = mapInstanceRef.current
    const gmaps = window.google?.maps
    if (!map || !gmaps || !mapReady) return

    clearRouteLayers()

    if (!routeInfo || !routeInfo.path || routeInfo.path.length === 0) return

    const pathCoords = routeInfo.path
      .map(([lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }))
      .filter((pt) => isValidLatLng(pt.lat, pt.lng))

    if (pathCoords.length === 0) return

    const casingColor = darkMode ? '#1D1F1B' : '#FFFFFF'
    const routeColor = mapStyle === 'satellite'
      ? '#34D399'
      : (darkMode ? '#A2B49A' : '#2563EB')

    const casing = new gmaps.Polyline({
      path: pathCoords,
      geodesic: true,
      strokeColor: casingColor,
      strokeOpacity: 0.85,
      strokeWeight: 9,
      zIndex: 10
    })
    casing.setMap(map)

    const line = new gmaps.Polyline({
      path: pathCoords,
      geodesic: true,
      strokeColor: routeColor,
      strokeOpacity: 0.96,
      strokeWeight: 5,
      zIndex: 11
    })
    line.setMap(map)

    routeCasingRef.current = casing
    routeLineRef.current = line

    const bounds = new gmaps.LatLngBounds()
    pathCoords.forEach((pt) => bounds.extend(pt))

    if (routeInfo.origin && isValidLatLng(Number(routeInfo.origin.latitude), Number(routeInfo.origin.longitude))) {
      const oLat = Number(routeInfo.origin.latitude)
      const oLng = Number(routeInfo.origin.longitude)
      const oPos = { lat: oLat, lng: oLng }
      bounds.extend(oPos)

      const oMarker = new gmaps.Marker({
        position: oPos,
        map,
        title: `Route Origin (${oLat.toFixed(5)}°, ${oLng.toFixed(5)}°)`,
        icon: createMarkerIcon(gmaps, darkMode, 'origin'),
        zIndex: 12
      })

      oMarker.addListener('click', () => {
        if (infoWindowRef.current) {
          infoWindowRef.current.setContent(`
            <div style="font-family: inherit; padding: 4px; color: #252722;">
              <b style="font-size: 13px; display: block; margin-bottom: 2px;">Route Origin</b>
              <span style="font-size: 11px; color: #555; font-family: monospace;">${oLat.toFixed(5)}°, ${oLng.toFixed(5)}°</span>
            </div>
          `)
          infoWindowRef.current.open({ anchor: oMarker, map })
        }
      })

      originMarkerRef.current = oMarker
    }

    map.fitBounds(bounds, 55)
  }, [routeInfo, darkMode, mapStyle, mapReady])

  // Update Target Marker, Accuracy Circle & Pan when locationData changes
  useEffect(() => {
    const map = mapInstanceRef.current
    const gmaps = window.google?.maps
    if (!map || !gmaps || !mapReady) return

    clearRouteLayers()
    setInspectedCoords(null)
    setRouteInfo(null)
    setRouteError(null)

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

      const mapsUrl = buildGoogleMapsSearchUrl(lat, lng)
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

  // Refresh marker/circle theme styling on darkMode change without clearing active route or zoom
  useEffect(() => {
    const gmaps = window.google?.maps
    if (!gmaps || !mapReady) return
    if (markerRef.current) markerRef.current.setIcon(createMarkerIcon(gmaps, darkMode, 'target'))
    if (inspectMarkerRef.current) inspectMarkerRef.current.setIcon(createMarkerIcon(gmaps, darkMode, 'inspect'))
    if (originMarkerRef.current) originMarkerRef.current.setIcon(createMarkerIcon(gmaps, darkMode, 'origin'))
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

    if (routeLineRef.current && routeInfo?.path?.length) {
      const bounds = new gmaps.LatLngBounds()
      routeInfo.path.forEach(([lat, lng]) => {
        if (isValidLatLng(Number(lat), Number(lng))) {
          bounds.extend({ lat: Number(lat), lng: Number(lng) })
        }
      })
      map.fitBounds(bounds, 55)
      return
    }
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

  const getDirectionsOSM = () => {
    if (!hasActiveTarget || !isValidLatLng(activeLat, activeLng)) return
    window.open(
      `https://www.openstreetmap.org/?mlat=${activeLat}&mlon=${activeLng}#map=16/${activeLat}/${activeLng}`,
      '_blank',
      'noopener,noreferrer'
    )
  }

  return (
    <section id="map-explorer" className="py-16 md:py-24 bg-cream/30 dark:bg-dark-graphite/30 border-t border-softgrey/60 dark:border-dark-border relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-cream dark:bg-dark-graphite border border-softgrey dark:border-dark-border text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
              <span>GOOGLE MAPS & ROUTES ENGINE</span>
            </div>
            <h2 className="text-3xl sm:text-4xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
              Interactive Map Explorer
            </h2>
            <p className="text-sm sm:text-base text-charcoal/70 dark:text-dark-warmwhite/70">
              Visualize identified locations on Google Maps, click the pin to verify coordinates in Google Maps, and compute real-world routes.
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

            {/* Top-Left HUD: Pick Origin Prompt, Route Telemetry Summary, or Interactive Helper */}
            {isPickingOrigin ? (
              <div className="absolute top-4 left-4 z-20 max-w-xs p-3.5 rounded-2xl bg-blue-600 text-white shadow-warm-lg border border-blue-400/50 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-bold font-mono uppercase">
                    <LocateFixed className="w-4 h-4 animate-pulse" />
                    <span>Select Route Origin</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsPickingOrigin(false)}
                    className="p-1 rounded-lg hover:bg-white/20 transition-colors"
                    title="Cancel"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-[11px] text-white/90">
                  Click anywhere on the Google Map to set your starting point and draw the route.
                </p>
              </div>
            ) : routeInfo ? (
              <div className="absolute top-4 left-4 z-20 p-3.5 rounded-2xl bg-white/95 dark:bg-dark-graphite/95 backdrop-blur-md border border-sage/50 dark:border-dark-sage/40 shadow-warm-lg flex items-center gap-4">
                <div className="w-9 h-9 rounded-xl bg-sage/15 dark:bg-dark-sage/20 text-sage dark:text-dark-sage flex items-center justify-center shrink-0">
                  <Route className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] font-mono uppercase font-bold text-sage dark:text-dark-sage">
                    {routeInfo.provider || 'Google Routes API'} ({routeInfo.travelMode})
                  </div>
                  <div className="text-sm font-extrabold text-charcoal dark:text-dark-warmwhite flex items-center gap-2">
                    <span>{routeInfo.distanceText}</span>
                    <span className="text-charcoal/30 dark:text-dark-warmwhite/30">•</span>
                    <span>{routeInfo.durationText}</span>
                  </div>
                  {routeInfo.description && (
                    <div className="text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65 truncate max-w-[210px]">
                      via {routeInfo.description}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleClearRoute}
                  className="p-1.5 rounded-lg text-charcoal/50 dark:text-dark-warmwhite/50 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                  title="Clear Route"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (!hasResult && !hasInspected && mapReady && (
              <div className="absolute top-4 left-4 z-20 max-w-xs p-3.5 rounded-2xl bg-white/95 dark:bg-dark-charcoal/95 backdrop-blur-md border border-softgrey dark:border-dark-border shadow-warm-md">
                <div className="flex items-center gap-2 text-xs font-bold font-mono text-charcoal dark:text-dark-warmwhite uppercase mb-1">
                  <MapPin className="w-3.5 h-3.5 text-sage" />
                  <span>Google Maps Ready</span>
                </div>
                <p className="text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70">
                  Upload an image in the module above or click anywhere on the map to inspect coordinates and routes.
                </p>
              </div>
            ))}

          </div>

          {/* LOCATION DETAILS & ACTION PANEL (RIGHT 4 COLUMNS) */}
          <div className="lg:col-span-4 flex flex-col justify-between space-y-6">

            <div className="rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border p-6 shadow-warm-md space-y-5">

              {/* Header Title */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-sage dark:text-dark-sage block">
                    Geographical Dossier
                  </span>
                  {hasResult && (
                    <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${locationData.verified
                        ? 'bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30'
                        : (isCityFallback
                            ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30')
                      }`}>
                      {locationData.verified
                        ? 'Verified EXIF GPS'
                        : (isGoogleValidated ? 'Google-Verified Match' : 'OSM Boundary Estimate (Unverified)')}
                    </span>
                  )}
                </div>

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
              {hasResult && (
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

                  {((locationData.verificationFacts && locationData.verificationFacts.length > 0) || locationData.resultReason) && (
                    <div className="p-2.5 rounded-xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/60 dark:border-dark-border text-[11px] text-charcoal/80 dark:text-dark-warmwhite/80 leading-relaxed space-y-0.5">
                      <span className="font-semibold text-sage dark:text-dark-sage block">
                        {locationData.verified || isGoogleValidated ? 'Verification Facts:' : 'Lookup Evidence:'}
                      </span>
                      {(locationData.verificationFacts?.length > 0 ? locationData.verificationFacts : [locationData.resultReason]).slice(0, 2).map((line, i) => (
                        <div key={i}>• {line}</div>
                      ))}
                    </div>
                  )}

                  {(locationData.aiVisualClues?.length > 0 || locationData.visualClues?.length > 0) && (
                    <div className="p-2.5 rounded-xl bg-ivory/70 dark:bg-dark-charcoal/40 border border-softgrey/50 dark:border-dark-border text-[11px] text-charcoal/75 dark:text-dark-warmwhite/75 leading-relaxed space-y-0.5">
                      <span className="font-semibold text-charcoal dark:text-dark-warmwhite block">AI Visual Clues:</span>
                      {(locationData.aiVisualClues || locationData.visualClues).slice(0, 2).map((clue, i) => (
                        <div key={i}>• {clue}</div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-2 pt-2 border-t border-softgrey/60 dark:border-dark-border text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-charcoal/60 dark:text-dark-warmwhite/60">Detection Method:</span>
                      <span className="font-medium text-charcoal dark:text-dark-warmwhite text-right max-w-[190px] truncate">
                        {locationData.detectionMethod || 'AI Vision Feature Recognition'}
                      </span>
                    </div>
                    {locationData.country && (
                      <div className="flex justify-between">
                        <span className="text-charcoal/60 dark:text-dark-warmwhite/60">Territory / Country:</span>
                        <span className="font-medium text-charcoal dark:text-dark-warmwhite">{locationData.country}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Google Routes API In-Map Route Computation */}
              <div className="p-4 rounded-2xl bg-ivory/80 dark:bg-dark-charcoal/70 border border-softgrey/80 dark:border-dark-border space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase font-bold text-charcoal/70 dark:text-dark-warmwhite/70 flex items-center gap-1.5">
                    <Route className="w-3.5 h-3.5 text-sage" />
                    <span>Live Route Planner</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRouteError(null)
                      setIsPickingOrigin(!isPickingOrigin)
                    }}
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-md transition-colors ${
                      isPickingOrigin
                        ? 'bg-blue-600 text-white'
                        : 'text-sage dark:text-dark-sage hover:bg-sage/10'
                    }`}
                  >
                    {isPickingOrigin ? 'Click Map...' : 'Pick Start on Map'}
                  </button>
                </div>

                {/* Travel Mode Pills */}
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-white dark:bg-dark-graphite border border-softgrey/70 dark:border-dark-border">
                  {TRAVEL_MODES.map((m) => {
                    const ModeIcon = m.icon
                    const active = travelMode === m.id
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={routeLoading}
                        onClick={() => handleTravelModeChange(m.id)}
                        className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[10px] font-semibold transition-all disabled:opacity-60 ${
                          active
                            ? 'bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-xs'
                            : 'text-charcoal/70 dark:text-dark-warmwhite/70 hover:bg-cream dark:hover:bg-dark-charcoal'
                        }`}
                      >
                        <ModeIcon className="w-3.5 h-3.5 mb-0.5" />
                        <span>{m.label}</span>
                      </button>
                    )
                  })}
                </div>

                {/* Origin Status Hint */}
                {originCoords && (
                  <div className="flex items-center justify-between text-[11px] font-mono text-charcoal/60 dark:text-dark-warmwhite/60">
                    <span>
                      Origin: {originCoords.latitude.toFixed(3)}°, {originCoords.longitude.toFixed(3)}°
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOriginCoords(null)
                        handleClearRoute()
                      }}
                      className="text-red-500 hover:underline"
                    >
                      Reset
                    </button>
                  </div>
                )}

                {/* Route Distance & Duration Readout */}
                {routeInfo && (
                  <div className="space-y-2 pt-1">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="p-2.5 rounded-xl bg-white dark:bg-dark-graphite border border-sage/30 dark:border-dark-sage/30">
                        <span className="text-[10px] font-mono uppercase text-charcoal/50 dark:text-dark-warmwhite/50 block">
                          Distance
                        </span>
                        <span className="text-base font-extrabold text-charcoal dark:text-dark-warmwhite">
                          {routeInfo.distanceText}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-white dark:bg-dark-graphite border border-sage/30 dark:border-dark-sage/30">
                        <span className="text-[10px] font-mono uppercase text-charcoal/50 dark:text-dark-warmwhite/50 flex items-center gap-1">
                          <Clock className="w-3 h-3 text-sage" />
                          <span>Duration</span>
                        </span>
                        <span className="text-base font-extrabold text-charcoal dark:text-dark-warmwhite">
                          {routeInfo.durationText}
                        </span>
                      </div>
                    </div>
                    {routeInfo.description && (
                      <div className="px-3 py-1.5 rounded-lg bg-white/80 dark:bg-dark-graphite/80 border border-softgrey/60 dark:border-dark-border text-[11px] text-charcoal/75 dark:text-dark-warmwhite/75 flex items-center justify-between gap-2">
                        <span className="font-mono uppercase text-[10px] text-charcoal/50 dark:text-dark-warmwhite/50 shrink-0">Corridor:</span>
                        <span className="font-medium truncate">{routeInfo.description}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Route Error Alert */}
                {routeError && (
                  <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="leading-snug">{routeError}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setRouteError(null)
                          setIsPickingOrigin(true)
                        }}
                        className="font-bold underline text-[11px]"
                      >
                        Pick origin point directly on map →
                      </button>
                    </div>
                  </div>
                )}

                {/* Primary Calculate Route Button */}
                <button
                  type="button"
                  disabled={routeLoading}
                  onClick={() => handleCalculateRoute()}
                  className="w-full py-3 px-4 rounded-xl font-bold text-sm bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:shadow-warm-md hover:-translate-y-0.5 active:translate-y-0 transition-all flex items-center justify-center gap-2 disabled:opacity-65 disabled:pointer-events-none"
                >
                  {routeLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Calculating Route...</span>
                    </>
                  ) : (
                    <>
                      <Route className="w-4 h-4" />
                      <span>{routeInfo ? 'Recalculate Route' : 'Show Route on Map'}</span>
                    </>
                  )}
                </button>
              </div>

              {/* External Coordinate Links */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!hasActiveTarget}
                  onClick={() => openLocationInGoogleMaps()}
                  className="py-2.5 px-3 rounded-xl font-semibold text-xs border border-softgrey dark:border-dark-border bg-cream/60 dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:pointer-events-none"
                  title={hasActiveTarget ? buildGoogleMapsSearchUrl(activeLat, activeLng) : 'Analyze an image or select a point first'}
                >
                  <Navigation className="w-3.5 h-3.5 text-sage" />
                  <span>Google Maps</span>
                  <ExternalLink className="w-3 h-3 opacity-60" />
                </button>

                <button
                  type="button"
                  disabled={!hasActiveTarget}
                  onClick={getDirectionsOSM}
                  className="py-2.5 px-3 rounded-xl font-semibold text-xs border border-softgrey dark:border-dark-border bg-cream/60 dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:pointer-events-none"
                  title={hasActiveTarget ? 'Open coordinates in OpenStreetMap' : 'Analyze an image or select a point first'}
                >
                  <Globe2 className="w-3.5 h-3.5 text-olive" />
                  <span>OpenStreetMap</span>
                </button>
              </div>

            </div>

            {/* Quick Tips Box */}
            <div className="p-4 rounded-2xl bg-cream/40 dark:bg-dark-charcoal/40 border border-softgrey/60 dark:border-dark-border text-xs text-charcoal/70 dark:text-dark-warmwhite/70 space-y-1">
              <span className="font-semibold text-charcoal dark:text-dark-warmwhite block">Map Controls:</span>
              <span>Click any identified marker to open that exact coordinate in Google Maps, or click anywhere on the map to inspect coordinates or set a route start point.</span>
            </div>

          </div>

        </div>

        {/* Google Location Contents & Area Explorer */}
        <div className="mt-10 rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border p-6 sm:p-8 shadow-warm-md space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-sage/10 dark:bg-dark-sage/15 text-[10px] font-mono font-bold uppercase tracking-wider text-sage dark:text-dark-sage">
                <Building2 className="w-3 h-3" />
                <span>Google Places Location Contents</span>
              </div>
              <h3 className="text-xl sm:text-2xl font-extrabold text-charcoal dark:text-dark-warmwhite">
                Explore Google Location Contents: {explorerArea || 'India'}
              </h3>
              <p className="text-xs sm:text-sm text-charcoal/70 dark:text-dark-warmwhite/70">
                Browse verified Google Places details, summaries, ratings, opening hours, and landmarks in Gadag or any Indian city.
              </p>
            </div>

            {/* Area & Place Search Bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault()
                loadAreaLocationContents(explorerArea, explorerCategory, explorerQuery)
              }}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full lg:w-auto"
            >
              <input
                type="text"
                value={explorerArea}
                onChange={(e) => setExplorerArea(e.target.value)}
                placeholder="City / Area (e.g. Gadag, Karnataka)"
                className="px-3.5 py-2.5 rounded-xl text-xs sm:text-sm bg-cream/60 dark:bg-dark-charcoal border border-softgrey dark:border-dark-border text-charcoal dark:text-dark-warmwhite focus:outline-none focus:ring-2 focus:ring-sage/50 sm:w-48"
              />
              <input
                type="text"
                value={explorerQuery}
                onChange={(e) => setExplorerQuery(e.target.value)}
                placeholder="Search place (e.g. Gadag Mart, Temple)..."
                className="px-3.5 py-2.5 rounded-xl text-xs sm:text-sm bg-cream/60 dark:bg-dark-charcoal border border-softgrey dark:border-dark-border text-charcoal dark:text-dark-warmwhite focus:outline-none focus:ring-2 focus:ring-sage/50 sm:w-56"
              />
              <button
                type="submit"
                disabled={explorerLoading}
                className="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:opacity-95 transition-all inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                {explorerLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                <span>Fetch Google Info</span>
              </button>
            </form>
          </div>

          {/* Category Filter Tabs */}
          <div className="flex items-center gap-2 flex-wrap">
            {PLACE_EXPLORER_CATEGORIES.map((cat) => {
              if (cat.id === 'nearby' && !hasResult) return null
              const active = explorerCategory === cat.id && !explorerQuery
              return (
                <button
                  key={cat.id}
                  type="button"
                  disabled={explorerLoading}
                  onClick={() => {
                    setExplorerCategory(cat.id)
                    setExplorerQuery('')
                    loadAreaLocationContents(explorerArea, cat.id, '')
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all border ${
                    active
                      ? 'bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal border-sage dark:border-dark-sage shadow-xs'
                      : 'bg-cream/60 dark:bg-dark-charcoal text-charcoal/75 dark:text-dark-warmwhite/75 border-softgrey/80 dark:border-dark-border hover:bg-cream dark:hover:bg-dark-softblack'
                  }`}
                >
                  {cat.label}
                </button>
              )
            })}
          </div>

          {/* Area Overview Card */}
          {explorerData.areaOverview && (
            <div className="p-4 rounded-2xl bg-cream/60 dark:bg-dark-charcoal/60 border border-sage/35 dark:border-dark-sage/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-extrabold text-charcoal dark:text-dark-warmwhite">
                    {explorerData.areaOverview.placeName}
                  </span>
                  <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-sage/15 text-sage dark:text-dark-sage font-bold">
                    Google Area Overview
                  </span>
                </div>
                {explorerData.areaOverview.googlePlaceDetails?.editorialSummary && (
                  <p className="text-xs text-charcoal/80 dark:text-dark-warmwhite/80 leading-relaxed">
                    {explorerData.areaOverview.googlePlaceDetails.editorialSummary}
                  </p>
                )}
                {explorerData.areaOverview.formattedAddress && (
                  <p className="text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65">
                    {explorerData.areaOverview.formattedAddress} • {explorerData.areaOverview.latitude.toFixed(4)}°, {explorerData.areaOverview.longitude.toFixed(4)}°
                  </p>
                )}
              </div>
              {explorerData.areaOverview.googlePlaceDetails?.googleMapsUri && (
                <a
                  href={explorerData.areaOverview.googlePlaceDetails.googleMapsUri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border text-sage dark:text-dark-sage hover:bg-cream transition-colors shrink-0"
                >
                  <span>View Area on Google Maps</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          {/* Error Notice */}
          {explorerError && !explorerLoading && explorerData.places.length === 0 && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{explorerError}</span>
            </div>
          )}

          {/* Loading Skeleton / Results Grid */}
          {explorerLoading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-charcoal/65 dark:text-dark-warmwhite/65">
              <Loader2 className="w-6 h-6 animate-spin text-sage" />
              <span className="text-xs font-mono">Loading Google location contents for {explorerArea}...</span>
            </div>
          ) : explorerData.places.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {explorerData.places.map((item, idx) => {
                const details = item.googlePlaceDetails || {}
                return (
                  <div
                    key={details.placeId || `${item.placeName}_${idx}`}
                    className="p-4 rounded-2xl bg-cream/45 dark:bg-dark-charcoal/55 border border-softgrey/80 dark:border-dark-border flex flex-col justify-between gap-3 hover:border-sage/60 transition-colors"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="text-sm font-extrabold text-charcoal dark:text-dark-warmwhite leading-snug">
                            {item.placeName}
                          </h4>
                          <div className="flex items-center gap-1.5 flex-wrap mt-1">
                            {details.category && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-sage/15 text-sage dark:text-dark-sage font-semibold">
                                {details.category}
                              </span>
                            )}
                            {details.businessStatus === 'OPERATIONAL' && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                                Operational
                              </span>
                            )}
                          </div>
                        </div>
                        {details.rating != null && (
                          <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 dark:text-amber-400 font-mono shrink-0">
                            <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                            <span>{details.rating}</span>
                            {details.userRatingCount != null && (
                              <span className="text-[10px] font-normal text-charcoal/60 dark:text-dark-warmwhite/60">
                                ({details.userRatingCount})
                              </span>
                            )}
                          </span>
                        )}
                      </div>

                      {details.editorialSummary && (
                        <p className="text-xs text-charcoal/80 dark:text-dark-warmwhite/80 leading-relaxed line-clamp-3">
                          {details.editorialSummary}
                        </p>
                      )}

                      {item.formattedAddress && (
                        <p className="text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65 leading-snug">
                          {item.formattedAddress}
                        </p>
                      )}

                      {Array.isArray(details.openingHours) && details.openingHours.length > 0 && (
                        <div className="flex items-start gap-1.5 text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65">
                          <Clock className="w-3 h-3 text-sage shrink-0 mt-0.5" />
                          <span className="truncate">{details.openingHours[0]}</span>
                        </div>
                      )}
                    </div>

                    <div className="pt-2.5 border-t border-softgrey/60 dark:border-dark-border flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handlePlotGooglePlace(item)}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal hover:opacity-95 transition-opacity"
                      >
                        Plot on Map →
                      </button>
                      <a
                        href={details.googleMapsUri || buildGoogleMapsSearchUrl(item.latitude, item.longitude)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-sage dark:text-dark-sage hover:underline"
                      >
                        <span>Google Maps</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-charcoal/60 dark:text-dark-warmwhite/60">
              No Google Places results found for "{explorerQuery || explorerArea}". Try another search term or city.
            </div>
          )}
        </div>

      </div>
    </section>
  )
}
