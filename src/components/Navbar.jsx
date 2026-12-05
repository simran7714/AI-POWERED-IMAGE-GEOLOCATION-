import React, { useState, useEffect } from 'react'
import { 
  Compass, 
  Moon, 
  Sun, 
  Menu, 
  X, 
  History, 
  ArrowRight,
  MapPin,
  CheckCircle2,
  AlertCircle
} from 'lucide-react'

export default function Navbar({ 
  darkMode, 
  setDarkMode, 
  onOpenHistory 
}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const [activeSection, setActiveSection] = useState('home')

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 20)
      
      const sections = ['home', 'how-it-works', 'image-analysis', 'map-explorer']
      const scrollPosition = window.scrollY + 120

      for (const section of sections) {
        const el = document.getElementById(section)
        if (el) {
          const top = el.offsetTop
          const height = el.offsetHeight
          if (scrollPosition >= top && scrollPosition < top + height) {
            setActiveSection(section)
            break
          }
        }
      }
    }

    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  const navLinks = [
    { name: 'Home', href: '#home', id: 'home' },
    { name: 'How It Works', href: '#how-it-works', id: 'how-it-works' },
    { name: 'Image Analysis', href: '#image-analysis', id: 'image-analysis' },
    { name: 'Map Explorer', href: '#map-explorer', id: 'map-explorer' },
  ]

  const scrollTo = (id) => {
    setMobileMenuOpen(false)
    const element = document.getElementById(id)
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' })
    }
  }

  return (
    <header className={`sticky top-0 z-50 transition-all duration-300 ${
      scrolled 
        ? 'bg-cream/90 dark:bg-dark-graphite/95 backdrop-blur-md shadow-warm-sm dark:shadow-dark-md border-b border-softgrey/60 dark:border-dark-border' 
        : 'bg-ivory/80 dark:bg-dark-charcoal/80 backdrop-blur-sm'
    }`}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-20">
          
          {/* Project Logo & Name */}
          <a 
            href="#home" 
            onClick={(e) => { e.preventDefault(); scrollTo('home'); }}
            className="flex items-center gap-3 group focus:outline-none"
          >
            <div className="w-10 h-10 rounded-xl bg-sage/20 dark:bg-dark-sage/20 border border-sage/30 dark:border-dark-sage/30 flex items-center justify-center text-sage dark:text-dark-sage group-hover:scale-105 transition-transform">
              <Compass className="w-5 h-5 transition-transform group-hover:rotate-45" />
            </div>
            <div className="flex flex-col">
              <span className="font-extrabold text-xl tracking-tight text-charcoal dark:text-dark-warmwhite flex items-center gap-1.5">
                GeoLocate <span className="text-sage dark:text-dark-sage text-sm uppercase px-1.5 py-0.5 rounded bg-sage/10 dark:bg-dark-sage/15 font-mono font-bold tracking-wider">AI</span>
              </span>
              <span className="text-[10px] tracking-wider text-charcoal/60 dark:text-dark-warmwhite/60 font-medium">
                GEOGRAPHICAL INTELLIGENCE
              </span>
            </div>
          </a>

          {/* Desktop Navigation Links */}
          <nav className="hidden md:flex items-center gap-1 lg:gap-2">
            {navLinks.map((link) => {
              const isActive = activeSection === link.id
              return (
                <button
                  key={link.name}
                  onClick={() => scrollTo(link.id)}
                  className={`px-3.5 py-2 rounded-lg text-sm font-medium transition-all ${
                    isActive
                      ? 'text-charcoal dark:text-dark-warmwhite bg-softgrey/50 dark:bg-dark-border/80 font-semibold shadow-xs'
                      : 'text-charcoal/70 dark:text-dark-warmwhite/70 hover:text-charcoal dark:hover:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-graphite'
                  }`}
                >
                  {link.name}
                </button>
              )
            })}
            
            {/* History Link */}
            <button
              onClick={onOpenHistory}
              className="px-3.5 py-2 rounded-lg text-sm font-medium text-charcoal/70 dark:text-dark-warmwhite/70 hover:text-charcoal dark:hover:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-graphite flex items-center gap-1.5 transition-colors"
              title="View Analysis History"
            >
              <History className="w-4 h-4 text-olive dark:text-dark-olive" />
              <span>History</span>
            </button>
          </nav>

          {/* Action Tools & CTA */}
          <div className="hidden sm:flex items-center gap-2.5">
            {/* Theme Toggle (Light / Dark) */}
            <button
              onClick={() => setDarkMode(!darkMode)}
              className="p-2.5 rounded-xl border border-softgrey/80 dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-softblack transition-all shadow-warm-sm"
              aria-label="Toggle Theme"
              title={darkMode ? 'Switch to Warm Light Mode' : 'Switch to Warm Dark Mode'}
            >
              {darkMode ? (
                <Sun className="w-4 h-4 text-dark-olive hover:rotate-45 transition-transform" />
              ) : (
                <Moon className="w-4 h-4 text-sage hover:-rotate-12 transition-transform" />
              )}
            </button>

            {/* Get Started Button */}
            <button
              onClick={() => scrollTo('image-analysis')}
              className="ml-1 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm hover:opacity-95 hover:shadow-warm-md transition-all active:scale-95"
            >
              <span>Get Started</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Mobile Menu Button */}
          <div className="flex md:hidden items-center gap-2">
            <button
              onClick={() => setDarkMode(!darkMode)}
              className="p-2 rounded-lg border border-softgrey dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite"
              aria-label="Toggle Theme"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="p-2 rounded-lg border border-softgrey dark:border-dark-border bg-white dark:bg-dark-graphite text-charcoal dark:text-dark-warmwhite"
              aria-label="Toggle Mobile Menu"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>

        </div>
      </div>

      {/* Mobile Dropdown Menu */}
      {mobileMenuOpen && (
        <div className="md:hidden border-b border-softgrey dark:border-dark-border bg-ivory dark:bg-dark-graphite px-4 pt-2 pb-6 space-y-2 shadow-warm-lg">
          {navLinks.map((link) => (
            <button
              key={link.name}
              onClick={() => scrollTo(link.id)}
              className={`w-full text-left px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                activeSection === link.id
                  ? 'bg-sage/15 dark:bg-dark-sage/20 text-charcoal dark:text-dark-warmwhite font-semibold'
                  : 'text-charcoal/80 dark:text-dark-warmwhite/80 hover:bg-cream dark:hover:bg-dark-charcoal'
              }`}
            >
              {link.name}
            </button>
          ))}
          
          <button
            onClick={() => { setMobileMenuOpen(false); onOpenHistory(); }}
            className="w-full text-left px-4 py-2.5 rounded-lg text-sm font-medium text-charcoal/80 dark:text-dark-warmwhite/80 hover:bg-cream dark:hover:bg-dark-charcoal flex items-center gap-2"
          >
            <History className="w-4 h-4 text-olive" />
            <span>Analysis History</span>
          </button>

          <div className="pt-2">
            <button
              onClick={() => scrollTo('image-analysis')}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl font-semibold bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-sm"
            >
              <span>Analyze an Image</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </header>
  )
}
