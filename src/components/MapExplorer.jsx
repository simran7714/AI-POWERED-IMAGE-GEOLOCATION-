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
  Route,
  Car,
  Footprints,
  Bike,
  Clock,
  LocateFixed,
  Loader2,
  AlertCircle,
  X
} from 'lucide-react'
import { computeRoute } from '../services/api'

// Fix custom Leaflet marker icon
const createCustomMarker = (isDark = false, variant = 'target') => {
  // variant: 'target' (sage), 'inspect' (amber), 'origin' (sky/emerald-teal)
  let primaryColor = isDark ? '#A2B49A' : '#82947C'
  let ringColor = isDark ? 'rgba(162, 180, 154, 0.35)' : 'rgba(130, 148, 124, 0.35)'

  if (variant === 'inspect' || variant === true) {
    primaryColor = isDark ? '#E5A962' : '#D97706'
    ringColor = 'rgba(217, 119, 6, 0.35)'
  } else if (variant === 'origin') {
    primaryColor = isDark ? '#60A5FA' : '#2563EB'
    ringColor = 'rgba(37, 99, 235, 0.30)'
  }

  return L.divIcon({
    className: 'custom-leaflet-marker',
    html: `
      <div style="
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 40px;
        height: 40px;
      ">
        <div style="
          position: absolute;
          width: 38px;
          height: 38px;
          border-radius: 50%;
          background-color: ${ringColor};
          animation: ping-slow 2s infinite ease-out;
        "></div>
        <div style="
          width: 28px;
          height: 28px;
          border-radius: 50%;
          background-color: ${primaryColor};
          border: 3px solid ${isDark ? '#1D1F1B' : '#FFFFFF'};
          box-shadow: 0 4px 12px rgba(0,0,0,0.35);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 2;
        ">
          <div style="width: 8px; height: 8px; border-radius: 50%; background-color: white;"></div>
        </div>
      </div>
    `,
    iconSize: [40, 40],
    iconAnchor: [20, 20]
  })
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

const INDIA_BOUNDS = [
  [6.5, 68.0],
  [37.2, 97.5]
]
const INDIA_CENTER = [22.8, 79.5]

const TRAVEL_MODES = [
  { id: 'DRIVE', label: 'Drive', icon: Car },
  { id: 'TWO_WHEELER', label: '2-Wheeler', icon: Navigation },
  { id: 'WALK', label: 'Walk', icon: Footprints },
  { id: 'BICYCLE', label: 'Cycle', icon: Bike }
]

export default function MapExplorer({ locationData, darkMode }) {
  const mapContainerRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const markerRef = useRef(null)
  const inspectMarkerRef = useRef(null)
  const circleRef = useRef(null)
  const tileLayerRef = useRef(null)
  const labelsLayerRef = useRef(null)
  const routeCasingRef = useRef(null)
  const routeLineRef = useRef(null)
  const originMarkerRef = useRef(null)

  const [mapStyle, setMapStyle] = useState('osm') // 'osm', 'satellite'
  const [copied, setCopied] = useState(false)
  const [inspectedCoords, setInspectedCoords] = useState(null)

  // Google Routes API state
  const [originCoords, setOriginCoords] = useState(null)
  const [isPickingOrigin, setIsPickingOrigin] = useState(false)
  const [travelMode, setTravelMode] = useState('DRIVE')
  const [routeLoading, setRouteLoading] = useState(false)
  const [routeError, setRouteError] = useState(null)
  const [routeInfo, setRouteInfo] = useState(null)

  const hasResult = Boolean(locationData && locationData.coordinates && !isNaN(locationData.coordinates.latitude))

  // Determine current active coordinates
  const activeLat = hasResult
    ? locationData.coordinates.latitude
    : (inspectedCoords ? inspectedCoords.latitude : 22.5937)

  const activeLng = hasResult
    ? locationData.coordinates.longitude
    : (inspectedCoords ? inspectedCoords.longitude : 78.9629)

  // Refs synced with latest state for map click handler
  const isPickingOriginRef = useRef(isPickingOrigin)
  const darkModeRef = useRef(darkMode)
  const activeDestRef = useRef({ latitude: activeLat, longitude: activeLng })
  const travelModeRef = useRef(travelMode)

  useEffect(() => { isPickingOriginRef.current = isPickingOrigin }, [isPickingOrigin])
  useEffect(() => { darkModeRef.current = darkMode }, [darkMode])
  useEffect(() => { activeDestRef.current = { latitude: activeLat, longitude: activeLng } }, [activeLat, activeLng])
  useEffect(() => { travelModeRef.current = travelMode }, [travelMode])

  const clearRouteLayers = () => {
    const map = mapInstanceRef.current
    if (!map) return
    if (routeCasingRef.current) {
      map.removeLayer(routeCasingRef.current)
      routeCasingRef.current = null
    }
    if (routeLineRef.current) {
      map.removeLayer(routeLineRef.current)
      routeLineRef.current = null
    }
    if (originMarkerRef.current) {
      map.removeLayer(originMarkerRef.current)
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
    setRouteLoading(true)
    setRouteError(null)

    const res = await computeRoute(originPoint, destinationPoint, modeToUse)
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
    const destination = { latitude: activeLat, longitude: activeLng }
    setRouteError(null)

    if (originCoords) {
      executeRouteCalculation(originCoords, destination, modeToUse)
      return
    }

    if (!navigator.geolocation) {
      setRouteError('Browser geolocation is unavailable. Pick a starting point directly on the map below.')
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
    if (routeInfo && originCoords) {
      executeRouteCalculation(originCoords, { latitude: activeLat, longitude: activeLng }, newMode)
    }
  }

  // Helper to switch map tile layers cleanly between OpenStreetMap and Satellite Imagery
  const setLayerForStyle = (map, style) => {
    if (!map) return

    // Remove existing layers cleanly
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current)
      tileLayerRef.current = null
    }
    if (labelsLayerRef.current) {
      map.removeLayer(labelsLayerRef.current)
      labelsLayerRef.current = null
    }

    if (style === 'satellite') {
      // 1. Esri World Imagery (High-Resolution Satellite)
      tileLayerRef.current = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          maxNativeZoom: 18,
          attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
        }
      ).addTo(map)

      // 2. High-precision borders and place names overlay
      labelsLayerRef.current = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          maxNativeZoom: 18,
          pane: 'overlayPane'
        }
      ).addTo(map)
    } else {
      // OpenStreetMap Standard Cartography
      tileLayerRef.current = L.tileLayer(
        'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        {
          maxZoom: 19,
          subdomains: ['a', 'b', 'c'],
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors'
        }
      ).addTo(map)
    }

    map.invalidateSize()
  }

  // Initialize Map
  useEffect(() => {
    if (!mapContainerRef.current) return

    if (!mapInstanceRef.current) {
      const initialLat = hasResult ? activeLat : INDIA_CENTER[0]
      const initialLng = hasResult ? activeLng : INDIA_CENTER[1]
      const initialZoom = hasResult ? 14 : 5

      const map = L.map(mapContainerRef.current, {
        center: [initialLat, initialLng],
        zoom: initialZoom,
        minZoom: 2,
        maxZoom: 19,
        zoomControl: false,
        attributionControl: false
      })

      // Attach initial layer
      setLayerForStyle(map, mapStyle)

      if (!hasResult) {
        map.fitBounds(INDIA_BOUNDS, { padding: [20, 20] })
      }

      // Interactive Click to Inspect Coordinates or Pick Route Origin
      map.on('click', (e) => {
        const clickedLat = e.latlng.lat
        const clickedLng = e.latlng.lng

        if (isPickingOriginRef.current) {
          const pickedOrigin = {
            latitude: clickedLat,
            longitude: clickedLng,
            source: 'map'
          }
          setOriginCoords(pickedOrigin)
          setIsPickingOrigin(false)
          executeRouteCalculation(pickedOrigin, activeDestRef.current, travelModeRef.current)
          return
        }

        setInspectedCoords({
          latitude: clickedLat,
          longitude: clickedLng
        })
        clearRouteLayers()
        setRouteInfo(null)
        setRouteError(null)

        // Remove old inspect marker if present
        if (inspectMarkerRef.current) {
          map.removeLayer(inspectMarkerRef.current)
        }

        // Add interactive inspect marker
        const inspectMarker = L.marker([clickedLat, clickedLng], {
          icon: createCustomMarker(darkModeRef.current, 'inspect')
        }).addTo(map)

        inspectMarker.bindPopup(`
          <div style="font-family: inherit; padding: 4px; color: #252722;">
            <b style="font-size: 13px; display: block; margin-bottom: 2px;">Selected Coordinate</b>
            <span style="font-size: 11px; color: #555; font-family: monospace;">${clickedLat.toFixed(6)}°, ${clickedLng.toFixed(6)}°</span>
          </div>
        `).openPopup()

        inspectMarkerRef.current = inspectMarker
      })

      // Fix Leaflet tile loading inside dynamic flex/grid layouts
      const forceInvalidate = () => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize()
        }
      }
      setTimeout(forceInvalidate, 100)
      setTimeout(forceInvalidate, 400)
      setTimeout(forceInvalidate, 1000)

      mapInstanceRef.current = map
    }

    // Resize observer for responsive layout changes
    let resizeObserver = null
    if (window.ResizeObserver && mapContainerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.invalidateSize()
        }
      })
      resizeObserver.observe(mapContainerRef.current)
    }

    const handleWindowResize = () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.invalidateSize()
      }
    }
    window.addEventListener('resize', handleWindowResize)

    return () => {
      window.removeEventListener('resize', handleWindowResize)
      if (resizeObserver) resizeObserver.disconnect()
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove()
        mapInstanceRef.current = null
      }
    }
  }, [])

  // Update map tiles when mapStyle changes (OpenStreetMap vs Satellite Imagery)
  useEffect(() => {
    if (!mapInstanceRef.current) return
    setLayerForStyle(mapInstanceRef.current, mapStyle)
  }, [mapStyle])

  // Render decoded Google Routes API polyline + origin marker on the map
  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map) return

    clearRouteLayers()

    if (!routeInfo || !routeInfo.path || routeInfo.path.length === 0) return

    const casingColor = darkMode ? '#1D1F1B' : '#FFFFFF'
    const routeColor = mapStyle === 'satellite'
      ? '#34D399'
      : (darkMode ? '#A2B49A' : '#4E7A5B')

    const casing = L.polyline(routeInfo.path, {
      color: casingColor,
      weight: 9,
      opacity: 0.75,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map)

    const line = L.polyline(routeInfo.path, {
      color: routeColor,
      weight: 5,
      opacity: 0.96,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map)

    routeCasingRef.current = casing
    routeLineRef.current = line

    if (routeInfo.origin) {
      const oMarker = L.marker([routeInfo.origin.latitude, routeInfo.origin.longitude], {
        icon: createCustomMarker(darkMode, 'origin')
      }).addTo(map)

      oMarker.bindPopup(`
        <div style="font-family: inherit; padding: 4px; color: #252722;">
          <b style="font-size: 13px; display: block; margin-bottom: 2px;">Route Origin</b>
          <span style="font-size: 11px; color: #555; font-family: monospace;">${routeInfo.origin.latitude.toFixed(5)}°, ${routeInfo.origin.longitude.toFixed(5)}°</span>
        </div>
      `)
      originMarkerRef.current = oMarker
    }

    try {
      const bounds = line.getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [55, 55], maxZoom: 15 })
      }
    } catch (err) {
      console.warn('Could not fit route bounds:', err)
    }
  }, [routeInfo, darkMode, mapStyle])

  // Update Marker, Accuracy Radius & Pan when locationData changes
  useEffect(() => {
    if (!mapInstanceRef.current) return

    const map = mapInstanceRef.current
    map.invalidateSize()
    clearRouteLayers()
    setRouteInfo(null)
    setRouteError(null)

    if (hasResult) {
      const lat = locationData.coordinates.latitude
      const lng = locationData.coordinates.longitude

      // Clear any temporary inspect marker
      if (inspectMarkerRef.current) {
        map.removeLayer(inspectMarkerRef.current)
        inspectMarkerRef.current = null
      }

      // Remove existing result marker & circle
      if (markerRef.current) map.removeLayer(markerRef.current)
      if (circleRef.current) map.removeLayer(circleRef.current)

      // Fly to coordinates
      map.flyTo([lat, lng], 14, { duration: 1.5 })

      // Add custom marker
      const marker = L.marker([lat, lng], {
        icon: createCustomMarker(darkMode, 'target')
      }).addTo(map)

      marker.bindPopup(`
        <div style="font-family: inherit; padding: 4px; color: #252722;">
          <b style="font-size: 14px; display: block; margin-bottom: 4px;">${locationData.locationName}</b>
          <span style="font-size: 11px; color: #666; font-family: monospace;">${lat.toFixed(6)}°, ${lng.toFixed(6)}°</span>
          ${locationData.region ? `<div style="font-size: 11px; color: #444; margin-top: 4px;">${locationData.region}</div>` : ''}
        </div>
      `).openPopup()

      // Add accuracy circle
      const circle = L.circle([lat, lng], {
        radius: locationData.verified ? 200 : 600,
        color: darkMode ? '#A2B49A' : '#82947C',
        fillColor: darkMode ? '#A2B49A' : '#82947C',
        fillOpacity: 0.15,
        weight: 1.5,
        dashArray: '4 4'
      }).addTo(map)

      markerRef.current = marker
      circleRef.current = circle
    } else {
      // Result cleared (new image or removed image)
      if (markerRef.current) {
        map.removeLayer(markerRef.current)
        markerRef.current = null
      }
      if (circleRef.current) {
        map.removeLayer(circleRef.current)
        circleRef.current = null
      }
    }
  }, [locationData, hasResult, darkMode])

  const handleCopyCoords = () => {
    const text = `${activeLat.toFixed(6)}, ${activeLng.toFixed(6)}`
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2200)
  }

  const handleRecenter = () => {
    if (!mapInstanceRef.current) return
    mapInstanceRef.current.invalidateSize()
    if (routeLineRef.current) {
      const bounds = routeLineRef.current.getBounds()
      if (bounds.isValid()) {
        mapInstanceRef.current.fitBounds(bounds, { padding: [55, 55] })
        return
      }
    }
    if (hasResult) {
      mapInstanceRef.current.flyTo([activeLat, activeLng], 14)
    } else if (inspectedCoords) {
      mapInstanceRef.current.flyTo([inspectedCoords.latitude, inspectedCoords.longitude], 12)
    } else {
      mapInstanceRef.current.fitBounds(INDIA_BOUNDS, { padding: [20, 20] })
    }
  }

  const getDirectionsGoogle = () => {
    const originParam = originCoords
      ? `&origin=${originCoords.latitude},${originCoords.longitude}`
      : ''
    window.open(
      `https://www.google.com/maps/dir/?api=1${originParam}&destination=${activeLat},${activeLng}`,
      '_blank'
    )
  }

  const getDirectionsOSM = () => {
    window.open(`https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=%3B${activeLat}%2C${activeLng}`, '_blank')
  }

  return (
    <section id="map-explorer" className="py-16 md:py-24 bg-cream/30 dark:bg-dark-graphite/30 border-t border-softgrey/60 dark:border-dark-border relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sage/10 dark:bg-dark-sage/15 border border-sage/20 dark:border-dark-sage/30 text-sage dark:text-dark-sage text-xs font-semibold uppercase tracking-wider mb-2">
              Geospatial Cartography & GIS
            </div>
            <h2 className="text-3xl sm:text-4xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
              Interactive Map Explorer
            </h2>
            <p className="text-sm sm:text-base text-charcoal/70 dark:text-dark-warmwhite/70 mt-1">
              Visualize identified locations, click anywhere to inspect real-world coordinates, and launch navigation routing.
            </p>
          </div>

          {/* Map Layer Mode Selector: OpenStreetMap and Satellite Imagery only */}
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-sm self-start">
            <button
              onClick={() => setMapStyle('osm')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-all ${mapStyle === 'osm'
                ? 'bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal font-bold shadow-xs'
                : 'text-charcoal/70 dark:text-dark-warmwhite/70 hover:bg-cream dark:hover:bg-dark-charcoal'
                }`}
            >
              <Globe2 className="w-3.5 h-3.5" />
              <span>OpenStreetMap</span>
            </button>
            <button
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

            {/* Leaflet Map DOM Element */}
            <div
              ref={mapContainerRef}
              className="w-full h-full min-h-[480px] lg:min-h-[580px]"
              style={{ zIndex: 1 }}
            />

            {/* Top-Right HUD Controls */}
            <div className="absolute top-4 right-4 z-20 flex flex-col gap-2">
              <button
                onClick={() => mapInstanceRef.current?.zoomIn()}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center font-bold text-lg hover:bg-cream transition-colors"
                title="Zoom In"
              >
                +
              </button>
              <button
                onClick={() => mapInstanceRef.current?.zoomOut()}
                className="w-9 h-9 rounded-xl bg-white/95 dark:bg-dark-graphite/95 text-charcoal dark:text-dark-warmwhite border border-softgrey dark:border-dark-border shadow-warm-sm flex items-center justify-center font-bold text-lg hover:bg-cream transition-colors"
                title="Zoom Out"
              >
                -
              </button>
              <button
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
                {hasResult ? ' (Identified Location)' : (inspectedCoords ? ' (Clicked Point)' : ' (Map Center)')}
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
                  Click anywhere on the map to set your starting point and draw the route.
                </p>
              </div>
            ) : routeInfo ? (
              <div className="absolute top-4 left-4 z-20 p-3.5 rounded-2xl bg-white/95 dark:bg-dark-graphite/95 backdrop-blur-md border border-sage/50 dark:border-dark-sage/40 shadow-warm-lg flex items-center gap-4">
                <div className="w-9 h-9 rounded-xl bg-sage/15 dark:bg-dark-sage/20 text-sage dark:text-dark-sage flex items-center justify-center shrink-0">
                  <Route className="w-5 h-5" />
                </div>
                <div className="space-y-0.5">
                  <div className="text-[10px] font-mono uppercase font-bold text-sage dark:text-dark-sage">
                    {routeInfo.travelMode} • Google Routes API
                  </div>
                  <div className="text-sm font-extrabold text-charcoal dark:text-dark-warmwhite flex items-center gap-2">
                    <span>{routeInfo.distanceText}</span>
                    <span className="text-charcoal/30 dark:text-dark-warmwhite/30">•</span>
                    <span>{routeInfo.durationText}</span>
                  </div>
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
            ) : (!hasResult && !inspectedCoords && (
              <div className="absolute top-4 left-4 z-20 max-w-xs p-3.5 rounded-2xl bg-white/95 dark:bg-dark-charcoal/95 backdrop-blur-md border border-softgrey dark:border-dark-border shadow-warm-md">
                <div className="flex items-center gap-2 text-xs font-bold font-mono text-charcoal dark:text-dark-warmwhite uppercase mb-1">
                  <MapPin className="w-3.5 h-3.5 text-sage" />
                  <span>Interactive Map Ready</span>
                </div>
                <p className="text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70">
                  Upload an image in the module above or click anywhere on this map to inspect coordinates and routes.
                </p>
              </div>
            ))}

          </div>

          {/* LOCATION DETAILS & ACTION PANEL (RIGHT 4 COLUMNS) */}
          <div className="lg:col-span-4 flex flex-col justify-between space-y-6">

            <div className="rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border p-6 shadow-warm-md space-y-5">

              {/* Header Title */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-sage dark:text-dark-sage block">
                    Geographical Dossier
                  </span>
                  {hasResult && (
                    <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border ${locationData.verified
                        ? 'bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30'
                      }`}>
                      {locationData.verified ? 'Exact GPS Metadata' : 'AI Estimated Location'}
                    </span>
                  )}
                </div>

                <h3 className="text-xl sm:text-2xl font-extrabold text-charcoal dark:text-dark-warmwhite">
                  {hasResult
                    ? locationData.locationName
                    : (inspectedCoords ? 'Selected Map Coordinate' : 'Target Unspecified (Interactive Map)')}
                </h3>
                <p className="text-xs text-charcoal/65 dark:text-dark-warmwhite/65">
                  {hasResult
                    ? (locationData.region || locationData.formattedAddress)
                    : (inspectedCoords ? 'User-selected point on interactive cartographic layer' : 'Click anywhere on the map or analyze an image above to pinpoint location.')}
                </p>
              </div>

              {/* Coordinates Card */}
              <div className="p-4 rounded-2xl bg-cream/70 dark:bg-dark-charcoal/70 border border-softgrey/80 dark:border-dark-border space-y-3">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-charcoal/50 dark:text-dark-warmwhite/50 uppercase font-semibold">WGS-84 Coordinates</span>
                  <button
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

                {hasResult && locationData.coordinates?.altitude && (
                  <div className="pt-2 border-t border-softgrey/40 dark:border-dark-border text-xs flex justify-between text-charcoal/70 dark:text-dark-warmwhite/70">
                    <span>Elevation Datum:</span>
                    <span className="font-mono font-semibold">{Math.round(locationData.coordinates.altitude)} meters ASL</span>
                  </div>
                )}
              </div>

              {/* Details & Confidence Indicator (if result present) */}
              {hasResult && (
                <div className="space-y-4">
                  <div>
                    <div className="flex justify-between text-xs mb-1.5">
                      <span className="text-charcoal/70 dark:text-dark-warmwhite/70 font-medium">Confidence Index</span>
                      <span className="font-mono font-bold text-sage dark:text-dark-sage">{locationData.confidenceScore || 92}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-softgrey dark:bg-dark-charcoal overflow-hidden">
                      <div
                        className="h-full bg-sage dark:bg-dark-sage rounded-full transition-all duration-500"
                        style={{ width: `${locationData.confidenceScore || 92}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-softgrey/60 dark:border-dark-border text-xs">
                    <div className="flex justify-between">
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
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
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

              {/* External Routing Links (Preserved) */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={getDirectionsGoogle}
                  className="py-2.5 px-3 rounded-xl font-semibold text-xs border border-softgrey dark:border-dark-border bg-cream/60 dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors flex items-center justify-center gap-1.5"
                >
                  <Navigation className="w-3.5 h-3.5 text-sage" />
                  <span>Google Maps</span>
                  <ExternalLink className="w-3 h-3 opacity-60" />
                </button>

                <button
                  type="button"
                  onClick={getDirectionsOSM}
                  className="py-2.5 px-3 rounded-xl font-semibold text-xs border border-softgrey dark:border-dark-border bg-cream/60 dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors flex items-center justify-center gap-1.5"
                >
                  <Globe2 className="w-3.5 h-3.5 text-olive" />
                  <span>OpenStreetMap</span>
                </button>
              </div>

            </div>

            {/* Quick Tips Box */}
            <div className="p-4 rounded-2xl bg-cream/40 dark:bg-dark-charcoal/40 border border-softgrey/60 dark:border-dark-border text-xs text-charcoal/70 dark:text-dark-warmwhite/70 space-y-1">
              <span className="font-semibold text-charcoal dark:text-dark-warmwhite block">Cartographic Controls:</span>
              <p>
                Toggle between OpenStreetMap and Satellite Imagery. Click anywhere to inspect coordinates or compute live Google Routes paths.
              </p>
            </div>

          </div>

        </div>

      </div>
    </section>
  )
}
