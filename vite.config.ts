import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { multiplayerProtocol } from './src/multiplayer/protocolVersion.ts';
import { buildProvenance } from './src/ai/buildProvenance.mjs';

const build = buildProvenance();

export default defineConfig({
  define: {
    __SCHRODINGER_BUILD__: JSON.stringify(build.identity),
  },
  plugins: [
    {
      name: 'schrodinger-deployment-identity',
      apply: 'build',
      generateBundle() {
        for (const asset of build.fairySource) this.emitFile({type:'asset',fileName:'fairy-source/'+asset.name,source:asset.bytes});
        this.emitFile({type: 'asset', fileName: 'build-info.json', source: JSON.stringify({
          ...build.identity, branch: build.branch, multiplayerProtocol,
        })});
      },
    },
    {
      name: 'schrodinger-refresh-build-identity',
      apply: 'serve',
      async handleHotUpdate({ file, server }) {
        if (build.sources.includes(normalizePath(file))) {
          await server.restart();
          return [];
        }
      },
    },
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {globPatterns:['**/*.{js,css,html,ico,png,svg,webmanifest,wasm}'],globIgnores:['fairy-source/**', '**/ai.worker-*', '**/fairy-schrodinger-*'], runtimeCaching:[{urlPattern:/\/assets\/(?:ai\.worker|fairy-schrodinger)-[^/]+$/,handler:'CacheFirst',options:{cacheName:'fairy-engine',expiration:{maxEntries:6,maxAgeSeconds:2592000}}}]},
      manifest: {
        name: "Schr?dinger's Chess",
        short_name: 'Schrodinger Chess',
        description: 'Human versus AI chess with hidden movement powers.',
        theme_color: '#1d2733',
        background_color: '#101820',
        display: 'standalone',
        start_url: '/'
      }
    })
  ]
});
