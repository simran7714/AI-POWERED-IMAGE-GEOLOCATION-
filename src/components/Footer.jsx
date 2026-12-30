import React from 'react'
import { Compass, Globe2 } from 'lucide-react'

const ENGINE_SPECS = [
  { label: 'EXIF GPS Extractor', value: 'exifr & Pillow (Flask)' },
  { label: 'Vision AI & Validation', value: 'Gemini AI + Places & Geocoding' },
  { label: 'Interactive Map Engine', value: 'Google Maps JS API' },
  { label: 'Spatial Projection', value: 'WGS-84 / Web Mercator' },
  { label: 'Backend & Database', value: 'Flask (Python 3.11) & Supabase' },
]

export default function Footer() {
  return (
    <footer className="bg-cream/80 dark:bg-dark-softblack border-t border-softgrey/80 dark:border-dark-border py-12 transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 lg:gap-10 pb-10 border-b border-softgrey/60 dark:border-dark-border items-start">

          {/* Brand Info */}
          <div className="md:col-span-12 lg:col-span-4 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-sage/20 text-sage dark:text-dark-sage flex items-center justify-center">
                <Compass className="w-5 h-5" />
              </div>
              <span className="font-extrabold text-xl tracking-tight text-charcoal dark:text-dark-warmwhite">
                GeoLocate <span className="text-sage dark:text-dark-sage text-sm font-mono uppercase px-1.5 py-0.5 rounded bg-sage/10 dark:bg-dark-sage/15">AI</span>
              </span>
            </div>

            <p className="text-xs sm:text-sm text-charcoal/70 dark:text-dark-warmwhite/70 max-w-sm leading-relaxed">
              "Upload an Image. Discover Its Location." Advanced geographical intelligence and landmark verification platform designed for spatial discovery.
            </p>

            <div className="flex items-center gap-2 text-xs font-mono text-charcoal/50 dark:text-dark-warmwhite/50">
              <Globe2 className="w-3.5 h-3.5 text-sage" />
              <span>Geodetic Datum: WGS-84 // EPSG:4326</span>
            </div>
          </div>

          {/* Quick Links */}
          <div className="md:col-span-4 lg:col-span-3 space-y-3">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-charcoal dark:text-dark-warmwhite">
              System Navigation
            </h4>
            <ul className="space-y-2 text-xs text-charcoal/70 dark:text-dark-warmwhite/70">
              <li>
                <a href="#home" className="hover:text-sage dark:hover:text-dark-sage transition-colors">
                  Home Overview
                </a>
              </li>
              <li>
                <a href="#how-it-works" className="hover:text-sage dark:hover:text-dark-sage transition-colors">
                  How It Works
                </a>
              </li>
              <li>
                <a href="#image-analysis" className="hover:text-sage dark:hover:text-dark-sage transition-colors">
                  Image Analysis & Upload
                </a>
              </li>
              <li>
                <a href="#map-explorer" className="hover:text-sage dark:hover:text-dark-sage transition-colors">
                  Interactive Map Explorer
                </a>
              </li>
            </ul>
          </div>

          {/* Technology & Protocols */}
          <div className="md:col-span-8 lg:col-span-5 space-y-3">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-charcoal dark:text-dark-warmwhite">
              Engine Specifications
            </h4>
            <dl className="rounded-2xl bg-white/75 dark:bg-dark-graphite/75 border border-softgrey/80 dark:border-dark-border px-4 py-1 divide-y divide-softgrey/50 dark:divide-dark-border/60 shadow-warm-sm">
              {ENGINE_SPECS.map(({ label, value }) => (
                <div key={label} className="py-2 flex flex-wrap sm:flex-nowrap items-baseline justify-between gap-x-4 gap-y-0.5 text-xs">
                  <dt className="text-charcoal/65 dark:text-dark-warmwhite/65 shrink-0">
                    {label}
                  </dt>
                  <dd className="font-mono text-[11px] sm:text-xs font-medium text-charcoal dark:text-dark-warmwhite sm:text-right">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>

        </div>

        {/* Bottom bar */}
        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-charcoal/60 dark:text-dark-warmwhite/60">
          <p>© {new Date().getFullYear()} GeoLocate AI. All rights reserved.</p>
          <p className="flex items-center gap-1 font-mono text-[11px]">
            <span>Engineered for Precision Geographical Intelligence</span>
          </p>
        </div>

      </div>
    </footer>
  )
}
