import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import selectorParser from 'postcss-selector-parser';
import { repoRoot, upstreamUiRoot } from './vite-plugins.mjs';

const ROOT_CLASS = 'dsh-ssh-manager-root';
const entryCss = path.join(repoRoot, 'src/client/entry.css');
const uiSrc = path.join(upstreamUiRoot, 'src');
const outFile = path.join(repoRoot, 'lib/app.css');

/** Keep every upstream selector inside the panel's own root element. */
function scopeToRoot() {
  return {
    postcssPlugin: 'dsh-ssh-manager-scope',
    Rule(rule) {
      const parent = rule.parent;
      if (parent && parent.type === 'atrule' && /keyframes$/i.test(parent.name)) return;
      if (!rule.selector) return;
      rule.selector = selectorParser(selectors => {
        selectors.each(selector => {
          const nodes = selector.nodes;
          if (!nodes.length) return;
          const first = nodes[0];
          if (first.type === 'class' && first.value.startsWith('dsh-ssh-manager-')) return;
          if (first.type === 'class' && first.value === 'dark') {
            selector.prepend(selectorParser.className({ value: ROOT_CLASS }));
            return;
          }
          if (first.type === 'pseudo' && first.value === ':root') {
            first.replaceWith(selectorParser.className({ value: ROOT_CLASS }));
            return;
          }
          if (first.type === 'tag' && (first.value === 'html' || first.value === 'body')) {
            first.replaceWith(selectorParser.className({ value: ROOT_CLASS }));
            return;
          }
          selector.prepend(selectorParser.combinator({ value: ' ' }));
          selector.prepend(selectorParser.className({ value: ROOT_CLASS }));
        });
      }).processSync(rule.selector);
    },
  };
}
scopeToRoot.postcssPlugin = 'dsh-ssh-manager-scope';

const MIME = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

/**
 * Vite rewrites asset URLs, but this CSS is compiled without Vite. Inline the
 * few fonts referenced by globals.css so the bundle stays self-contained.
 */
function inlineAssets() {
  const entryDir = path.dirname(entryCss);
  return {
    postcssPlugin: 'dsh-ssh-manager-inline-assets',
    Declaration(decl) {
      if (!decl.value.includes('url(')) return;
      decl.value = decl.value.replace(/url\((['"]?)([^'")]+)\1\)/g, (match, _quote, rawUrl) => {
        if (/^(data:|https?:|#)/i.test(rawUrl)) return match;
        const fromEntry = path.resolve(entryDir, rawUrl);
        const fromUi = path.resolve(uiSrc, rawUrl);
        const file = fs.existsSync(fromEntry) ? fromEntry : fromUi;
        if (!fs.existsSync(file)) return match;
        const mime = MIME[path.extname(file).slice(1).toLowerCase()];
        if (!mime) return match;
        const data = fs.readFileSync(file).toString('base64');
        return `url("data:${mime};base64,${data}")`;
      });
    },
  };
}
inlineAssets.postcssPlugin = 'dsh-ssh-manager-inline-assets';

const input = fs.readFileSync(entryCss, 'utf8');
const result = await postcss([
  tailwindcss({ base: upstreamUiRoot }),
  inlineAssets(),
  scopeToRoot(),
]).process(input, { from: entryCss });

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, result.css);
const warnings = result.warnings().map(warning => warning.toString());
for (const warning of warnings) console.warn(warning);
console.log(`[build:css] ${path.relative(repoRoot, outFile)} ${result.css.length} chars, ${(result.css.length / 1024).toFixed(0)} KiB`);
