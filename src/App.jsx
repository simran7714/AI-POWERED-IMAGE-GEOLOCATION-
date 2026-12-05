import React, { useState, useEffect } from 'react'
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
    const timer = setInterval(verifyHealth, 5000)
    window.addEventListener('focus', verifyHealth)

    return () => {
      isMounted = false
      clearInterval(timer)
      window.removeEventListener('focus', verifyHealth)
    }
  }, [])

  const handleAnalysisComplete = (result) => {
    setActiveLocation(result)
    // Smooth scroll to Map Explorer section after analysis finishes
    if (result) {
      setTimeout(() => {
        const mapEl = document.getElementById('map-explorer')
        if (mapEl) {
          mapEl.scrollIntoView({ behavior: 'smooth' })
        }
      }, 600)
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
        />

        {/* Interactive Map Explorer & Directions */}
        <MapExplorer
          locationData={activeLocation}
          darkMode={darkMode}
        />
      </main>

      {/* Footer */}
      <Footer />

      {/* History Modal */}
      <HistoryModal
        isOpen={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectResult={(item) => setActiveLocation(item)}
      />

    </div>
  )
}
