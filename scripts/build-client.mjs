import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { repoRoot, upstreamUiRoot, upstreamPatches, dshCssVirtual } from './vite-plugins.mjs';

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const minify = !process.argv.includes('--no-minify');
const outDir = path.join(repoRoot, '.build/client');
const cssFile = path.join(repoRoot, 'lib/app.css');
const outFile = path.join(repoRoot, 'lib/client.js');

if (!fs.existsSync(cssFile)) {
  throw new Error('[build:client] lib/app.css is missing; run "npm run build:css" first.');
}

await build({
  root: upstreamUiRoot,
  configFile: false,
  logLevel: 'warn',
  publicDir: false,
  plugins: [upstreamPatches(), dshCssVirtual(cssFile), react()],
  resolve: {
    alias: { '@': path.join(upstreamUiRoot, 'src') },
    dedupe: ['react', 'react-dom'],
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    minify,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      input: path.join(repoRoot, 'src/client/index.tsx'),
      preserveEntrySignatures: 'strict',
      external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
      output: {
        format: 'cjs',
        exports: 'named',
        inlineDynamicImports: true,
        entryFileNames: 'client.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});

const code = fs.readFileSync(path.join(outDir, 'client.js'), 'utf8');
if (/^\s*(import|export)\s/m.test(code)) {
  throw new Error('[build:client] output still contains ESM syntax; the DSH client loader needs a CJS factory.');
}
if (/ReactCurrentBatchConfig|react-dom\.production/.test(code)) {
  throw new Error('[build:client] react-dom was bundled into the client; it must come from the DSH loader (React 19 host breaks bundled React 18 internals).');
}
const required = [...code.matchAll(/require\(["']([^"']+)["']\)/g)].map((match) => match[1]).sort();
for (const mod of ['react', 'react/jsx-runtime', 'react-dom/client']) {
  if (!required.includes(mod)) {
    throw new Error(`[build:client] expected ${mod} to be an external require, got ${JSON.stringify([...new Set(required)])}`);
  }
}
const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${code}
    return module.exports;
  }
});
`;
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, wrapped);
console.log(`[build:client] ${path.relative(repoRoot, outFile)} ${wrapped.length} chars, ${(wrapped.length / 1024).toFixed(0)} KiB`);
