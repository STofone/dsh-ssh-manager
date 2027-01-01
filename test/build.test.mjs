import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(repoRoot, relative), 'utf8');

test('client bundle keeps the loader factory and entry exports', () => {
  const code = read('lib/client.js');
  assert.match(code, /^window\.__ModuleLoader__\.load\(/);
  assert.match(code, /id: "@stofone\/dsh-ssh-manager"/);
  assert.match(code, /factory: \(require\) =>/);
  assert.match(code, /exports\.apply=/);
  assert.match(code, /exports\.inject=/);
  assert.match(code, /return module\.exports;/);
});

test('client bundle only requires platform-provided React modules', () => {
  const code = read('lib/client.js');
  const required = [...code.matchAll(/require\("([^"]+)"\)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(required)].sort(), ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime']);
  assert.ok(!code.includes('ReactCurrentBatchConfig'), 'react-dom must not be bundled: DSH 0.3 ships React 19 and its internals break React 18 copies');
});

test('panel CSS is scoped to the plugin root and keeps Tailwind utilities', () => {
  const css = read('lib/app.css');
  assert.ok(css.includes('.dsh-ssh-manager-root .flex'), 'scoped flex utility is missing');
  assert.ok(css.includes('.dsh-ssh-manager-root .rounded-md'), 'scoped rounded utility is missing');
  assert.ok(!css.includes('.dsh-ssh-manager-root.flex'), 'utility selector must be a descendant, not compound');
  assert.ok(!css.includes("url('./assets/fonts"), 'font assets must be inlined into the stylesheet');
  assert.ok(css.includes('data:font/woff2'), 'inlined font data is missing');
});
