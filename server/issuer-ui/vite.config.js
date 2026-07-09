const { defineConfig } = require('vite');
const react = require('@vitejs/plugin-react');
const path = require('node:path');

const sampleOnlyBuild = process.env.ISSUER_BUILD_MODE === 'sample_only';

function source(name) {
  return path.resolve(__dirname, 'src', name);
}

module.exports = defineConfig({
  root: __dirname,
  base: '/issuer/',
  plugins: [
    react(),
    {
      name: 'issuer-build-entry',
      resolveId(id) {
        return id === 'virtual:issuer-build-entry' ? '\0virtual:issuer-build-entry' : null;
      },
      load(id) {
        if (id !== '\0virtual:issuer-build-entry') return null;
        return sampleOnlyBuild
          ? 'import "/src/sample-main.jsx";'
          : 'import "/src/main.jsx";';
      }
    }
  ],
  define: {
    __SAMPLE_ONLY_BUILD__: JSON.stringify(sampleOnlyBuild)
  },
  resolve: {
    alias: sampleOnlyBuild ? [
      { find: /^\.\/workbench-modules\.jsx$/, replacement: source('sample-workbench-modules.jsx') },
      { find: /^\.\/support-modules\.jsx$/, replacement: source('sample-support-modules.jsx') },
      { find: /^\.\/governance-center\.jsx$/, replacement: source('sample-governance-center.jsx') }
    ] : []
  },
  build: {
    outDir: path.resolve(__dirname, '../public/issuer-app'),
    emptyOutDir: true,
    manifest: true,
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /node_modules[\\/](react|react-dom)[\\/]/, priority: 30 },
            { name: 'icons-vendor', test: /node_modules[\\/]tdesign-icons-react[\\/]/, priority: 25 },
            { name: 'tdesign-vendor', test: /node_modules[\\/]tdesign-react[\\/]/, priority: 20 },
            { name: 'xlsx-vendor', test: /node_modules[\\/]xlsx[\\/]/, priority: 15 }
          ]
        }
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      '/admin': 'http://127.0.0.1:8787',
      '/issuer/api': 'http://127.0.0.1:8787',
      '/issuer/events': 'http://127.0.0.1:8787',
      '/v1': 'http://127.0.0.1:8787'
    }
  }
});
