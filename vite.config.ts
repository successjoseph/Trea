import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Firebase is imported straight from gstatic.com by URL in src/core/fb.js
// (see that file's header). Vite leaves absolute-URL imports untouched, so
// no extra config is needed to keep that working through the dev server
// and the production build.
export default defineConfig({
    plugins: [react()],
    server: {
        port: 5173,
        // The API runs as Vercel functions, which the Vite dev server cannot
        // serve. Send /api calls to the live deployment (same Firebase project).
        proxy: {
            '/api': { target: 'https://trea-ten.vercel.app', changeOrigin: true }
        }
    },
    build: {
        outDir: 'dist',
        sourcemap: true
    }
});
