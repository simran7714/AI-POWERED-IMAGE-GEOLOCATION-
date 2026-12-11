import React, { useState, useRef, useEffect } from 'react'
import { 
  UploadCloud, 
  Image as ImageIcon, 
  Trash2, 
  Sparkles, 
  AlertCircle, 
  CheckCircle2, 
  FileText, 
  Maximize2, 
  HardDrive, 
  Cpu, 
  Server, 
  RefreshCw,
  Camera,
  Layers,
  MapPin,
  Compass,
  Navigation,
  LocateFixed,
  ArrowUpRight,
  Globe2,
  Search,
  X,
  Star,
  Clock,
  Phone,
  ExternalLink
} from 'lucide-react'
import AnalysisProgress from './AnalysisProgress'
import { analyzeImageLocation, validateCandidatePlace } from '../services/api'
import { saveAnalysisToHistory, createImageThumbnail } from '../services/storage'

// Geodesic direct distance using Haversine formula (km & miles)
function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null
  const R = 6371 // Earth mean radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLon = (lon2 - lon1) * Math.PI / 180
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  const km = R * c
  const miles = km * 0.621371
  return {
    km: km < 10 ? km.toFixed(2) : Math.round(km).toLocaleString(),
    miles: miles < 10 ? miles.toFixed(2) : Math.round(miles).toLocaleString(),
    rawKm: km
  }
}

// Initial compass bearing angle (0-360) from (lat1, lon1) to (lat2, lon2)
function calculateCompassBearing(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null
  const φ1 = lat1 * Math.PI / 180
  const φ2 = lat2 * Math.PI / 180
  const Δλ = (lon2 - lon1) * Math.PI / 180

  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  const θ = Math.atan2(y, x)
  const bearing = (θ * 180 / Math.PI + 360) % 360
  const rounded = Math.round(bearing)

  const cardinals = [
    'N', 'NNE', 'NE', 'ENE', 
    'E', 'ESE', 'SE', 'SSE', 
    'S', 'SSW', 'SW', 'WSW', 
    'W', 'WNW', 'NW', 'NNW'
  ]
  const cardinalIndex = Math.round(rounded / 22.5) % 16

  return {
    degrees: rounded,
    cardinal: cardinals[cardinalIndex],
    label: `${rounded}° ${cardinals[cardinalIndex]}`
  }
}

const MAX_FILE_SIZE_MB = 15
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024
const ACCEPTED_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']

