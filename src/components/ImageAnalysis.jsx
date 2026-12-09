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
  Globe2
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
  selectedHistoryItem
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

  const handleSelectAlternativeCandidate = async (alt, idx) => {
    setValidatingAltIdx(idx)
    setAltErrorMsg(null)
    const validated = await validateCandidatePlace(alt)
    setValidatingAltIdx(null)

    if (!validated.success) {
      setAltErrorMsg(validated.message || 'Could not verify coordinates for that candidate.')
      return
    }

    const updatedReport = {
      ...validated,
      visualClues: analysisReport?.visualClues || [],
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

  // Listen for historical item selection from History modal
  useEffect(() => {
    if (selectedHistoryItem) {
      setAnalysisReport(selectedHistoryItem)
      if (selectedHistoryItem.imagePreview) {
        setImagePreview(selectedHistoryItem.imagePreview)
      }
      setFile({
        name: selectedHistoryItem.imageName || 'Historical Photograph',
        size: selectedHistoryItem.imageSize ? 1024 : 0
      })
      setErrorMsg(null)
    }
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
    setErrorMsg(null)
    setAnalysisReport(null)
    onAnalysisComplete(null)

    if (!selectedFile) return

    // Validate type
    if (!ACCEPTED_TYPES.includes(selectedFile.type)) {
      setErrorMsg(`Invalid file type "${selectedFile.type}". Please upload JPG, PNG, or WEBP.`)
      return
    }

    // Validate size
    if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
      setErrorMsg(`File size (${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB) exceeds the maximum limit of ${MAX_FILE_SIZE_MB} MB.`)
      return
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
  }

  const handleRemoveImage = () => {
    if (imagePreview && imagePreview.startsWith('blob:')) {
      URL.revokeObjectURL(imagePreview)
    }
    setFile(null)
    setImagePreview(null)
    setImageDimensions(null)
    setErrorMsg(null)
    setAnalysisReport(null)
    onAnalysisComplete(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const handleStartAnalysis = async () => {
    if (!file) {
      setErrorMsg('Please select or drag an image first.')
      return
    }

    setIsAnalyzing(true)
    setErrorMsg(null)
    setAnalysisReport(null)
    setCurrentStage(1)

    try {
      const result = await analyzeImageLocation(file, (info) => {
        setCurrentStage(info.stage)
        setStageInfo(info)
      })

      // If successful (either via real EXIF GPS or real backend API)
      if (result.success) {
        setAnalysisReport(result)

        let persistentThumbnail = null
        try {
          if (persistentThumbnailRef.current) {
            persistentThumbnail = await persistentThumbnailRef.current
          }
        } catch (e) {
          console.warn('Persistent thumbnail generation error:', e)
        }

        saveAnalysisToHistory({
          imageName: file.name,
          imageSize: `${(file.size / 1024).toFixed(1)} KB`,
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
          visualClues: result.visualClues,
          alternativeMatches: result.alternativeMatches
        })
        onAnalysisComplete(result)
      } else {
        setAnalysisReport(result)
        if (result.error && !result.requires_key) {
          setErrorMsg(result.message || `Analysis failed: ${result.error}`)
        }
      }
    } catch (err) {
      console.error('Analysis failed:', err)
      setErrorMsg(`Analysis error: ${err.message || 'Unknown network error'}`)
    } finally {
      setIsAnalyzing(false)
    }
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
          <div className="lg:col-span-7 space-y-6">
            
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
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/webp"
                  className="hidden"
                  onChange={handleFileInputChange}
                />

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

                {/* Analyze Location Action Button */}
                <div className="flex flex-col sm:flex-row items-center gap-4 pt-2">
                  <button
                    type="button"
                    onClick={handleStartAnalysis}
                    disabled={isAnalyzing}
                    className="w-full sm:flex-1 py-4 px-6 rounded-2xl font-bold text-base bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-md hover:shadow-warm-lg hover:-translate-y-0.5 active:translate-y-0 transition-all flex items-center justify-center gap-3 disabled:opacity-60 disabled:pointer-events-none"
                  >
                    <Sparkles className="w-5 h-5" />
                    <span>{isAnalyzing ? 'Analyzing Location...' : 'Analyze Location'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isAnalyzing}
                    className="w-full sm:w-auto py-4 px-5 rounded-2xl font-semibold text-sm border border-softgrey dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-colors"
                  >
                    Replace Image
                  </button>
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
              const rawConfidence = analysisReport.confidenceScore ?? (analysisReport.verified ? 99.8 : 75)
              const confidence = analysisReport.verified
                ? rawConfidence
                : Math.min(Number(rawConfidence), 95)
              const isCityFallback = analysisReport.verificationStatus === 'UNVERIFIED_CITY_ESTIMATE' || analysisReport.matchPrecision === 'city_fallback'
              const isGoogleValidated = analysisReport.verificationStatus === 'AI_ESTIMATE_VALIDATED_PLACE' && !isCityFallback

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
                          ? '✓ Exact EXIF GPS'
                          : (isGoogleValidated ? '⚡ Google-Validated AI Estimate' : '~ Unverified AI Estimate')}
                      </span>
                    </div>
                  </div>

                  {/* Confidence Indicator Bar */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                        {analysisReport.verified ? 'GPS Sensor Precision' : 'AI Recognition Confidence'}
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

                  {/* 1. THE PLACE */}
                  <div className="p-4 rounded-2xl bg-cream/50 dark:bg-dark-charcoal/50 border border-softgrey/70 dark:border-dark-border space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-mono text-charcoal/50 dark:text-dark-warmwhite/50">
                      <span className="uppercase font-bold flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-sage" />
                        <span>Place</span>
                      </span>
                      <span className="text-[11px] font-mono text-sage dark:text-dark-sage">
                        {analysisReport.validationProvider || (analysisReport.verified ? 'WGS-84 Sensor' : (isCityFallback ? 'City-Level Estimate' : 'AI Estimate'))}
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

                  {/* Reason / Estimate Notice */}
                  {(analysisReport.resultReason || !analysisReport.verified) && (
                    <div className={`p-3 rounded-xl border text-xs leading-relaxed ${
                      analysisReport.verified
                        ? 'bg-emerald-500/5 border-emerald-500/20 text-charcoal/80 dark:text-dark-warmwhite/80'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
                    }`}>
                      <span className="font-bold uppercase font-mono text-[10px] block mb-0.5">
                        {analysisReport.verified ? 'Verification Reason' : (isCityFallback ? 'Unverified City-Level Estimate' : 'AI Estimation Reason')}
                      </span>
                      <span>
                        {analysisReport.resultReason ||
                          'No hardware EXIF GPS metadata was found; this result is an AI estimate inferred from visual clues.'}
                      </span>
                    </div>
                  )}

                  {/* Visual Evidence Explanation */}
                  {analysisReport.visualClues && analysisReport.visualClues.length > 0 && (
                    <div className="space-y-2">
                      <span className="text-xs font-semibold text-charcoal/70 dark:text-dark-warmwhite/70 block">
                        Visual Evidence & Clues:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {analysisReport.visualClues.map((clue, idx) => (
                          <span key={idx} className="text-[11px] px-2.5 py-1 rounded-md bg-cream dark:bg-dark-charcoal border border-softgrey/60 dark:border-dark-border text-charcoal/80 dark:text-dark-warmwhite/80">
                            {clue}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Alternative Candidate Locations */}
                  {analysisReport.alternativeMatches && analysisReport.alternativeMatches.length > 0 && (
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
                    className="w-full py-3.5 px-4 rounded-xl font-bold text-sm bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:shadow-warm-md flex items-center justify-center gap-2 transition-all"
                  >
                    <Globe2 className="w-4 h-4" />
                    <span>Inspect Place & Routing on Map Explorer</span>
                    <ArrowUpRight className="w-4 h-4 opacity-70" />
                  </a>

                </div>
              )
            })()}

            {/* If Analysis Uncertain or Unresolved (never invent coordinates) */}
            {analysisReport && !analysisReport.success && !isAnalyzing && (
              <div className="p-6 rounded-3xl bg-white dark:bg-dark-graphite border border-amber-500/40 dark:border-amber-400/30 shadow-warm-md space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-softgrey/60 dark:border-dark-border">
                  <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span className="font-bold text-sm uppercase tracking-wider font-mono">
                      {analysisReport.status === 'uncertain' ? 'Uncertain Location Result' : 'Geolocation Unresolved'}
                    </span>
                  </div>
                  {analysisReport.confidenceScore !== null && analysisReport.confidenceScore !== undefined && (
                    <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      {Math.min(Number(analysisReport.confidenceScore), 95)}% Confidence
                    </span>
                  )}
                </div>

                <p className="text-sm text-charcoal/80 dark:text-dark-warmwhite/80 leading-relaxed">
                  {analysisReport.message || 'Location could not be reliably determined from EXIF GPS or visual evidence.'}
                </p>

                {analysisReport.visualClues && analysisReport.visualClues.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-xs font-semibold text-charcoal/70 dark:text-dark-warmwhite/70 block">Observed Visual Clues:</span>
                    <div className="flex flex-wrap gap-1.5">
                      {analysisReport.visualClues.map((clue, idx) => (
                        <span key={idx} className="text-[11px] px-2.5 py-1 rounded-md bg-cream dark:bg-dark-charcoal border border-softgrey/60 dark:border-dark-border text-charcoal/80 dark:text-dark-warmwhite/80">
                          {clue}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {analysisReport.alternativeMatches && analysisReport.alternativeMatches.length > 0 && (
                  <div className="space-y-2 pt-2 border-t border-softgrey/60 dark:border-dark-border">
                    <span className="text-xs font-semibold text-charcoal/70 dark:text-dark-warmwhite/70 block">
                      Possible Candidate Locations (Select to Verify & Map):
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

                {analysisReport.exifMessage && (
                  <div className="p-3 rounded-xl bg-cream/60 dark:bg-dark-charcoal/60 border border-softgrey/70 dark:border-dark-border text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                    EXIF Status: {analysisReport.exifStatus || 'NO_EXIF_GPS'} — {analysisReport.exifMessage}
                  </div>
                )}
              </div>
            )}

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
