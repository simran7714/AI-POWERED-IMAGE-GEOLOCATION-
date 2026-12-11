import React, { useState, useEffect, useRef } from 'react'
import Navbar from './components/Navbar'
import Hero from './components/Hero'
import HowItWorks from './components/HowItWorks'
import ImageAnalysis from './components/ImageAnalysis'
import MapExplorer from './components/MapExplorer'
import HistoryModal from './components/HistoryModal'
import Footer from './components/Footer'
import { checkBackendHealth } from './services/api'

export default function App() {
  // Theme state: Warm light vs Warm dark (persisted in localStorage)
  const [darkMode, setDarkMode] = useState(() => {
    const saved = localStorage.getItem('geolocate_theme')
    if (saved) return saved === 'dark'
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
  })

  const [activeLocation, setActiveLocation] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [backendStatus, setBackendStatus] = useState({ online: false })
  const [autoAdvanceSeconds, setAutoAdvanceSeconds] = useState(null)
  const autoAdvanceIntervalRef = useRef(null)

  const clearAutoAdvanceTimer = () => {
    if (autoAdvanceIntervalRef.current) {
      clearInterval(autoAdvanceIntervalRef.current)
      autoAdvanceIntervalRef.current = null
    }
    setAutoAdvanceSeconds(null)
  }

  useEffect(() => {
    return () => {
      if (autoAdvanceIntervalRef.current) {
        clearInterval(autoAdvanceIntervalRef.current)
      }
    }
  }, [])

  // Apply dark mode class to <html> element
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark')
      localStorage.setItem('geolocate_theme', 'dark')
    } else {
      document.documentElement.classList.remove('dark')
      localStorage.setItem('geolocate_theme', 'light')
    }
  }, [darkMode])

  // Check backend server health on initial mount and continuously poll
  useEffect(() => {
    let isMounted = true
    const verifyHealth = async () => {
      const status = await checkBackendHealth()
      if (isMounted) {
        setBackendStatus(status)
      }
    }

    verifyHealth()
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        verifyHealth()
      }
    }, 30000)
    window.addEventListener('focus', verifyHealth)

    return () => {
      isMounted = false
      clearInterval(timer)
      window.removeEventListener('focus', verifyHealth)
    }
  }, [])

  const handleAnalysisComplete = (result) => {
    setActiveLocation(result)
    clearAutoAdvanceTimer()
    // Wait 5 seconds so user can review/click options; automatically advance to Map Explorer if idle
    if (result && result.success && result.coordinates) {
      let remaining = 5
      setAutoAdvanceSeconds(remaining)
      autoAdvanceIntervalRef.current = setInterval(() => {
        remaining -= 1
        if (remaining <= 0) {
          clearAutoAdvanceTimer()
          const mapEl = document.getElementById('map-explorer')
          if (mapEl) {
            mapEl.scrollIntoView({ behavior: 'smooth' })
          }
        } else {
          setAutoAdvanceSeconds(remaining)
        }
      }, 1000)
    }
  }

  const scrollToSection = (id) => {
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' })
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-ivory dark:bg-dark-charcoal text-charcoal dark:text-dark-warmwhite selection:bg-sage selection:text-white transition-colors duration-300">
      
      {/* Sticky Navigation Bar */}
      <Navbar
        darkMode={darkMode}
        setDarkMode={setDarkMode}
        onOpenHistory={() => setHistoryOpen(true)}
      />

      {/* Main Sections */}
      <main className="flex-1">
        {/* Hero Section */}
        <Hero
          onAnalyzeClick={() => scrollToSection('image-analysis')}
          onHowItWorksClick={() => scrollToSection('how-it-works')}
        />

        {/* How It Works Section */}
        <HowItWorks />

        {/* Main Image Upload & Analysis Form (Part 6) */}
        <ImageAnalysis
          onAnalysisComplete={handleAnalysisComplete}
          backendStatus={backendStatus}
          selectedHistoryItem={activeLocation}
          autoAdvanceSeconds={autoAdvanceSeconds}
          onCancelAutoAdvance={clearAutoAdvanceTimer}
        />

        {/* Interactive Map Explorer & Directions */}
        <MapExplorer
          locationData={activeLocation}
          darkMode={darkMode}
          onSelectPlace={(placeReport) => {
            clearAutoAdvanceTimer()
            setActiveLocation(placeReport)
          }}
        />
      </main>

      {/* Footer */}
      <Footer />

      {/* History Modal */}
      <HistoryModal
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectResult={(item) => {
          clearAutoAdvanceTimer()
          setActiveLocation(item)
        }}
      />

    </div>
  )
}
