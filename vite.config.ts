import { defineConfig, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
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
        this.emitFile({type:'asset',fileName:'stockfish-19.COPYING.txt',source:build.stockfishLicense});
        this.emitFile({type:'asset',fileName:'stockfish-19.SOURCE.md',source:build.stockfishSource});
        this.emitFile({type:'asset',fileName:'stockfish-js-19.0.1-source.tar.gz',source:build.stockfishArchive});
        this.emitFile({type:'asset',fileName:'sf19-schrodinger.patch',source:build.stockfishPatch});
        this.emitFile({type:'asset',fileName:'build.sh',source:build.stockfishBuild});
        this.emitFile({type:'asset',fileName:'stockfish-js.package-lock.json',source:build.stockfishBuildLock});
        this.emitFile({type:'asset',fileName:'nn-61e7af4bb97d.nnue',source:build.stockfishNetwork});
        this.emitFile({type: 'asset', fileName: 'build-info.json', source: JSON.stringify({
          ...build.identity, branch: build.branch,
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
      workbox: {globPatterns:['**/*.{js,css,html,ico,png,svg,webmanifest,wasm,txt,md}']},
      manifest: {
        name: "Schrödinger's Chess",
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