export default function ImageAnalysis({ 
  onAnalysisComplete, 
  backendStatus,
  selectedHistoryItem,
  autoAdvanceSeconds = null,
  onCancelAutoAdvance
}) {
  const [file, setFile] = useState(null)
  const [imagePreview, setImagePreview] = useState(null)
  const [imageDimensions, setImageDimensions] = useState(null)
  const [isDragging, setIsDragging] = useState(false)
  const [errorMsg, setErrorMsg] = useState(null)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [currentStage, setCurrentStage] = useState(1)
  const [stageInfo, setStageInfo] = useState(null)
  const [demoMode, setDemoMode] = useState(false)
  const [analysisReport, setAnalysisReport] = useState(null)

  // Current user GPS coordinates for bearing and distance calculation
  const [userCoords, setUserCoords] = useState(null)
  const [geoStatus, setGeoStatus] = useState('idle')
  const [validatingAltIdx, setValidatingAltIdx] = useState(null)
  const [altErrorMsg, setAltErrorMsg] = useState(null)
  const [cityQuery, setCityQuery] = useState('')
  const [selectedCityCandidateIdx, setSelectedCityCandidateIdx] = useState(0)

  const handleSelectCityCandidate = (cand, idx) => {
    if (!cand || cand.latitude == null || cand.longitude == null) return
    const lat = Number(Number(cand.latitude).toFixed(6))
    const lng = Number(Number(cand.longitude).toFixed(6))
    const finalCity = cand.city || analysisReport?.cityFilter || ''
    const finalState = cand.state || analysisReport?.state || ''
    const finalCountry = cand.country || analysisReport?.country || 'India'
    const cNorm = finalCountry.toLowerCase().trim()
    const withinIndia = lat >= 6.4 && lat <= 37.6 && lng >= 68.0 && lng <= 97.5 && (!cNorm || ['india', 'in', 'bharat', 'republic of india'].includes(cNorm))
    if (!withinIndia) {
      setAltErrorMsg('Only verified locations within India are supported.')
      return
    }
    const region = [finalCity, finalState, finalCountry].filter(Boolean).join(', ')
    const placeName = cand.name || cand.landmark || 'Selected Candidate'
    const displayName = finalCity && !placeName.toLowerCase().includes(finalCity.toLowerCase())
      ? `${placeName}, ${finalCity}`
      : placeName
    const providerName = cand.provider || analysisReport?.validationProvider || 'Geocoding'
    const isGoogleCand = Boolean(cand.googleVerified || String(providerName).includes('Google'))

    setSelectedCityCandidateIdx(idx)
    const updatedReport = {
      ...analysisReport,
      success: true,
      status: 'identified',
      locationName: displayName,
      landmark: placeName,
      city: finalCity,
      state: finalState,
      country: finalCountry,
      formattedAddress: cand.address || region,
      region,
      coordinates: {
        latitude: lat,
        longitude: lng,
        altitude: null
      },
      withinIndia,
      geographicClassification: withinIndia ? 'Within India Geographic Bounds' : 'Outside India Geographic Bounds',
      verified: false,
      isEstimate: true,
      placeValidated: isGoogleCand,
      placeVerifiedByGoogle: isGoogleCand,
      validationProvider: providerName,
      googlePlaceDetails: cand.googlePlaceDetails || null,
      confidenceScore: cand.confidence ?? analysisReport?.confidenceScore ?? null,
      verificationStatus: isGoogleCand
        ? 'AI_ESTIMATE_VALIDATED_PLACE'
        : 'AI_ESTIMATE_OSM_MATCH',
      resultReason: cand.evidence || analysisReport?.resultReason || '',
      verificationFacts: [
        `Provider: ${providerName}${isGoogleCand ? ' (Geographically Verified)' : ' (Coordinate Lookup — Unverified by Google Places)'}`,
        `Boundary Check: Passed within ${finalCity || 'target area'} (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
        cand.evidence || ''
      ].filter(Boolean),
      detectionMethod: `Gemini Vision AI + ${providerName}`
    }
    setAnalysisReport(updatedReport)
    onAnalysisComplete(updatedReport)
  }

  const handleSelectAlternativeCandidate = async (alt, idx) => {
    if (analysisReport?.cityFilter) return
    setValidatingAltIdx(idx)
    setAltErrorMsg(null)
    const validated = await validateCandidatePlace(alt, analysisReport?.cityFilter || '')
    setValidatingAltIdx(null)

    if (!validated.success) {
      setAltErrorMsg(validated.message || 'Could not verify coordinates for that candidate.')
      return
    }

    const updatedReport = {
      ...validated,
      visibleText: analysisReport?.visibleText || [],
      aiVisualClues: analysisReport?.aiVisualClues || analysisReport?.visualClues || [],
      visualClues: analysisReport?.aiVisualClues || analysisReport?.visualClues || [],
      alternativeMatches: analysisReport?.alternativeMatches || []
    }
    setAnalysisReport(updatedReport)
    onAnalysisComplete(updatedReport)
  }

  const detectUserLocation = () => {
    if (!navigator.geolocation) {
      setGeoStatus('unsupported')
      return
    }
    setGeoStatus('locating')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserCoords({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude
        })
        setGeoStatus('ready')
      },
      (err) => {
        console.warn('Geolocation access error:', err.message)
        setGeoStatus('denied')
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 300000 }
    )
  }

  useEffect(() => {
    detectUserLocation()
  }, [])

  const fileInputRef = useRef(null)
  const persistentThumbnailRef = useRef(null)
  const analysisRunIdRef = useRef(0)
  const activeAbortRef = useRef(null)

  // Listen for historical item selection from History modal without clobbering active Blob files
  useEffect(() => {
    if (!selectedHistoryItem) return
    setAnalysisReport(selectedHistoryItem)
    setCityQuery(selectedHistoryItem.cityFilter || '')
    setErrorMsg(null)

    const itemMetaName = selectedHistoryItem?.metadata?.fileName || selectedHistoryItem?.metadata?.filename || selectedHistoryItem?.imageName
    const isSameActiveLiveFile = file instanceof Blob && (!selectedHistoryItem?.imageName || itemMetaName === file.name)
    if (isSameActiveLiveFile) return

    if (selectedHistoryItem.imagePreview) {
      setImagePreview(selectedHistoryItem.imagePreview)
      const img = new Image()
      img.onload = () => setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight })
      img.src = selectedHistoryItem.imagePreview
    }
    const parsedSizeBytes = (() => {
      const m = String(selectedHistoryItem.imageSize || '').match(/([\d.]+)\s*KB/i)
      return m ? Math.round(parseFloat(m[1]) * 1024) : 0
    })()
    setFile({
      name: selectedHistoryItem.imageName || 'Historical Photograph',
      size: parsedSizeBytes
    })
  }, [selectedHistoryItem])

  // Clean up object URL when component unmounts or image changes
  useEffect(() => {
    return () => {
      if (imagePreview && imagePreview.startsWith('blob:')) {
        URL.revokeObjectURL(imagePreview)
      }
    }
  }, [imagePreview])

  const validateAndSetFile = (selectedFile) => {
    if (!selectedFile) return

    onCancelAutoAdvance?.()
    if (activeAbortRef.current) {
      activeAbortRef.current.abort()
      activeAbortRef.current = null
    }
    setErrorMsg(null)
    setAltErrorMsg(null)

    const validMime = ACCEPTED_TYPES.includes(selectedFile.type)
    const validExt = /\.(jpe?g|png|webp|jfif)$/i.test(selectedFile.name || '')
    if (!validMime && !validExt) {
      setErrorMsg(`Invalid file type "${selectedFile.type || selectedFile.name}". Please upload JPG, PNG, or WEBP.`)
      return
    }

    // Validate size
    if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
      setErrorMsg(`File size (${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB) exceeds the maximum limit of ${MAX_FILE_SIZE_MB} MB.`)
      return
    }

    analysisRunIdRef.current += 1
    setIsAnalyzing(false)
    setAnalysisReport(null)
    setSelectedCityCandidateIdx(0)
    setImageDimensions(null)
    onAnalysisComplete(null)

    if (imagePreview && imagePreview.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreview)
    }

    // Create object URL preview
    const previewUrl = URL.createObjectURL(selectedFile)
    setFile(selectedFile)
    setImagePreview(previewUrl)

    // Generate persistent base64 thumbnail for history storage
    persistentThumbnailRef.current = createImageThumbnail(selectedFile)

    // Calculate natural image dimensions
    const img = new Image()
    img.src = previewUrl
    img.onload = () => {
      setImageDimensions({ width: img.naturalWidth, height: img.naturalHeight })
      selectedFile.width = img.naturalWidth
      selectedFile.height = img.naturalHeight
    }
  }

  const handleDragOver = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(true)
  }

  const handleDragLeave = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
  }

  const handleDrop = (e) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      validateAndSetFile(e.dataTransfer.files[0])
    }
  }

  const handleFileInputChange = (e) => {
    if (e.target.files && e.target.files.length > 0) {
      validateAndSetFile(e.target.files[0])
    }
    e.target.value = ''
  }

  const handleRemoveImage = () => {
    analysisRunIdRef.current += 1
    if (activeAbortRef.current) {
      activeAbortRef.current.abort()
      activeAbortRef.current = null
    }
    setIsAnalyzing(false)
    if (imagePreview && imagePreview.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreview)
    }
    setFile(null)
    setImagePreview(null)
    setImageDimensions(null)
    setErrorMsg(null)
    setAnalysisReport(null)
    setCityQuery('')
    setSelectedCityCandidateIdx(0)
    onCancelAutoAdvance?.()
    onAnalysisComplete(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const runAnalysis = async (cityOverride = '') => {
    if (!file) {
      setErrorMsg('Please select or drag an image first.')
      return
    }

    const activeCity = String(cityOverride || '').trim()
    let uploadFile = file
    if (!(uploadFile instanceof Blob) && typeof imagePreview === 'string' && imagePreview.startsWith('data:')) {
      try {
        const res = await fetch(imagePreview)
        const blob = await res.blob()
        uploadFile = new File([blob], file.name || 'history-image.jpg', { type: blob.type || 'image/jpeg' })
      } catch (convErr) {
        console.warn('Could not convert history preview image for analysis:', convErr)
      }
    }
    if (!(uploadFile instanceof Blob)) {
      setErrorMsg('Please upload or replace an original image file to analyze.')
      return
    }

    if (activeAbortRef.current) {
      activeAbortRef.current.abort()
    }
    const abortController = new AbortController()
    activeAbortRef.current = abortController

    const runId = ++analysisRunIdRef.current
    onCancelAutoAdvance?.()
    setIsAnalyzing(true)
    setErrorMsg(null)
    setAltErrorMsg(null)
    setAnalysisReport(null)
    setSelectedCityCandidateIdx(0)
    setCurrentStage(1)

    try {
      const result = await analyzeImageLocation(
        uploadFile,
        (info) => {
          if (analysisRunIdRef.current !== runId) return
          setCurrentStage(info.stage)
          setStageInfo(info)
        },
        activeCity ? { city: activeCity, signal: abortController.signal } : { signal: abortController.signal }
      )

      if (analysisRunIdRef.current !== runId || result?.aborted) return

      // If successful with verified coordinates (never save unresolved/no-match items)
      if (result.success && result.coordinates) {
        setAnalysisReport(result)

        let persistentThumbnail = null
        try {
          if (persistentThumbnailRef.current) {
            persistentThumbnail = await persistentThumbnailRef.current
          }
        } catch (e) {
          console.warn('Persistent thumbnail generation error:', e)
        }

        if (analysisRunIdRef.current !== runId) return

        saveAnalysisToHistory({
          imageName: uploadFile.name,
          imageSize: `${(uploadFile.size / 1024).toFixed(1)} KB`,
          imagePreview: persistentThumbnail || imagePreview,
          locationName: result.locationName,
          landmark: result.landmark,
          city: result.city,
          state: result.state,
          country: result.country,
          region: result.region,
          formattedAddress: result.formattedAddress,
          coordinates: result.coordinates,
          withinIndia: result.withinIndia,
          verified: result.verified,
          sourceType: result.sourceType,
          confidenceScore: result.confidenceScore,
          detectionMethod: result.detectionMethod,
          cityFilter: activeCity || result.cityFilter || '',
          visualClues: result.aiVisualClues || result.visualClues,
          alternativeMatches: activeCity ? [] : result.alternativeMatches
        })
        onAnalysisComplete(result)
      } else {
        setAnalysisReport(result)
        onAnalysisComplete(null)
        const noMatchErrors = new Set([
          'NO_CITY_MATCH',
          'INSUFFICIENT_VERIFICATION',
          'LOCATION_UNCERTAIN',
          'BOUNDS_VALIDATION_MISMATCH',
          'LOCATION_NOT_FOUND',
          'COORDINATES_UNVERIFIED',
          'OUTSIDE_INDIA_NOT_SUPPORTED'
        ])
        if (result.error && !result.requires_key && !result.isNoMatch && !noMatchErrors.has(result.error)) {
          setErrorMsg(result.message || `Analysis failed: ${result.error}`)
        }
      }
    } catch (err) {
      if (analysisRunIdRef.current !== runId) return
      console.error('Analysis failed:', err)
      setErrorMsg(`Analysis error: ${err.message || 'Unknown network error'}`)
    } finally {
      if (analysisRunIdRef.current === runId) {
        setIsAnalyzing(false)
      }
    }
  }

  const handleStartAnalysis = () => {
    runAnalysis(cityQuery.trim())
  }

  const handleCitySearch = () => {
    runAnalysis(cityQuery.trim())
  }

  const handleClearCity = () => {
    setCityQuery('')
    setErrorMsg(null)
  }

  const formatFileSize = (bytes) => {
    if (!bytes) return '0 B'
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }

  return (
    <section id="image-analysis" className="py-16 md:py-24 relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Section Heading & Subtitle */}
        <div className="text-center max-w-3xl mx-auto mb-12 space-y-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sage/10 dark:bg-dark-sage/15 border border-sage/20 dark:border-dark-sage/30 text-sage dark:text-dark-sage text-xs font-semibold uppercase tracking-wider">
            Primary Identification Module
          </div>
          <h2 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
            Find the Location of Your Image
          </h2>
          <p className="text-base sm:text-lg text-charcoal/70 dark:text-dark-warmwhite/70">
            Upload a photograph of any place to analyze its visual features and discover its possible real-world location.
          </p>
        </div>

        {/* Error notification banner if any */}
        {errorMsg && (
          <div className="max-w-4xl mx-auto mb-6 p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-400 flex items-center gap-3">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <p className="text-sm font-medium">{errorMsg}</p>
          </div>
        )}

        <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          
          {/* UPLOAD & PREVIEW AREA (LEFT 7 COLUMNS) */}
          <div className="lg:col-span-7 space-y-6 relative">
            {/* Persistent visually-hidden file input so Replace Image and initial upload trigger reliably */}
            <input
              id="geolocate-image-upload"
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              className="sr-only"
              onClick={(e) => {
                e.target.value = ''
              }}
              onChange={handleFileInputChange}
            />

            {/* If NO file uploaded yet: Show large drag-and-drop upload area */}
            {!file ? (
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`relative flex flex-col items-center justify-center p-8 sm:p-14 rounded-3xl border-2 border-dashed transition-all duration-300 cursor-pointer text-center group ${
                  isDragging
                    ? 'border-sage dark:border-dark-sage bg-sage/10 dark:bg-dark-sage/10 scale-[1.01]'
                    : 'border-softgrey hover:border-sage dark:border-dark-border dark:hover:border-dark-sage bg-white/80 dark:bg-dark-graphite/60 hover:bg-cream/50 dark:hover:bg-dark-graphite'
                } shadow-warm-sm hover:shadow-warm-md`}
              >

                {/* Upload Image Icon */}
                <div className="w-20 h-20 rounded-2xl bg-cream dark:bg-dark-charcoal border border-softgrey dark:border-dark-border flex items-center justify-center text-sage dark:text-dark-sage mb-6 group-hover:scale-110 group-hover:bg-sage/20 transition-all shadow-xs">
                  <UploadCloud className="w-10 h-10" />
                </div>

                <div className="space-y-2 max-w-sm">
                  <h3 className="text-xl font-bold text-charcoal dark:text-dark-warmwhite">
                    Drag and drop your image here
                  </h3>
                  <p className="text-sm text-charcoal/60 dark:text-dark-warmwhite/60">
                    or <span className="text-sage dark:text-dark-sage font-semibold underline underline-offset-2">browse files</span> from your computer or mobile device
                  </p>
                </div>

                {/* Requirements Pills */}
                <div className="mt-8 flex flex-wrap items-center justify-center gap-2 text-xs font-mono text-charcoal/60 dark:text-dark-warmwhite/60">
                  <span className="px-2.5 py-1 rounded-md bg-cream dark:bg-dark-charcoal border border-softgrey/60 dark:border-dark-border">
                    JPG, JPEG, PNG, WEBP
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-cream dark:bg-dark-charcoal border border-softgrey/60 dark:border-dark-border">
                    Max size: {MAX_FILE_SIZE_MB} MB
                  </span>
                </div>

                {/* Explicit Browse Button */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    fileInputRef.current?.click()
                  }}
                  className="mt-6 px-6 py-2.5 rounded-xl text-sm font-semibold bg-sage/15 dark:bg-dark-sage/20 text-charcoal dark:text-dark-warmwhite border border-sage/30 dark:border-dark-sage/30 group-hover:bg-sage group-hover:text-white dark:group-hover:bg-dark-sage dark:group-hover:text-dark-charcoal transition-all"
                >
                  Browse Device
                </button>
              </div>
            ) : (
              /* If FILE IS UPLOADED: Show Image Preview */
              <div className="rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border p-6 shadow-warm-md space-y-6">
                
                {/* Header bar */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ImageIcon className="w-5 h-5 text-sage dark:text-dark-sage" />
                    <span className="text-sm font-bold text-charcoal dark:text-dark-warmwhite uppercase tracking-wider font-mono">
                      Image Preview & Metadata
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    disabled={isAnalyzing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-500/10 border border-transparent hover:border-red-500/20 transition-colors disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove Image</span>
                  </button>
                </div>

                {/* Actual Uploaded Image Preview Frame */}
                <div className="relative rounded-2xl overflow-hidden bg-dark-softblack/5 dark:bg-black/40 border border-softgrey/60 dark:border-dark-border flex items-center justify-center min-h-[300px] max-h-[460px]">
                  <img
                    src={imagePreview}
                    alt={file.name}
                    className="w-full h-full object-contain max-h-[460px]"
                  />
                  {isAnalyzing && (
                    <div className="absolute inset-0 bg-dark-softblack/40 backdrop-blur-xs flex items-center justify-center">
                      <div className="px-4 py-2.5 rounded-xl bg-white/90 dark:bg-dark-charcoal/90 border border-softgrey dark:border-dark-border shadow-warm-lg flex items-center gap-2.5">
                        <div className="w-4 h-4 rounded-full border-2 border-sage border-t-transparent animate-spin" />
                        <span className="text-xs font-mono font-bold text-charcoal dark:text-dark-warmwhite">
                          ANALYZING IMAGE FEATURES...
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Metadata Details Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/70 dark:border-dark-border/80 text-xs">
                  <div>
                    <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">Filename</span>
                    <span className="font-semibold text-charcoal dark:text-dark-warmwhite truncate block" title={file.name}>
                      {file.name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">File Size</span>
                    <span className="font-semibold font-mono text-charcoal dark:text-dark-warmwhite">
                      {formatFileSize(file.size)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">Resolution</span>
                    <span className="font-semibold font-mono text-charcoal dark:text-dark-warmwhite">
                      {imageDimensions ? `${imageDimensions.width} × ${imageDimensions.height} px` : 'Reading...'}
                    </span>
                  </div>
                </div>

                {/* City Search & Action Bar (Replaced Analyze Location) */}
                <div className="p-4 rounded-2xl bg-cream/70 dark:bg-dark-charcoal/70 border border-softgrey/80 dark:border-dark-border space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="city-search-input" className="text-xs font-mono font-bold uppercase tracking-wider text-charcoal/75 dark:text-dark-warmwhite/75 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-sage dark:text-dark-sage" />
                      <span>City / Area</span>
                    </label>
                    {cityQuery && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-sage/15 text-sage dark:text-dark-sage font-semibold">
                        Constraint: {cityQuery}
                      </span>
                    )}
                  </div>

                  <div className="relative">
                    <input
                      id="city-search-input"
                      type="text"
                      value={cityQuery}
                      disabled={isAnalyzing}
                      onFocus={() => onCancelAutoAdvance?.()}
                      onChange={(e) => {
                        onCancelAutoAdvance?.()
                        setCityQuery(e.target.value)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleCitySearch()
                        }
                      }}
                      placeholder="Enter a city to narrow down the location..."
                      className="w-full py-3 pl-3.5 pr-9 rounded-xl text-sm bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border text-charcoal dark:text-dark-warmwhite placeholder:text-charcoal/45 dark:placeholder:text-dark-warmwhite/45 focus:outline-none focus:ring-2 focus:ring-sage/50 dark:focus:ring-dark-sage/50 disabled:opacity-60"
                    />
                    {cityQuery && (
                      <button
                        type="button"
                        onClick={handleClearCity}
                        disabled={isAnalyzing}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-charcoal/50 hover:text-charcoal dark:text-dark-warmwhite/50 dark:hover:text-dark-warmwhite"
                        title="Clear selected city"
                        aria-label="Clear city"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleCitySearch}
                      disabled={isAnalyzing}
                      className="w-full sm:flex-1 py-3.5 px-5 rounded-xl font-bold text-sm bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:shadow-warm-md hover:-translate-y-0.5 active:translate-y-0 transition-all flex items-center justify-center gap-2 disabled:opacity-60 disabled:pointer-events-none"
                    >
                      <Search className="w-4 h-4" />
                      <span>{isAnalyzing ? 'Searching Location...' : 'Search'}</span>
                    </button>

                    {cityQuery && (
                      <button
                        type="button"
                        onClick={handleClearCity}
                        disabled={isAnalyzing}
                        className="py-3.5 px-4 rounded-xl text-sm font-semibold border border-softgrey dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors"
                      >
                        Clear
                      </button>
                    )}

                    <label
                      htmlFor="geolocate-image-upload"
                      onClick={() => {
                        onCancelAutoAdvance?.()
                        if (fileInputRef.current) {
                          fileInputRef.current.value = ''
                        }
                      }}
                      title="Select a different image"
                      className="w-full sm:w-auto py-3.5 px-5 rounded-xl font-semibold text-sm border border-softgrey dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors cursor-pointer inline-flex items-center justify-center select-none"
                    >
                      Replace Image
                    </label>
                  </div>

                  <p className="text-[11px] text-charcoal/60 dark:text-dark-warmwhite/60">
                    Leave empty to search across all Indian states, union territories, cities, towns, and villages, or enter a city/town/village/district to restrict matches there.
                  </p>
                </div>

              </div>
            )}

          </div>

          {/* RIGHT 5 COLUMNS: PROGRESS & ANALYSIS STATUS */}
          <div className="lg:col-span-5 space-y-6">
            
            {/* If analyzing: Show Sequential Stages Loading Progress */}
            {isAnalyzing && (
              <AnalysisProgress currentStage={currentStage} stageInfo={stageInfo} />
            )}

            {/* If Completed with valid coordinates: Place, Angle, and Total Distance */}
            {analysisReport && analysisReport.success && analysisReport.coordinates && !isAnalyzing && (() => {
              const targetLat = analysisReport.coordinates.latitude
              const targetLng = analysisReport.coordinates.longitude
              const targetAlt = analysisReport.coordinates.altitude
              const targetPlace = analysisReport.locationName || 'Identified Place'
              const targetRegion = analysisReport.region || analysisReport.formattedAddress || [analysisReport.city, analysisReport.state, analysisReport.country].filter(Boolean).join(', ')
              const rawConfidence = analysisReport.confidenceScore !== undefined && analysisReport.confidenceScore !== null
                ? Number(analysisReport.confidenceScore)
                : (analysisReport.verified ? 99.8 : null)
              const hasValidConfidence = rawConfidence !== null && !Number.isNaN(rawConfidence)
              const isCityFallback = analysisReport.verificationStatus === 'UNVERIFIED_CITY_ESTIMATE' || analysisReport.matchPrecision === 'city_fallback'
              const isGoogleValidated = Boolean(
                !analysisReport.verified &&
                !isCityFallback &&
                (analysisReport.placeVerifiedByGoogle || analysisReport.verificationStatus === 'AI_ESTIMATE_VALIDATED_PLACE')
              )
              const confidence = hasValidConfidence
                ? (analysisReport.verified ? rawConfidence : Math.min(rawConfidence, isGoogleValidated ? 93 : 76))
                : null
              const aiCluesList = analysisReport.aiVisualClues || analysisReport.visualClues || []
              const verificationFactsList = analysisReport.verificationFacts || []

              const distanceData = userCoords ? calculateHaversineDistance(userCoords.latitude, userCoords.longitude, targetLat, targetLng) : null
              const angleData = userCoords ? calculateCompassBearing(userCoords.latitude, userCoords.longitude, targetLat, targetLng) : null

              return (
                <div className="p-6 rounded-3xl bg-white dark:bg-dark-graphite border border-sage/50 dark:border-dark-sage/40 shadow-warm-lg space-y-5 animate-in fade-in zoom-in-95 duration-200">
                  
                  {/* Header */}
                  <div className="flex items-center justify-between pb-3 border-b border-softgrey/60 dark:border-dark-border gap-2 flex-wrap">
                    <div className="flex items-center gap-2 text-sage dark:text-dark-sage">
                      <Navigation className="w-5 h-5 text-sage" />
                      <span className="font-bold text-sm uppercase tracking-wider font-mono">Location & Vector Dossier</span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {analysisReport.geographicClassification && (
                        <span className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full border ${
                          analysisReport.withinIndia
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                            : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30'
                        }`}>
                          {analysisReport.withinIndia ? 'India Bounds ✓' : 'Outside India'}
                        </span>
                      )}
                      <span className={`text-xs font-mono font-semibold px-2.5 py-0.5 rounded-full border ${
                        analysisReport.verified
                          ? 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/30'
                          : (isGoogleValidated
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                              : 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30')
                      }`}>
                        {analysisReport.verified
                          ? '✓ Verified EXIF GPS'
                          : (isGoogleValidated ? '✓ Google-Verified Match' : '~ OSM Boundary Estimate (Unverified by Google)')}
                      </span>
                    </div>
                  </div>

                  {/* Confidence Indicator Bar (shown only when evidence & verification score exist) */}
                  {confidence !== null && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                          {analysisReport.verified
                            ? 'GPS Sensor Precision'
                            : (isGoogleValidated ? 'Verified Recognition Confidence' : 'Estimate Confidence (Unverified by Google)')}
                        </span>
                        <span className="font-mono font-bold text-sage dark:text-dark-sage">
                          {confidence}%
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-softgrey dark:bg-dark-charcoal overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            confidence >= 80 ? 'bg-sage dark:bg-dark-sage' : (confidence >= 55 ? 'bg-amber-500' : 'bg-red-500')
                          }`}
                          style={{ width: `${Math.min(Math.max(confidence, 0), 100)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* 1. THE PLACE */}
                  <div className="p-4 rounded-2xl bg-cream/50 dark:bg-dark-charcoal/50 border border-softgrey/70 dark:border-dark-border space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-mono text-charcoal/50 dark:text-dark-warmwhite/50">
                      <span className="uppercase font-bold flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-sage" />
                        <span>Place</span>
                      </span>
                      <span className="text-[11px] font-mono text-sage dark:text-dark-sage">
                        {analysisReport.validationProvider || (analysisReport.verified ? 'WGS-84 Sensor' : (isCityFallback ? 'City-Level Estimate' : 'Coordinate Lookup'))}
                      </span>
                    </div>

                    <div>
                      <h3 className="text-xl sm:text-2xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
                        {targetPlace}
                      </h3>
                      {targetRegion && (
                        <p className="text-xs sm:text-sm text-charcoal/70 dark:text-dark-warmwhite/70 mt-0.5">
                          {targetRegion}
                        </p>
                      )}
                    </div>

                    {/* Google Places Location Contents */}
                    {analysisReport.googlePlaceDetails && (
                      <div className="p-3 rounded-xl bg-white/90 dark:bg-dark-graphite/80 border border-sage/35 dark:border-dark-sage/30 space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[10px] font-mono uppercase font-bold text-sage dark:text-dark-sage">
                              Google Location Contents
                            </span>
                            {analysisReport.googlePlaceDetails.category && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-sage/15 text-sage dark:text-dark-sage font-semibold">
                                {analysisReport.googlePlaceDetails.category}
                              </span>
                            )}
                            {analysisReport.googlePlaceDetails.businessStatus === 'OPERATIONAL' && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                                Operational
                              </span>
                            )}
                          </div>
                          {analysisReport.googlePlaceDetails.rating != null && (
                            <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600 dark:text-amber-400 font-mono">
                              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                              <span>{analysisReport.googlePlaceDetails.rating}</span>
                              {analysisReport.googlePlaceDetails.userRatingCount != null && (
                                <span className="text-[10px] font-normal text-charcoal/60 dark:text-dark-warmwhite/60">
                                  ({analysisReport.googlePlaceDetails.userRatingCount.toLocaleString()})
                                </span>
                              )}
                            </span>
                          )}
                        </div>

                        {analysisReport.googlePlaceDetails.editorialSummary && (
                          <p className="text-xs text-charcoal/85 dark:text-dark-warmwhite/85 leading-relaxed">
                            {analysisReport.googlePlaceDetails.editorialSummary}
                          </p>
                        )}

                        {analysisReport.googlePlaceDetails.formattedAddress && (
                          <p className="text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70 leading-snug">
                            {analysisReport.googlePlaceDetails.formattedAddress}
                          </p>
                        )}

                        {Array.isArray(analysisReport.googlePlaceDetails.openingHours) && analysisReport.googlePlaceDetails.openingHours.length > 0 && (
                          <div className="flex items-start gap-1.5 text-[11px] text-charcoal/70 dark:text-dark-warmwhite/70">
                            <Clock className="w-3.5 h-3.5 text-sage shrink-0 mt-0.5" />
                            <span>{analysisReport.googlePlaceDetails.openingHours[0]}</span>
                          </div>
                        )}

                        <div className="flex items-center gap-3 flex-wrap pt-1 text-[11px]">
                          {analysisReport.googlePlaceDetails.phone && (
                            <span className="inline-flex items-center gap-1 text-charcoal/70 dark:text-dark-warmwhite/70 font-mono">
                              <Phone className="w-3 h-3 text-sage" />
                              {analysisReport.googlePlaceDetails.phone}
                            </span>
                          )}
                          {analysisReport.googlePlaceDetails.websiteUri && (
                            <a
                              href={analysisReport.googlePlaceDetails.websiteUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sage dark:text-dark-sage font-semibold hover:underline"
                            >
                              <span>Website</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {analysisReport.googlePlaceDetails.googleMapsUri && (
                            <a
                              href={analysisReport.googlePlaceDetails.googleMapsUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sage dark:text-dark-sage font-semibold hover:underline"
                            >
                              <span>Open Place on Google Maps</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Clear distinction: Geographically Verified Facts vs AI-Observed Visual Clues */}
                    {(verificationFactsList.length > 0 || analysisReport.resultReason) && (
                      <div className="p-2.5 rounded-xl bg-white/80 dark:bg-dark-graphite/70 border border-softgrey/60 dark:border-dark-border space-y-1">
                        <span className="text-[10px] font-mono uppercase font-bold text-sage dark:text-dark-sage block">
                          {analysisReport.verified || isGoogleValidated ? 'Geographical Verification Facts' : 'Coordinate Lookup Summary'}
                        </span>
                        {(verificationFactsList.length > 0 ? verificationFactsList : [analysisReport.resultReason]).slice(0, 3).map((fact, idx) => (
                          <p key={idx} className="text-[11px] text-charcoal/80 dark:text-dark-warmwhite/80 leading-snug">
                            • {fact}
                          </p>
                        ))}
                      </div>
                    )}

                    {(aiCluesList.length > 0 || (analysisReport.visibleText && analysisReport.visibleText.length > 0)) && (
                      <div className="p-2.5 rounded-xl bg-ivory/80 dark:bg-dark-graphite/50 border border-softgrey/50 dark:border-dark-border space-y-1">
                        <span className="text-[10px] font-mono uppercase font-bold text-charcoal/60 dark:text-dark-warmwhite/60 block">
                          AI-Observed Visual Clues (Not Independent Verification)
                        </span>
                        {analysisReport.visibleText && analysisReport.visibleText.length > 0 && (
                          <p className="text-[11px] text-charcoal/75 dark:text-dark-warmwhite/75 leading-snug">
                            Signage read: {analysisReport.visibleText.slice(0, 3).join(' • ')}
                          </p>
                        )}
                        {aiCluesList.slice(0, 2).map((clue, idx) => (
                          <p key={idx} className="text-[11px] text-charcoal/75 dark:text-dark-warmwhite/75 leading-snug">
                            • {clue}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Structured City / State-UT / Country */}
                    {(analysisReport.city || analysisReport.state || analysisReport.country) && (
                      <div className="grid grid-cols-3 gap-2 pt-2 border-t border-softgrey/40 dark:border-dark-border text-xs">
                        <div>
                          <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">City</span>
                          <span className="font-semibold text-charcoal dark:text-dark-warmwhite truncate block" title={analysisReport.city}>{analysisReport.city || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">State / UT</span>
                          <span className="font-semibold text-charcoal dark:text-dark-warmwhite truncate block" title={analysisReport.state}>{analysisReport.state || '—'}</span>
                        </div>
                        <div>
                          <span className="text-[10px] uppercase font-mono text-charcoal/50 dark:text-dark-warmwhite/50 block">Country</span>
                          <span className="font-semibold text-charcoal dark:text-dark-warmwhite truncate block" title={analysisReport.country}>{analysisReport.country || '—'}</span>
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-softgrey/40 dark:border-dark-border text-xs font-mono font-bold text-charcoal dark:text-dark-warmwhite space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-charcoal/50 dark:text-dark-warmwhite/50">Coordinates:</span>
                        <span className="text-sage dark:text-dark-sage">
                          {targetLat.toFixed(6)}° Lat, {targetLng.toFixed(6)}° Lng
                        </span>
                      </div>
                      {targetAlt !== null && targetAlt !== undefined && !isNaN(targetAlt) && (
                        <div className="flex items-center justify-between">
                          <span className="text-charcoal/50 dark:text-dark-warmwhite/50">Altitude:</span>
                          <span className="text-charcoal dark:text-dark-warmwhite">
                            {Number(targetAlt).toFixed(1)} m ASL
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 2. THE ANGLE (BEARING) & 3. TOTAL DISTANCE */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    
                    {/* ANGLE CARD */}
                    <div className="p-4 rounded-2xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/70 dark:border-dark-border flex flex-col justify-between space-y-3">
                      <div className="flex items-center justify-between text-xs font-mono text-charcoal/50 dark:text-dark-warmwhite/50">
                        <span className="uppercase font-bold flex items-center gap-1.5">
                          <Compass className="w-3.5 h-3.5 text-sage" />
                          <span>Angle (Bearing)</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-3">
                        {/* Rotating Compass Indicator */}
                        <div className="w-12 h-12 rounded-full border-2 border-sage/40 dark:border-dark-sage/40 bg-white dark:bg-dark-graphite flex items-center justify-center relative shadow-xs shrink-0">
                          <div 
                            className="w-1 h-8 bg-gradient-to-t from-transparent via-sage to-red-500 rounded-full transition-transform duration-700 ease-out"
                            style={{ transform: `rotate(${angleData ? angleData.degrees : 0}deg)` }}
                          />
                          <div className="w-2 h-2 rounded-full bg-charcoal dark:bg-white absolute" />
                        </div>

                        <div>
                          <div className="text-2xl font-black font-mono text-charcoal dark:text-dark-warmwhite">
                            {angleData ? `${angleData.degrees}°` : '—'}
                          </div>
                          <div className="text-xs font-semibold text-sage dark:text-dark-sage font-mono">
                            {angleData ? `${angleData.cardinal} (${angleData.degrees}°)` : (geoStatus === 'locating' ? 'Locating...' : 'Enable GPS')}
                          </div>
                        </div>
                      </div>

                      <div className="text-[11px] text-charcoal/60 dark:text-dark-warmwhite/60">
                        Heading angle from your current location
                      </div>
                    </div>

                    {/* TOTAL DISTANCE CARD */}
                    <div className="p-4 rounded-2xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/70 dark:border-dark-border flex flex-col justify-between space-y-3">
                      <div className="flex items-center justify-between text-xs font-mono text-charcoal/50 dark:text-dark-warmwhite/50">
                        <span className="uppercase font-bold flex items-center gap-1.5">
                          <Navigation className="w-3.5 h-3.5 text-sage" />
                          <span>Total Distance</span>
                        </span>
                      </div>

                      <div>
                        <div className="text-2xl font-black font-mono text-charcoal dark:text-dark-warmwhite">
                          {distanceData ? `${distanceData.km} km` : '—'}
                        </div>
                        <div className="text-xs font-semibold text-sage dark:text-dark-sage font-mono">
                          {distanceData ? `${distanceData.miles} miles` : (geoStatus === 'locating' ? 'Calculating...' : 'Enable GPS')}
                        </div>
                      </div>

                      <div className="text-[11px] text-charcoal/60 dark:text-dark-warmwhite/60">
                        Total direct distance from your current location
                      </div>
                    </div>

                  </div>

                  {/* Multiple Verified Candidates Inside Entered City */}
                  {analysisReport.cityFilter && analysisReport.cityCandidates && analysisReport.cityCandidates.length > 1 && (
                    <div className="space-y-2 pt-2 border-t border-softgrey/60 dark:border-dark-border">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-charcoal/80 dark:text-dark-warmwhite/80">
                          Other Matches in "{analysisReport.cityFilter}":
                        </span>
                        <span className="text-[10px] font-mono text-charcoal/55 dark:text-dark-warmwhite/55">
                          Select to update map
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {analysisReport.cityCandidates.map((cand, idx) => {
                          const isSelected = idx === selectedCityCandidateIdx
                          return (
                            <button
                              key={`${cand.name}_${idx}`}
                              type="button"
                              onClick={() => handleSelectCityCandidate(cand, idx)}
                              className={`w-full text-left p-2.5 rounded-xl border transition-all space-y-1 ${
                                isSelected
                                  ? 'bg-sage/10 dark:bg-dark-sage/15 border-sage dark:border-dark-sage'
                                  : 'bg-cream/50 hover:bg-cream dark:bg-dark-charcoal/50 dark:hover:bg-dark-charcoal border-softgrey/70 dark:border-dark-border'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-charcoal dark:text-dark-warmwhite truncate">
                                  {cand.name || cand.landmark}
                                </span>
                                <span className="text-[10px] font-mono font-bold text-sage dark:text-dark-sage shrink-0">
                                  {cand.confidence}%
                                </span>
                              </div>
                              {cand.address && (
                                <p className="text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65 truncate">
                                  {cand.address}
                                </p>
                              )}
                              <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-charcoal/55 dark:text-dark-warmwhite/55">
                                <span>
                                  {Number(cand.latitude).toFixed(5)}°, {Number(cand.longitude).toFixed(5)}°
                                </span>
                                <span className="font-semibold text-sage dark:text-dark-sage">
                                  {isSelected ? 'Active ✓' : 'Plot →'}
                                </span>
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                  {/* Alternative Candidate Locations (hidden when a city/area filter is active) */}
                  {!analysisReport.cityFilter && analysisReport.alternativeMatches && analysisReport.alternativeMatches.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-softgrey/60 dark:border-dark-border">
                      <span className="text-xs font-semibold text-charcoal/70 dark:text-dark-warmwhite/70 block">
                        Alternative Candidate Locations (Click to Inspect on Map):
                      </span>
                      {altErrorMsg && (
                        <p className="text-[11px] text-red-600 dark:text-red-400">{altErrorMsg}</p>
                      )}
                      <div className="space-y-1.5">
                        {analysisReport.alternativeMatches.map((alt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            disabled={validatingAltIdx === idx}
                            onClick={() => handleSelectAlternativeCandidate(alt, idx)}
                            className="w-full text-left p-2.5 rounded-xl bg-cream/60 hover:bg-cream dark:bg-dark-charcoal/60 dark:hover:bg-dark-charcoal border border-softgrey/70 dark:border-dark-border transition-colors flex items-center justify-between gap-2 disabled:opacity-60"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-charcoal dark:text-dark-warmwhite truncate">
                                {alt.name || alt.landmark}
                                <span className="ml-1.5 text-[10px] font-normal text-charcoal/60 dark:text-dark-warmwhite/60">
                                  ({[alt.city, alt.state, alt.country].filter(Boolean).join(', ')})
                                </span>
                              </div>
                              {alt.reason && (
                                <div className="text-[11px] text-charcoal/65 dark:text-dark-warmwhite/65 truncate mt-0.5">
                                  {alt.reason}
                                </div>
                              )}
                            </div>
                            <span className="text-[10px] font-mono font-bold text-sage dark:text-dark-sage shrink-0">
                              {validatingAltIdx === idx ? 'Checking...' : 'Plot →'}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Device GPS Status Bar */}
                  <div className="px-3.5 py-2.5 rounded-xl bg-ivory dark:bg-dark-charcoal/80 border border-softgrey/60 dark:border-dark-border text-xs flex items-center justify-between">
                    <div className="flex items-center gap-2 text-charcoal/70 dark:text-dark-warmwhite/70">
                      <LocateFixed className={`w-3.5 h-3.5 ${userCoords ? 'text-green-500' : 'text-amber-500'}`} />
                      <span className="truncate max-w-[220px]">
                        {userCoords
                          ? `Current GPS: ${userCoords.latitude.toFixed(4)}°, ${userCoords.longitude.toFixed(4)}°`
                          : 'Detecting your device position for distance & angle...'}
                      </span>
                    </div>
                    {!userCoords && (
                      <button
                        onClick={detectUserLocation}
                        className="text-[11px] font-bold text-sage dark:text-dark-sage hover:underline shrink-0"
                      >
                        Detect Location
                      </button>
                    )}
                  </div>

                  {/* Route & Map Action Button */}
                  <a
                    href="#map-explorer"
                    onClick={() => onCancelAutoAdvance?.()}
                    className="w-full py-3.5 px-4 rounded-xl font-bold text-sm bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:shadow-warm-md flex items-center justify-center gap-2 transition-all"
                  >
                    <Globe2 className="w-4 h-4" />
                    <span>
                      Inspect Place & Routing on Map Explorer
                      {autoAdvanceSeconds > 0 ? ` (${autoAdvanceSeconds}s)` : ''}
                    </span>
                    <ArrowUpRight className="w-4 h-4 opacity-70" />
                  </a>

                </div>
              )
            })()}

            {/* If No Reliable Match Found or System/Key Error (never show unverified candidates, addresses, coords, or confidence on no-match) */}
            {analysisReport && !analysisReport.success && !isAnalyzing && (() => {
              const noMatchErrors = new Set([
                'NO_CITY_MATCH',
                'INSUFFICIENT_VERIFICATION',
                'LOCATION_UNCERTAIN',
                'BOUNDS_VALIDATION_MISMATCH',
                'LOCATION_NOT_FOUND',
                'COORDINATES_UNVERIFIED',
                'OUTSIDE_INDIA_NOT_SUPPORTED'
              ])
              const isNoMatchResult = Boolean(analysisReport.isNoMatch || noMatchErrors.has(analysisReport.error))

              if (isNoMatchResult) {
                return (
                  <div className="p-6 rounded-3xl bg-white dark:bg-dark-graphite border border-amber-500/40 dark:border-amber-400/30 shadow-warm-md">
                    <div className="flex items-center gap-2.5 text-amber-700 dark:text-amber-300">
                      <AlertCircle className="w-5 h-5 shrink-0" />
                      <p className="text-sm font-semibold text-charcoal dark:text-dark-warmwhite">
                        No reliable match found within the selected area.
                      </p>
                    </div>
                  </div>
                )
              }

              return (
                <div className="p-6 rounded-3xl bg-white dark:bg-dark-graphite border border-red-500/35 dark:border-red-400/30 shadow-warm-md space-y-4">
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-300 pb-3 border-b border-softgrey/60 dark:border-dark-border">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span className="font-bold text-sm uppercase tracking-wider font-mono">
                      Service Notice
                    </span>
                  </div>
                  <p className="text-sm font-medium text-charcoal/85 dark:text-dark-warmwhite/85 leading-relaxed">
                    {analysisReport.message || 'Analysis could not be completed due to a backend or service error.'}
                  </p>
                  {analysisReport.exifMessage && (
                    <div className="p-3 rounded-xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/70 dark:border-dark-border text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                      EXIF Status: {analysisReport.exifStatus || 'NO_EXIF_GPS'} — {analysisReport.exifMessage}
                    </div>
                  )}
                </div>
              )
            })()}

            {/* Idle State Guidance Card */}
            {!isAnalyzing && !analysisReport && (
              <div className="p-6 rounded-3xl bg-cream/40 dark:bg-dark-graphite/40 border border-softgrey/70 dark:border-dark-border/80 space-y-4">
                <div className="flex items-center gap-2.5 text-charcoal dark:text-dark-warmwhite">
                  <Cpu className="w-5 h-5 text-sage dark:text-dark-sage" />
                  <h4 className="font-bold text-sm uppercase font-mono tracking-wider">
                    Geospatial Engine Guidelines
                  </h4>
                </div>
                <p className="text-xs text-charcoal/70 dark:text-dark-warmwhite/70 leading-relaxed">
                  For optimal results, upload original photographs taken directly with smartphones, DSLRs, or cameras that retain optical and environmental metadata.
                </p>
                <div className="space-y-2 pt-2 border-t border-softgrey/50 dark:border-dark-border/60 text-xs">
                  <div className="flex items-center gap-2 text-charcoal/80 dark:text-dark-warmwhite/80">
                    <span className="w-1.5 h-1.5 rounded-full bg-sage" />
                    <span>Natural lighting and recognizable architecture enhance accuracy.</span>
                  </div>
                  <div className="flex items-center gap-2 text-charcoal/80 dark:text-dark-warmwhite/80">
                    <span className="w-1.5 h-1.5 rounded-full bg-olive" />
                    <span>High-resolution inputs preserve geographical textures.</span>
                  </div>
                </div>
              </div>
            )}

          </div>

        </div>

      </div>
    </section>
  )
}
