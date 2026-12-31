/**
 * Browser-side file extensions for dsh-ssh-manager: recursive drag-and-drop
 * upload of folders and browser download of files / directories.
 *
 * The helpers here are wired into upstream's FilesPage and FilePane through
 * build-time patches in scripts/vite-plugins.mjs, so upstream's own source is
 * never edited and a sync can replace it safely.
 */

export interface DropUploadApi {
  /** Join a directory and a relative name using the pane's separator rules. */
  join: (dir: string, name: string) => string;
  mkdir: (path: string) => Promise<void>;
  upload: (path: string, file: File) => Promise<void>;
  onProgress?: (done: number, total: number, file?: string) => void;
}

interface PlannedDirectory {
  rel: string;
}

interface PlannedFile {
  rel: string;
  file: File;
}

interface UploadPlan {
  dirs: PlannedDirectory[];
  files: PlannedFile[];
}

interface CapturedRoot {
  entry: FileSystemEntry | null;
  file: File | null;
}

export interface BrowserDownloadPayload {
  side: 'local' | 'remote';
  server?: string;
  paths: string[];
}

/**
 * Recursively upload dropped OS files/folders into `targetDir`.
 *
 * DataTransferItemList is only readable synchronously during the drop event, so
 * all webkitGetAsEntry()/getAsFile() calls happen before the first await.
 */
export async function uploadDroppedItems(
  items: DataTransferItem[],
  targetDir: string,
  api: DropUploadApi,
): Promise<void> {
  const roots: CapturedRoot[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    let entry: FileSystemEntry | null = null;
    try {
      entry = item.webkitGetAsEntry?.() ?? null;
    } catch {
      entry = null;
    }
    if (entry) {
      roots.push({ entry, file: null });
    } else {
      const file = item.getAsFile?.() ?? null;
      if (file) roots.push({ entry: null, file });
    }
  }

  const plan: UploadPlan = { dirs: [], files: [] };
  for (const root of roots) {
    if (root.entry) await walkEntry(root.entry, '', plan);
    else if (root.file) plan.files.push({ rel: safeName(root.file.name), file: root.file });
  }

  if (plan.dirs.length === 0 && plan.files.length === 0) return;

  // Directories are created parent-first, and empty directories are kept.
  for (const dir of plan.dirs) {
    await api.mkdir(api.join(targetDir, dir.rel));
  }

  let done = 0;
  const total = plan.files.length;
  api.onProgress?.(done, total);
  for (const file of plan.files) {
    await api.upload(api.join(targetDir, file.rel), file.file);
    done += 1;
    api.onProgress?.(done, total, file.rel);
  }
}

async function walkEntry(entry: FileSystemEntry, parentRel: string, plan: UploadPlan): Promise<void> {
  const name = safeName(entry.name);
  const rel = parentRel ? `${parentRel}/${name}` : name;

  if (entry.isDirectory) {
    plan.dirs.push({ rel });
    const directory = entry as FileSystemDirectoryEntry;
    let reader: FileSystemDirectoryReader;
    try {
      reader = directory.createReader();
    } catch (error) {
      throw new Error(`Cannot read folder "${rel}": ${errorText(error)}`);
    }
    // readEntries returns at most 100 entries per call; keep calling until it
    // yields an empty batch.
    for (;;) {
      let batch: FileSystemEntry[];
      try {
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        );
      } catch (error) {
        throw new Error(`Cannot read folder "${rel}": ${errorText(error)}`);
      }
      if (batch.length === 0) break;
      for (const child of batch) await walkEntry(child, rel, plan);
    }
    return;
  }

  if (entry.isFile) {
    const file = await fileFromEntry(entry as FileSystemFileEntry, rel);
    plan.files.push({ rel, file });
  }
  // Symlinks or other entry types are not representable by this Web API; skip.
}

function fileFromEntry(entry: FileSystemFileEntry, rel: string): Promise<File> {
  return new Promise<File>((resolve, reject) => {
    entry.file(resolve, (error) => reject(new Error(`Cannot read file "${rel}": ${errorText(error)}`)));
  });
}

function safeName(name: string): string {
  const cleaned = name.replace(/[\\/]/g, '_').trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : '_';
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message);
  }
  return String(error);
}

/**
 * Trigger a native browser download through a hidden form POST. Form
 * submission keeps the response streamed by the browser (a fetch would buffer
 * the whole archive in memory) and carries the DSH same-origin auth cookie.
 */
export function triggerBrowserDownload(
  payload: BrowserDownloadPayload,
  onError?: (message: string) => void,
): void {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const iframeName = `dsh-ssh-manager-download-${suffix}`;
  const iframe = document.createElement('iframe');
  iframe.name = iframeName;
  iframe.style.display = 'none';
  iframe.setAttribute('aria-hidden', 'true');

  iframe.addEventListener('load', () => {
    try {
      const text = iframe.contentDocument?.body?.innerText?.trim();
      if (!text || !text.startsWith('{')) return;
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) onError?.("浏览器下载失败：" + parsed.error);
    } catch {
      // Download navigations usually have no readable document; ignore.
    }
  });

  document.body.appendChild(iframe);

  const form = document.createElement('form');
  form.method = 'POST';
  form.action = '/dsh-ssh-manager/api/archive';
  form.target = iframeName;
  form.style.display = 'none';
  const input = document.createElement('input');
  input.type = 'hidden';
  input.name = 'payload';
  input.value = JSON.stringify(payload);
  form.appendChild(input);
  document.body.appendChild(form);
  form.submit();
  form.remove();

  window.setTimeout(() => iframe.remove(), 60_000);
}