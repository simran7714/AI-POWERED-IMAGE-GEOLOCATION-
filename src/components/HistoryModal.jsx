import React, { useState, useEffect } from 'react'
import {
  X,
  Trash2,
  MapPin,
  Calendar,
  ExternalLink,
  Clock,
  ChevronRight,
  HardDrive,
  Image as ImageIcon
} from 'lucide-react'
import {
  getAnalysisHistory,
  fetchAnalysisHistory,
  deleteHistoryItemAsync,
  clearAllHistoryAsync
} from '../services/storage'

export default function HistoryModal({ isOpen, onClose, onSelectResult }) {
  const [history, setHistory] = useState([])
  const [failedImages, setFailedImages] = useState({})
  const [isLoading, setIsLoading] = useState(false)
  const [cloudSynced, setCloudSynced] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    let active = true
    setHistory(getAnalysisHistory())
    setIsLoading(true)
    fetchAnalysisHistory()
      .then((res) => {
        if (!active) return
        setHistory(res.history || [])
        setCloudSynced(Boolean(res.cloudSynced))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => { active = false }
  }, [isOpen])

  if (!isOpen) return null

  const handleImageError = (id) => {
    setFailedImages((prev) => ({ ...prev, [id]: true }))
  }

  const handleDelete = async (id, e) => {
    e.stopPropagation()
    const updated = await deleteHistoryItemAsync(id)
    setHistory(updated)
  }

  const handleClearAll = async () => {
    if (window.confirm('Are you sure you want to clear your entire analysis history?')) {
      await clearAllHistoryAsync()
      setHistory([])
    }
  }

  const handleSelect = (item) => {
    onSelectResult(item)
    onClose()
    const el = document.getElementById('map-explorer')
    if (el) el.scrollIntoView({ behavior: 'smooth' })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-dark-softblack/60 backdrop-blur-sm">
      <div className="relative w-full max-w-2xl max-h-[85vh] rounded-3xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">

        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-softgrey/60 dark:border-dark-border">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sage/20 text-sage dark:text-dark-sage flex items-center justify-center">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-xl font-bold text-charcoal dark:text-dark-warmwhite">
                Analysis History
              </h3>
              <p className="text-xs text-charcoal/60 dark:text-dark-warmwhite/60">
                {isLoading
                  ? 'Syncing saved photographs from Supabase...'
                  : (cloudSynced
                      ? 'Synced with Supabase PostgreSQL database'
                      : 'Previously identified photographs stored locally in your browser')}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-xl text-charcoal/60 dark:text-dark-warmwhite/60 hover:bg-cream dark:hover:bg-dark-charcoal transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content list */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {history.length === 0 ? (
            <div className="text-center py-12 space-y-3">
              <div className="w-12 h-12 rounded-full bg-cream dark:bg-dark-charcoal border border-softgrey dark:border-dark-border flex items-center justify-center text-charcoal/40 dark:text-dark-warmwhite/40 mx-auto">
                <HardDrive className="w-6 h-6" />
              </div>
              <h4 className="text-base font-semibold text-charcoal dark:text-dark-warmwhite">No Past Analyses Found</h4>
              <p className="text-xs text-charcoal/60 dark:text-dark-warmwhite/60 max-w-xs mx-auto">
                Images you analyze will appear here with instant map recall and coordinates.
              </p>
            </div>
          ) : (
            history.map((item) => (
              <div
                key={item.id}
                onClick={() => handleSelect(item)}
                className="group p-4 rounded-2xl bg-cream/40 hover:bg-cream dark:bg-dark-charcoal/60 dark:hover:bg-dark-charcoal border border-softgrey/70 dark:border-dark-border transition-all cursor-pointer flex items-center justify-between gap-4"
              >
                {/* Actual Image Thumbnail Preview */}
                <div className="w-16 h-16 rounded-xl bg-cream dark:bg-dark-charcoal border border-softgrey dark:border-dark-border overflow-hidden shrink-0 flex items-center justify-center relative shadow-xs">
                  {item.imagePreview && !failedImages[item.id] ? (
                    <img 
                      src={item.imagePreview} 
                      alt={item.imageName || 'Analyzed location photograph'} 
                      className="w-full h-full object-cover transition-transform group-hover:scale-105"
                      onError={() => handleImageError(item.id)}
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center p-1 text-center text-sage dark:text-dark-sage">
                      <ImageIcon className="w-6 h-6 opacity-80" />
                      <span className="text-[9px] font-mono text-charcoal/50 dark:text-dark-warmwhite/50 truncate max-w-[56px] mt-0.5">
                        {item.imageName ? item.imageName.split('.')[0] : 'Photo'}
                      </span>
                    </div>
                  )}
                </div>

                {/* Details */}
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-bold text-charcoal dark:text-dark-warmwhite truncate">
                      {item.locationName}
                    </h4>
                    {item.confidenceScore !== null && item.confidenceScore !== undefined && !Number.isNaN(Number(item.confidenceScore)) && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-sage/15 text-sage font-bold shrink-0">
                        {item.confidenceScore}%
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-charcoal/70 dark:text-dark-warmwhite/70 truncate">
                    {item.region || `${item.coordinates?.latitude?.toFixed(4)}, ${item.coordinates?.longitude?.toFixed(4)}`}
                  </p>
                  <div className="flex items-center gap-3 text-[11px] text-charcoal/50 dark:text-dark-warmwhite/50 font-mono">
                    <span>{item.imageName}</span>
                    <span>•</span>
                    <span>{new Date(item.timestamp).toLocaleDateString()}</span>
                  </div>
                </div>

                {/* Action button */}
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={(e) => handleDelete(item.id, e)}
                    className="p-2 rounded-lg text-charcoal/40 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                    title="Delete item"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <ChevronRight className="w-5 h-5 text-charcoal/40 group-hover:text-sage group-hover:translate-x-1 transition-all" />
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        {history.length > 0 && (
          <div className="p-4 border-t border-softgrey/60 dark:border-dark-border flex items-center justify-between bg-ivory/50 dark:bg-dark-charcoal/50">
            <span className="text-xs text-charcoal/60 dark:text-dark-warmwhite/60 font-mono">
              Total Records: {history.length}
            </span>
            <button
              onClick={handleClearAll}
              className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline"
            >
              Clear All History
            </button>
          </div>
        )}

      </div>
    </div>
  )
}
