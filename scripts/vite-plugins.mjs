import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const upstreamUiRoot = path.join(repoRoot, 'upstream/ui');

const VIRTUAL_CSS = 'virtual:dsh-ssh-manager-css';
const VIRTUAL_PORTAL = 'virtual:dsh-ssh-manager-portal';
const VIRTUAL_FILES = 'virtual:dsh-ssh-manager-files';
const PORTAL_IMPORT = `import { usePortalContainer } from '${VIRTUAL_PORTAL}';`;
const FILES_IMPORT = `import { triggerBrowserDownload, uploadDroppedItems } from '${VIRTUAL_FILES}';`;
const PORTAL_FILES = new Set([
  'src/components/ui/select.tsx',
  'src/components/ui/popover.tsx',
  'src/components/ui/context-menu.tsx',
  'src/components/ui/dialog.tsx',
  'src/components/ui/alert-dialog.tsx',
  'src/components/ui/dropdown-menu.tsx',
  'src/components/ui/tooltip.tsx',
]);

function fail(file, message) {
  throw new Error(`[upstream patch] ${file}: ${message}`);
}

function replaceCount(code, search, replacement, expected, file) {
  const parts = code.split(search);
  const count = parts.length - 1;
  if (count !== expected) {
    fail(file, `expected ${expected} occurrence(s) of ${JSON.stringify(search)}, found ${count}. Upstream likely changed; update scripts/vite-plugins.mjs.`);
  }
  return parts.join(replacement);
}

