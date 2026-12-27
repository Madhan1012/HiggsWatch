import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Injects the exact built static shell + JS/CSS chunk list (including fflate
      // ZIP chunk, excluding server-only hls*.js) and a deterministic build hash
      // into dist/sw.js so iPhone PWA boots 100% offline with Tailscale off.
      {
        name: 'inject-sw-precache-manifest',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(__dirname, 'dist');
          const swPath = path.join(distDir, 'sw.js');
          if (!fs.existsSync(swPath)) return;

          const baseFiles = [
            '/',
            '/index.html',
            '/manifest.json',
            '/icon.svg',
            '/icon-192.png',
            '/icon-512.png',
            '/apple-touch-icon.png',
          ].filter((u) => u === '/' || fs.existsSync(path.join(distDir, u.slice(1))));

          const assetsDir = path.join(distDir, 'assets');
          const assetFiles: string[] = [];
          if (fs.existsSync(assetsDir)) {
            for (const name of fs.readdirSync(assetsDir).sort()) {
              // Exclude Jellyfin HLS chunk (requires live server); keep main bundles + fflate ZIP chunk
              if (/^hls.*\.js$/i.test(name)) continue;
              if (/\.(js|css|woff2?)$/i.test(name)) {
                assetFiles.push(`/assets/${name}`);
              }
            }
          }

          const precacheUrls = [...baseFiles, ...assetFiles];
          let swSource = fs.readFileSync(swPath, 'utf-8');
          const hasher = crypto.createHash('sha256');
          hasher.update(swSource);
          for (const u of precacheUrls) {
            hasher.update(u);
            if (u !== '/') {
              const stat = fs.statSync(path.join(distDir, u.slice(1)));
              hasher.update(String(stat.size));
            }
          }
          const buildHash = hasher.digest('hex').slice(0, 10);

          swSource = swSource
            .replace(/__BUILD_HASH__/g, buildHash)
            .replace(/__PRECACHE_URLS__/g, JSON.stringify(precacheUrls));
          fs.writeFileSync(swPath, swSource, 'utf-8');
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:6021',
          changeOrigin: false,
        },
        '/healthz': {
          target: 'http://127.0.0.1:6021',
          changeOrigin: false,
        },
      },
    },
  };
});
