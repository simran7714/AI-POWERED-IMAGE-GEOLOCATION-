/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Light Mode palette
        ivory: '#F7F5EF',
        cream: '#EEECE4',
        charcoal: '#252722',
        sage: '#82947C',
        olive: '#A6AA87',
        softgrey: '#D9D9D1',
        
        // Dark Mode palette
        dark: {
          charcoal: '#242621',
          graphite: '#30332D',
          softblack: '#1D1F1B',
          warmwhite: '#F4F2EA',
          sage: '#A2B49A',
          olive: '#B5B48C',
          border: '#383C34'
        }
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace']
      },
      boxShadow: {
        'warm-sm': '0 1px 3px rgba(37, 39, 34, 0.06), 0 1px 2px rgba(37, 39, 34, 0.04)',
        'warm-md': '0 4px 12px rgba(37, 39, 34, 0.08), 0 2px 4px rgba(37, 39, 34, 0.04)',
        'warm-lg': '0 10px 25px -3px rgba(37, 39, 34, 0.1), 0 4px 6px -2px rgba(37, 39, 34, 0.05)',
        'warm-xl': '0 20px 35px -5px rgba(37, 39, 34, 0.12), 0 10px 10px -5px rgba(37, 39, 34, 0.04)',
        'dark-md': '0 4px 14px rgba(0, 0, 0, 0.4), 0 2px 5px rgba(0, 0, 0, 0.3)',
        'dark-lg': '0 12px 30px rgba(0, 0, 0, 0.5), 0 4px 8px rgba(0, 0, 0, 0.3)'
      }
    },
  },
  plugins: [],
}
