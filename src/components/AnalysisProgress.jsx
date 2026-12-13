import React, { useEffect, useState } from 'react'
import { 
  Upload, 
  Binary, 
  Search, 
  Compass, 
  MapPin, 
  CheckCircle2, 
  Loader2 
} from 'lucide-react'

export default function AnalysisProgress({ currentStage, stageInfo }) {
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    setElapsedSec(0)
    const id = setInterval(() => {
      setElapsedSec((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(id)
  }, [])

  const stages = [
    {
      id: 1,
      name: 'Uploading Image',
      icon: Upload,
      subtext: 'Validating payload & binary integrity'
    },
    {
      id: 2,
      name: 'Extracting Image Information',
      icon: Binary,
      subtext: 'Scanning EXIF metadata, camera hardware & tags'
    },
    {
      id: 3,
      name: 'Detecting Visual Clues',
      icon: Search,
      subtext: 'Neural landmark recognition & architectural cues'
    },
    {
      id: 4,
      name: 'Matching Geographical Signatures',
      icon: Compass,
      subtext: 'Cross-referencing spatial database & coordinates'
    },
    {
      id: 5,
      name: 'Resolving Real-World Coordinates',
      icon: MapPin,
      subtext: 'Finalizing WGS-84 location & reverse geocode'
    }
  ]

  const progressPercent = Math.min(100, Math.round(((currentStage || 1) / 5) * 100))

  return (
    <div className="p-6 rounded-2xl bg-cream/70 dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-md space-y-6">
      
      {/* Top Header with Progress Bar */}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs font-mono font-medium">
          <div className="flex items-center gap-2 text-charcoal dark:text-dark-warmwhite">
            <Loader2 className="w-4 h-4 text-sage animate-spin" />
            <span className="font-semibold uppercase tracking-wider">AI Geolocation Engine Active</span>
          </div>
          <span className="text-sage dark:text-dark-sage font-bold">
            {progressPercent}% • {elapsedSec}s / 60s
          </span>
        </div>

        {/* Progress Bar Track */}
        <div className="w-full h-2 rounded-full bg-softgrey dark:bg-dark-charcoal overflow-hidden p-0.5">
          <div 
            className="h-full rounded-full bg-gradient-to-r from-sage to-olive dark:from-dark-sage dark:to-dark-olive transition-all duration-500 ease-out"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>

      {/* Sequential Stages List */}
      <div className="space-y-3">
        {stages.map((stage) => {
          const isPassed = currentStage > stage.id
          const isCurrent = currentStage === stage.id
          const isPending = currentStage < stage.id
          const Icon = stage.icon

          return (
            <div
              key={stage.id}
              className={`flex items-start gap-3.5 p-3 rounded-xl transition-all ${
                isCurrent 
                  ? 'bg-white dark:bg-dark-charcoal border border-sage/40 dark:border-dark-sage/40 shadow-xs' 
                  : isPassed
                    ? 'opacity-85'
                    : 'opacity-40'
              }`}
            >
              {/* Stage Status Icon */}
              <div className="mt-0.5 shrink-0">
                {isPassed ? (
                  <div className="w-6 h-6 rounded-full bg-sage/20 text-sage dark:text-dark-sage flex items-center justify-center">
                    <CheckCircle2 className="w-4 h-4" />
                  </div>
                ) : isCurrent ? (
                  <div className="w-6 h-6 rounded-full bg-sage/20 text-sage dark:text-dark-sage flex items-center justify-center">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  </div>
                ) : (
                  <div className="w-6 h-6 rounded-full bg-softgrey dark:bg-dark-border text-charcoal/40 dark:text-dark-warmwhite/40 flex items-center justify-center text-xs font-mono">
                    {stage.id}
                  </div>
                )}
              </div>

              {/* Stage Texts */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between">
                  <p className={`text-sm font-semibold ${
                    isCurrent 
                      ? 'text-sage dark:text-dark-sage' 
                      : isPassed 
                        ? 'text-charcoal dark:text-dark-warmwhite' 
                        : 'text-charcoal/60 dark:text-dark-warmwhite/60'
                  }`}>
                    {stage.name}
                  </p>
                  {isCurrent && (
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-sage/15 text-sage dark:bg-dark-sage/20 dark:text-dark-sage font-bold animate-pulse">
                      Processing...
                    </span>
                  )}
                </div>
                <p className="text-xs text-charcoal/65 dark:text-dark-warmwhite/65 mt-0.5 truncate">
                  {isCurrent && stageInfo?.detail ? stageInfo.detail : stage.subtext}
                </p>
              </div>
            </div>
          )
        })}
      </div>

    </div>
  )
}
