const brandMix = (percent, color) => `color-mix(in srgb, var(--brand-color-strong, #3b82f6) ${percent}%, ${color})`;

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{html,ts,scss}'],
  prefix: 'tw-',                     // prevents ALL Bootstrap/Tailwind naming conflicts
  // preflight enabled: Bootstrap CDN removed in Phase 5
  theme: {
    screens: {
      // Matches Bootstrap 5 breakpoints exactly
      sm: '576px',
      md: '768px',
      lg: '992px',
      xl: '1200px',
      '2xl': '1400px',
    },
    extend: {
      colors: {
        // The label color: 50-400 for backgrounds and borders, 600 for icons and fills, 700-800 for small text.
        // Dark enough on white for any label color.
        brand: {
          50: brandMix(7, '#ffffff'),
          100: brandMix(13, '#ffffff'),
          200: brandMix(25, '#ffffff'),
          300: brandMix(40, '#ffffff'),
          400: brandMix(65, '#ffffff'),
          500: 'var(--brand-color-strong, #3b82f6)',
          600: 'var(--brand-color-strong, #3b82f6)',
          700: brandMix(65, '#111827'),
          800: brandMix(45, '#111827'),
        },
        body: '#4a5568',
        heading: '#2d3748',
        muted: '#9ca3af',
        success: '#16a34a',
        warning: '#d97706',
        danger: '#ef4444',
        'danger-dark': '#dc2626',
        info: '#0891b2',
        'input-bg': '#f9fafb',
        'input-bg-focus': '#ffffff',
        'input-bg-hover': '#f3f4f6',
        surface: '#ffffff',
        'border-subtle': '#e5e7eb',
        'border-default': '#dee2e6',
      },
      fontFamily: {
        sans: ['var(--font-body)'], // set in styles.scss
        display: ['"Syne"', '"Inter"', '-apple-system', 'sans-serif'], // page and modal titles only, see .page-title in styles.scss
        heading: ['var(--font-heading, "Plus Jakarta Sans")', '"Inter"', '-apple-system', 'sans-serif'],
      },
      borderRadius: {
        // The variables are set on .main-panel in styles.scss. Login, public pages and modals use the fallbacks.
        card: 'var(--card-radius, 12px)',
        'card-mobile': 'var(--card-radius, 8px)',
        input: '8px',
        btn: '8px',
        badge: '12px',
      },
      boxShadow: {
        card: 'var(--card-shadow, 0 1px 3px rgba(0,0,0,0.02), 0 1px 2px rgba(0,0,0,0.04))',
        'card-hover': 'var(--card-shadow-hover, 0 2px 8px rgba(0,0,0,0.04), 0 1px 3px rgba(0,0,0,0.06))',
        dropdown: '0 4px 16px rgba(0,0,0,0.1), 0 2px 4px rgba(0,0,0,0.06)',
        modal: '0 10px 40px rgba(0,0,0,0.3)',
        'focus-ring': '0 0 0 3px rgba(59,130,246,0.1)',
      },
      spacing: {
        'navbar-height': '50px',
        'sidebar-width': '260px',
        'sidebar-collapsed-width': '86px',
        'mobile-nav-height': '72px',
        'card-pad': '20px',
        'card-pad-mobile': '16px',
        'grid-gap': '12px',
        'grid-gap-mobile': '8px',
      },
      zIndex: {
        sidebar: '1000',
        navbar: '1001',
        dropdown: '1050',
        'modal-bd': '1040',
        modal: '1050',
        'mobile-nav': '1100',
        overlay: '9999',
      },
    },
  },
  plugins: [],
};
