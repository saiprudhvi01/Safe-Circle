/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#060A12',
        surface: '#0D1422',
        elevated: '#141D2F',
        border: '#1E293B',
        accent: '#38BDF8',
        danger: '#F43F5E',
        warning: '#F59E0B',
        safe: '#10B981',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      animation: {
        'sos-pulse': 'sosPulse 1.8s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
      keyframes: {
        sosPulse: {
          '0%, 100%': { boxShadow: '0 0 0 0 rgba(244, 63, 94, 0.55)' },
          '50%': { boxShadow: '0 0 0 22px rgba(244, 63, 94, 0)' },
        },
      },
    },
  },
  plugins: [],
};
