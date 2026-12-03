// Tailwind v4 only processes CSS files that `@import "tailwindcss"`; today that's
// just the next-admin stylesheet. The app's globals.css is plain CSS.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

export default config;