function relativeSource(id) {
  if (!id || id.startsWith('\0')) return undefined;
  const clean = id.split('?')[0];
  const rel = path.relative(upstreamUiRoot, clean);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

function patchPortalFile(code, file) {
  if (!code.includes(PORTAL_IMPORT)) {
    code = `${PORTAL_IMPORT}\n${code}`;
  }
  const pattern = /<([A-Za-z][A-Za-z0-9]*)\.Portal(\s|>)/g;
  let count = 0;
  code = code.replace(pattern, (_match, component, gap) => {
    count += 1;
    return `<${component}.Portal container={usePortalContainer()}${gap}`;
  });
  if (count === 0) {
    fail(file, 'no Radix Portal opening tag found; cannot attach the embedded portal container.');
  }
  return code;
}

const PATCHES = {
  'src/App.tsx'(code) {
    return replaceCount(
      code,
      'flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground',
      'flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground',
      1,
      'src/App.tsx',
    );
  },

  'src/stores/theme.ts'(code) {
    code = replaceCount(
      code,
      `function systemPrefers(): 'light' | 'dark' {
  try {
    return query().matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}`,
      `function systemPrefers(): 'light' | 'dark' {
  try {
    if (document.body?.hasAttribute('data-ds-dark-theme')) return 'dark';
    const source = document.documentElement.getAttribute('data-ds-theme-source');
    if (source === 'dark') return 'dark';
    if (source === 'light') return 'light';
    return query().matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}`,
      1,
      'src/stores/theme.ts',
    );
    code = replaceCount(
      code,
      `function apply(resolved: 'light' | 'dark') {
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  // Tells the browser to draw its own scrollbars and form controls to match,
  // which is the difference between a dark page and a dark application.
  document.documentElement.style.colorScheme = resolved;
}`,
      `function apply(resolved: 'light' | 'dark') {
  const root = document.querySelector<HTMLElement>('[data-dsh-ssh-manager-root]');
  if (!root) return;
  root.classList.toggle('dark', resolved === 'dark');
  // Tells the browser to draw its own scrollbars and form controls to match,
  // which is the difference between a dark page and a dark application.
  root.style.colorScheme = resolved;
}`,
      1,
      'src/stores/theme.ts',
    );
    return code;
  },

  'src/lib/i18n.ts'(code) {
    return replaceCount(
      code,
      'document.documentElement.lang = language;',
      "document.querySelector<HTMLElement>('[data-dsh-ssh-manager-root]')?.setAttribute('lang', language);",
      2,
      'src/lib/i18n.ts',
    );
  },

  'src/lib/api.ts'(code) {
    code = replaceCount(
      code,
      'return `${path}?${query}`;',
      'return `/dsh-ssh-manager${path}?${query}`;',
      1,
      'src/lib/api.ts',
    );
    return replaceCount(
      code,
      `  reveal: (path: string) => post('/api/local/reveal', { path }),
};`,
      `  reveal: (path: string) => post('/api/local/reveal', { path }),

  /** Browser drag-and-drop: an extension over upstream, backed by dsh-ssh-manager's proxy. */
  upload: async (path: string, file: Blob): Promise<void> => {
    const response = await fetch(url('/api/local/upload', { path }), { method: 'POST', body: file });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? response.statusText);
  },

  /** Stream a file from the control-plane machine to the browser. */
  downloadUrl: (path: string) => url('/api/local/read', { path }),
};`,
      1,
      'src/lib/api.ts',
    );
  },

  'src/pages/FilesPage.tsx'(code) {
    if (!code.includes(FILES_IMPORT)) code = `${FILES_IMPORT}\n${code}`;
    code = replaceCount(
      code,
      "import 'allotment/dist/style.css';",
      '',
      1,
      'src/pages/FilesPage.tsx',
    );
    code = replaceCount(
      code,
      `  const open = (side: Side) => (file: FileItem) => {
    if (file.isDirectory) return void load(side, file.path);
    if (side === 'remote') window.open(remote.downloadUrl(server, file.path), '_blank');
  };`,
      `  const open = (side: Side) => (file: FileItem) => {
    if (file.isDirectory) return void load(side, file.path);
    window.open(side === 'remote' ? remote.downloadUrl(server, file.path) : local.downloadUrl(file.path), '_blank');
  };`,
      1,
      'src/pages/FilesPage.tsx',
    );
    return replaceCount(
      code,
      `    onDropFiles: (items: FileItem[], destination?: string) =>
      send(side === 'local' ? 'remote' : 'local')(items, destination),`,
      `    onDropFiles: (items: FileItem[], destination?: string) =>
      send(side === 'local' ? 'remote' : 'local')(items, destination),
    // Browser native file drop: upstream FilePane supports it but FilesPage
    // never wired it for the web build. Upload from the browser to whichever
    // pane the files were dropped on (local = control-plane machine/container).
    onNativeFileDrop: (dropped: File[], destination?: string) => {
      const targetDir = destination || pathsRef.current[side];
      void (async () => {
        try {
          for (const file of dropped) {
            const target = joinPath(targetDir, file.name);
            if (side === 'local') await local.upload(target, file);
            else await remote.upload(server, target, file);
          }
          await load(side, pathsRef.current[side]);
        } catch (e) {
          setError((e as Error).message);
        }
      })();
    },
    onNativeItemsDrop: (items: DataTransferItem[], destination?: string) => {
      const targetDir = destination || pathsRef.current[side];
      if (!targetDir) return;
      void (async () => {
        try {
          await uploadDroppedItems(items, targetDir, {
            join: joinPath,
            mkdir: async (target) => {
              if (side === 'local') await local.mkdir(target);
              else await remote.mkdir(server, target);
            },
            upload: async (target, file) => {
              if (side === 'local') await local.upload(target, file);
              else await remote.upload(server, target, file);
            },
            onProgress: (done, total, file) => setTransfer({
              type: 'transfer', id: 'browser-drop', direction: 'upload', server,
              done, total, state: 'progress', file,
            }),
          });
          await load(side, pathsRef.current[side]);
          setTransfer(null);
        } catch (e) {
          setTransfer(null);
          setError((e as Error).message);
        }
      })();
    },
    onCompress: (items: FileItem[]) => {
      triggerBrowserDownload({
        side,
        server: side === 'remote' ? server : undefined,
        paths: items.map(item => item.path),
      }, (message) => setError(message));
    },`,
      1,
      'src/pages/FilesPage.tsx',
    );
  },

  'src/components/browser/FilePane.tsx'(code) {
    code = replaceCount(
      code,
      `  onNativeFileDrop?: (files: File[], targetDir: string) => void
}`,
      `  onNativeFileDrop?: (files: File[], targetDir: string) => void
  onNativeItemsDrop?: (items: DataTransferItem[], targetDir: string) => void
}`,
      1,
      'src/components/browser/FilePane.tsx',
    );
    code = replaceCount(
      code,
      `  onNativeFileDrop
}: FilePaneProps) {`,
      `  onNativeFileDrop,
  onNativeItemsDrop,
}: FilePaneProps) {`,
      1,
      'src/components/browser/FilePane.tsx',
    );
    return replaceCount(
      code,
      `      // 2. Native OS file drop (Finder / Explorer)
      if (e.dataTransfer.files.length > 0) {
        const nativeFiles = Array.from(e.dataTransfer.files)
        const dropDir = targetDir || currentPath
        onNativeFileDrop?.(nativeFiles, dropDir)
      }
    },
    [isLocal, currentPath, onDropFiles, onNativeFileDrop]`,
      `      // 2. Native OS file drop (Finder / Explorer)
      if (e.dataTransfer.files.length > 0 || e.dataTransfer.items.length > 0) {
        const nativeFiles = Array.from(e.dataTransfer.files)
        const dropDir = targetDir || currentPath
        if (onNativeItemsDrop) onNativeItemsDrop(Array.from(e.dataTransfer.items), dropDir)
        else onNativeFileDrop?.(nativeFiles, dropDir)
      }
    },
    [isLocal, currentPath, onDropFiles, onNativeFileDrop, onNativeItemsDrop]`,
      1,
      'src/components/browser/FilePane.tsx',
    );
  },

  'src/components/browser/FilePaneContextMenu.tsx'(code) {
    return replaceCount(
      code,
      `            {!rightClickedFile.isDirectory && onCompress && (
              <ContextMenuItem
                onClick={() =>
                  onCompress(selectedFileItems.length > 0 ? selectedFileItems : [rightClickedFile])
                }
              >
                <FileArchive className="mr-2 h-3.5 w-3.5" />
                {t('files.contextCompressZip')}
              </ContextMenuItem>
            )}`,
      `            {onCompress && (
              <ContextMenuItem
                onClick={() =>
                  onCompress(selectedFiles.has(rightClickedFile.path) ? selectedFileItems : [rightClickedFile])
                }
              >
                <Download className="mr-2 h-3.5 w-3.5" />
                {t('files.contextBrowserDownload')}
              </ContextMenuItem>
            )}`,
      1,
      'src/components/browser/FilePaneContextMenu.tsx',
    );
  },

  'src/locales/en.json'(code) {
    return replaceCount(
      code,
      '    "contextCompressZip": "Compress to Zip",',
      '    "contextBrowserDownload": "Browser download",\n    "contextCompressZip": "Compress to Zip",',
      1,
      'src/locales/en.json',
    );
  },

  'src/locales/zh-CN.json'(code) {
    return replaceCount(
      code,
      '    "contextCompressZip": "压缩为 ZIP",',
      '    "contextBrowserDownload": "浏览器下载",\n    "contextCompressZip": "压缩为 ZIP",',
      1,
      'src/locales/zh-CN.json',
    );
  },

  'src/locales/ja.json'(code) {
    return replaceCount(
      code,
      '    "contextCompressZip": "Zipに圧縮",',
      '    "contextBrowserDownload": "ブラウザでダウンロード",\n    "contextCompressZip": "Zipに圧縮",',
      1,
      'src/locales/ja.json',
    );
  },

  'src/locales/fr.json'(code) {
    return replaceCount(
      code,
      '    "contextCompressZip": "Compresser en Zip",',
      '    "contextBrowserDownload": "Téléchargement navigateur",\n    "contextCompressZip": "Compresser en Zip",',
      1,
      'src/locales/fr.json',
    );
  },

  'src/components/ui/animated-grid.tsx'(code) {
    code = replaceCount(
      code,
      "document.documentElement.classList.contains('dark')",
      "(document.querySelector('[data-dsh-ssh-manager-root]')?.classList.contains('dark') ?? false)",
      2,
      'src/components/ui/animated-grid.tsx',
    );
    return replaceCount(
      code,
      "observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })",
      "const root = document.querySelector('[data-dsh-ssh-manager-root]'); if (root) observer.observe(root, { attributes: true, attributeFilter: ['class'] })",
      1,
      'src/components/ui/animated-grid.tsx',
    );
  },
};

export function upstreamPatches() {
  return {
    name: 'dsh-ssh-manager:upstream-patches',
    enforce: 'pre',
    resolveId(id) {
      if (id === VIRTUAL_PORTAL) return path.join(repoRoot, 'src/client/portal.ts');
      if (id === VIRTUAL_FILES) return path.join(repoRoot, 'src/client/files-extension.ts');
      return null;
    },
    load(id) {
      if (id.startsWith('\0')) return null;
      return null;
    },
    transform(code, id) {
      const rel = relativeSource(id);
      if (!rel) return null;
      if (PORTAL_FILES.has(rel)) {
        return { code: patchPortalFile(code, rel), map: null };
      }
      const patch = PATCHES[rel];
      if (!patch) return null;
      return { code: patch(code), map: null };
    },
  };
}

export function dshCssVirtual(cssPath) {
  return {
    name: 'dsh-ssh-manager:virtual-css',
    enforce: 'pre',
    resolveId(id) {
      if (id === VIRTUAL_CSS) return `\0${VIRTUAL_CSS}`;
      return null;
    },
    load(id) {
      if (id === `\0${VIRTUAL_CSS}`) {
        if (!fs.existsSync(cssPath)) {
          throw new Error(`[dsh-ssh-manager] ${cssPath} is missing; run "npm run build:css" first.`);
        }
        return `export default ${JSON.stringify(fs.readFileSync(cssPath, 'utf8'))};`;
      }
      return null;
    },
  };
}
