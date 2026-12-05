import React from 'react'
import { 
  Upload, 
  BrainCircuit, 
  Search, 
  MapPin, 
  Navigation,
  ArrowRight
} from 'lucide-react'

export default function HowItWorks() {
  const steps = [
    {
      step: '01',
      title: 'Upload Image',
      description: 'Upload a photograph of a real-world place.',
      icon: Upload,
      detail: 'Supports JPG, PNG, WEBP with embedded EXIF or raw visual features.'
    },
    {
      step: '02',
      title: 'AI Image Analysis',
      description: 'The system examines visual features, landmarks, signboards, architecture and other available clues.',
      icon: BrainCircuit,
      detail: 'Deep neural models analyze architectural styles, terrain, and contextual clues.'
    },
    {
      step: '03',
      title: 'Place Identification',
      description: 'The system searches for a matching landmark or possible real-world place.',
      icon: Search,
      detail: 'Cross-references regional spatial indexes, global databases, and landmarks.'
    },
    {
      step: '04',
      title: 'Location Retrieval',
      description: 'Retrieve verified geographical coordinates and relevant place information when a reliable match is found.',
      icon: MapPin,
      detail: 'Retrieves high-precision WGS-84 latitude, longitude, and territorial taxonomy.'
    },
    {
      step: '05',
      title: 'Map Visualization',
      description: 'Display the identified location on an interactive map and provide directions.',
      icon: Navigation,
      detail: 'Explores location on interactive GIS map with turn-by-turn routing.'
    }
  ]

  return (
    <section id="how-it-works" className="py-16 md:py-24 bg-cream/50 dark:bg-dark-graphite/40 border-y border-softgrey/60 dark:border-dark-border relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Section Header */}
        <div className="text-center max-w-3xl mx-auto mb-16 space-y-4">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sage/10 dark:bg-dark-sage/15 border border-sage/20 dark:border-dark-sage/30 text-sage dark:text-dark-sage text-xs font-semibold uppercase tracking-wider">
            Operational Intelligence Workflow
          </div>
          <h2 className="text-3xl sm:text-4xl font-extrabold text-charcoal dark:text-dark-warmwhite tracking-tight">
            How GeoLocate AI Operates
          </h2>
          <p className="text-base sm:text-lg text-charcoal/70 dark:text-dark-warmwhite/70">
            A sequential 5-step intelligence pipeline transforming raw image pixels into verified geospatial coordinates.
          </p>
        </div>

        {/* 5 Connected Step Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-6 relative">
          
          {steps.map((item, index) => {
            const Icon = item.icon
            return (
              <div 
                key={item.step}
                className="group relative flex flex-col justify-between p-6 rounded-2xl bg-white dark:bg-dark-graphite border border-softgrey/80 dark:border-dark-border shadow-warm-sm hover:shadow-warm-md hover:-translate-y-1 transition-all duration-300"
              >
                {/* Step Number & Connector Line */}
                <div className="flex items-center justify-between mb-5">
                  <div className="w-12 h-12 rounded-xl bg-ivory dark:bg-dark-charcoal border border-softgrey dark:border-dark-border flex items-center justify-center text-sage dark:text-dark-sage group-hover:bg-sage group-hover:text-white dark:group-hover:bg-dark-sage dark:group-hover:text-dark-charcoal transition-all">
                    <Icon className="w-6 h-6" />
                  </div>
                  <span className="font-mono text-2xl font-black text-charcoal/20 dark:text-dark-warmwhite/20 group-hover:text-sage/60 dark:group-hover:text-dark-sage/60 transition-colors">
                    {item.step}
                  </span>
                </div>

                {/* Content */}
                <div className="space-y-2">
                  <span className="text-xs font-mono font-semibold tracking-wider uppercase text-olive dark:text-dark-olive block">
                    Step {item.step}
                  </span>
                  <h3 className="text-lg font-bold text-charcoal dark:text-dark-warmwhite">
                    {item.title}
                  </h3>
                  <p className="text-sm text-charcoal/75 dark:text-dark-warmwhite/75 leading-relaxed">
                    {item.description}
                  </p>
                </div>

                {/* Technical Micro-detail */}
                <div className="mt-5 pt-4 border-t border-softgrey/40 dark:border-dark-border/60">
                  <span className="text-[11px] text-charcoal/55 dark:text-dark-warmwhite/55 italic block leading-tight">
                    {item.detail}
                  </span>
                </div>

                {/* Flow indicator for desktop (except last) */}
                {index < steps.length - 1 && (
                  <div className="hidden lg:flex absolute -right-3 top-1/2 -translate-y-1/2 z-20 w-6 h-6 rounded-full bg-cream dark:bg-dark-charcoal border border-softgrey dark:border-dark-border items-center justify-center text-charcoal/40 dark:text-dark-warmwhite/40 shadow-xs">
                    <ArrowRight className="w-3 h-3" />
                  </div>
                )}
              </div>
            )
          })}

        </div>

        {/* Workflow Summary Banner */}
        <div className="mt-12 p-4 sm:p-5 rounded-2xl bg-white/70 dark:bg-dark-charcoal/70 border border-softgrey/80 dark:border-dark-border flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-sage/20 text-sage dark:text-dark-sage flex items-center justify-center shrink-0">
              <Navigation className="w-4 h-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-charcoal dark:text-dark-warmwhite">
                Standardized Intelligence Pipeline
              </p>
              <p className="text-xs text-charcoal/60 dark:text-dark-warmwhite/60">
                Upload Image → Analyze Image → Identify Place → Retrieve Location → Display on Map → Get Directions
              </p>
            </div>
          </div>
          <a
            href="#image-analysis"
            className="text-xs font-semibold font-mono text-sage dark:text-dark-sage hover:underline flex items-center gap-1"
          >
            <span>Execute Analysis</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </a>
        </div>

      </div>
    </section>
  )
}
