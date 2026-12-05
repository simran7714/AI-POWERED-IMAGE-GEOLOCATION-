import React from 'react'
import { 
  Compass, 
  MapPin, 
  ArrowRight, 
  Layers, 
  Cpu, 
  Globe2, 
  Crosshair, 
  Scan, 
  ShieldCheck, 
  Navigation 
} from 'lucide-react'

export default function Hero({ onAnalyzeClick, onHowItWorksClick }) {
  return (
    <section id="home" className="relative pt-6 pb-16 md:pt-12 md:pb-24 overflow-hidden">
      {/* Background Subtle Contour Pattern */}
      <div className="absolute inset-0 bg-topo-pattern opacity-40 pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-8 items-center">
          
          {/* LEFT SIDE: Heading, Description & CTA */}
          <div className="lg:col-span-7 flex flex-col justify-center text-left space-y-6">
            
            {/* Tagline Badge */}
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-cream dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-sm w-fit">
              <span className="w-2 h-2 rounded-full bg-sage dark:bg-dark-sage animate-ping" />
              <span className="text-xs font-semibold tracking-wide uppercase text-charcoal/80 dark:text-dark-warmwhite/90">
                Upload an Image. Discover Its Location.
              </span>
            </div>

            {/* Main Heading */}
            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-charcoal dark:text-dark-warmwhite leading-[1.12]">
              Discover the{' '}
              <span className="relative inline-block text-sage dark:text-dark-sage">
                Real-World
                <svg className="absolute -bottom-2 left-0 w-full h-2.5 text-olive/30 dark:text-dark-olive/40" viewBox="0 0 100 20" preserveAspectRatio="none">
                  <path d="M0 15 Q 50 0 100 15" stroke="currentColor" strokeWidth="4" fill="none" />
                </svg>
              </span>{' '}
              Location Behind Every Image.
            </h1>

            {/* Description */}
            <p className="text-lg sm:text-xl text-charcoal/75 dark:text-dark-warmwhite/75 leading-relaxed max-w-2xl font-normal">
              Upload a photograph and let intelligent image analysis help identify the place, discover its geographical location, and explore it on an interactive map.
            </p>

            {/* CTA Buttons */}
            <div className="pt-2 flex flex-wrap items-center gap-4">
              <button
                onClick={onAnalyzeClick}
                className="inline-flex items-center justify-center gap-2.5 px-6 py-3.5 rounded-xl text-base font-semibold bg-sage dark:bg-dark-sage text-white dark:text-dark-charcoal shadow-warm-md hover:shadow-warm-lg hover:-translate-y-0.5 transition-all group"
              >
                <span>Analyze an Image</span>
                <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-1" />
              </button>

              <button
                onClick={onHowItWorksClick}
                className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl text-base font-medium border border-softgrey dark:border-dark-border bg-white/70 dark:bg-dark-graphite/70 text-charcoal dark:text-dark-warmwhite hover:bg-cream dark:hover:bg-dark-graphite transition-all shadow-warm-sm"
              >
                <span>Explore How It Works</span>
              </button>
            </div>

            {/* Feature Pills */}
            <div className="pt-6 border-t border-softgrey/70 dark:border-dark-border/80 grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="flex items-center gap-2 text-xs font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                <Scan className="w-4 h-4 text-sage dark:text-dark-sage shrink-0" />
                <span>EXIF Extraction</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                <Cpu className="w-4 h-4 text-olive dark:text-dark-olive shrink-0" />
                <span>Visual Clue Analysis</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                <Globe2 className="w-4 h-4 text-sage dark:text-dark-sage shrink-0" />
                <span>WGS-84 Coordinates</span>
              </div>
              <div className="flex items-center gap-2 text-xs font-medium text-charcoal/70 dark:text-dark-warmwhite/70">
                <Navigation className="w-4 h-4 text-olive dark:text-dark-olive shrink-0" />
                <span>Interactive Routing</span>
              </div>
            </div>

          </div>

          {/* RIGHT SIDE: Elegant Geographical Visualization */}
          <div className="lg:col-span-5 relative flex items-center justify-center p-4">
            
            {/* Visual Radar Card Container with unclipped floating badges */}
            <div className="relative w-full max-w-md aspect-square">
              
              {/* Inner card with overflow-hidden for radar sweep and contours */}
              <div className="w-full h-full rounded-3xl p-6 bg-gradient-to-br from-cream/90 to-white/95 dark:from-dark-graphite/90 dark:to-dark-softblack/95 border border-softgrey/90 dark:border-dark-border shadow-warm-xl dark:shadow-dark-lg backdrop-blur-xl flex flex-col justify-between overflow-hidden relative">
                
                {/* Decorative Topographical Contour Curves */}
                <svg className="absolute inset-0 w-full h-full opacity-35 dark:opacity-20 pointer-events-none" viewBox="0 0 400 400">
                  <circle cx="200" cy="200" r="180" fill="none" stroke="#82947C" strokeWidth="1" strokeDasharray="3 3" />
                  <circle cx="200" cy="200" r="140" fill="none" stroke="#A6AA87" strokeWidth="1" />
                  <circle cx="200" cy="200" r="100" fill="none" stroke="#82947C" strokeWidth="1" strokeDasharray="6 4" />
                  <circle cx="200" cy="200" r="60" fill="none" stroke="#A6AA87" strokeWidth="1" />
                  <path d="M 50 120 Q 150 200 350 160" fill="none" stroke="#82947C" strokeWidth="0.75" />
                  <path d="M 30 260 Q 200 180 370 290" fill="none" stroke="#A6AA87" strokeWidth="0.75" />
                  <line x1="200" y1="20" x2="200" y2="380" stroke="#82947C" strokeWidth="0.5" strokeDasharray="4 4" />
                  <line x1="20" y1="200" x2="380" y2="200" stroke="#82947C" strokeWidth="0.5" strokeDasharray="4 4" />
                </svg>

                {/* Animated Radar Sweep Cone */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-[320px] h-[320px] rounded-full relative overflow-hidden">
                    <div 
                      className="absolute inset-0 origin-center animate-radar opacity-20 dark:opacity-25"
                      style={{
                        background: 'conic-gradient(from 0deg, transparent 0deg, transparent 270deg, rgba(130, 148, 124, 0.4) 360deg)'
                      }}
                    />
                  </div>
                </div>

                {/* Top HUD Row */}
                <div className="relative z-10 flex items-center justify-between">
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-ivory/80 dark:bg-dark-charcoal/80 border border-softgrey/80 dark:border-dark-border text-[11px] font-mono text-charcoal/80 dark:text-dark-warmwhite/80">
                    <Crosshair className="w-3.5 h-3.5 text-sage animate-spin" style={{ animationDuration: '8s' }} />
                    <span>GEO-RADAR // ACTIVE</span>
                  </div>
                  <div className="px-2.5 py-1 rounded-md bg-sage/15 dark:bg-dark-sage/20 text-sage dark:text-dark-sage text-[11px] font-mono font-semibold">
                    WGS-84 CALIBRATED
                  </div>
                </div>

                {/* Center Map Target & Reticle */}
                <div className="relative z-10 my-auto flex flex-col items-center justify-center text-center">
                  <div className="relative flex items-center justify-center">
                    <div className="w-16 h-16 rounded-full bg-sage/15 dark:bg-dark-sage/15 border border-sage/40 dark:border-dark-sage/40 flex items-center justify-center animate-pulse-slow">
                      <div className="w-9 h-9 rounded-full bg-sage/30 dark:bg-dark-sage/30 flex items-center justify-center">
                        <MapPin className="w-5 h-5 text-sage dark:text-dark-sage" />
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 px-3 py-1 rounded-full bg-white/70 dark:bg-dark-charcoal/80 border border-softgrey/60 dark:border-dark-border shadow-xs">
                    <p className="text-xs font-mono text-charcoal/70 dark:text-dark-warmwhite/70">
                      TARGET LOCATOR READY
                    </p>
                  </div>
                </div>

                {/* Bottom HUD Coordinate Labels */}
                <div className="relative z-10 grid grid-cols-2 gap-2 pt-2">
                  <div className="p-2.5 rounded-xl bg-ivory/90 dark:bg-dark-charcoal/90 border border-softgrey/80 dark:border-dark-border">
                    <span className="text-[10px] font-mono uppercase text-charcoal/50 dark:text-dark-warmwhite/50 block">Spatial Datum</span>
                    <span className="text-xs font-mono font-semibold text-charcoal dark:text-dark-warmwhite">EPSG:4326 // GEO</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-ivory/90 dark:bg-dark-charcoal/90 border border-softgrey/80 dark:border-dark-border">
                    <span className="text-[10px] font-mono uppercase text-charcoal/50 dark:text-dark-warmwhite/50 block">Scan Resolution</span>
                    <span className="text-xs font-mono font-semibold text-charcoal dark:text-dark-warmwhite">High Precision</span>
                  </div>
                </div>

              </div>

              {/* Floating Status Badges — positioned outside the overflow-hidden layer so they are never clipped */}
              <div className="absolute -top-3.5 -right-3.5 z-20 px-3.5 py-1.5 rounded-xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-lg flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-sage animate-ping" />
                <span className="text-xs font-semibold text-charcoal dark:text-dark-warmwhite">Landmark Detection: Active</span>
              </div>

              <div className="absolute -bottom-3.5 -left-3.5 z-20 px-3.5 py-1.5 rounded-xl bg-white dark:bg-dark-graphite border border-softgrey dark:border-dark-border shadow-warm-lg flex items-center gap-2">
                <Layers className="w-3.5 h-3.5 text-olive dark:text-dark-olive" />
                <span className="text-xs font-semibold text-charcoal dark:text-dark-warmwhite">Coordinate Grid: Standby</span>
              </div>

            </div>

          </div>

        </div>
      </div>
    </section>
  )
}
