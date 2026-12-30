import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function githubPagesNoJekyll(): Plugin {
  return {
    name: 'anomapay-gh-pages-nojekyll',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '.nojekyll', source: '' });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), githubPagesNoJekyll()],
  // See web/src/lib/switches.ts. Off unless a build asks for it by name.
  define: { __PAY_FROM_WALLET__: JSON.stringify(process.env.PAY_FROM_WALLET === 'on') },
  build: {
    outDir: '../docs',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
        },
      },
    },
  },
  // Required by @anomaorg/anoma-app-sdk so @anomaorg/arm-bindings resolves index_bg.wasm via import.meta.url
  optimizeDeps: {
    exclude: ['@anomaorg/arm-bindings'],
  },
  server: {
    fs: {
      allow: ['..'],
    },
  },
});
