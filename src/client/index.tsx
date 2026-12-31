import type { ReactElement } from 'react';
import cssText from 'virtual:dsh-ssh-manager-css';
import { SshManagerPage } from './embed';

export const inject = ['slots', 'layout'] as const;

const PANEL_ID = 'ssh-manager';
const PANEL_ORDER = 50;
const STYLE_TAG = 'dsh-ssh-manager/app.css';

interface SlotsLike {
  inject(key: string, callback: () => () => void): () => void;
  register(options: Record<string, unknown>, component: unknown): () => void;
}

interface ClientContext {
  slots: SlotsLike;
  effect(callback: () => () => void, name?: string): void;
}

function ensureStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.querySelector(`style[data-plugin-css="${STYLE_TAG}"]`)) return;
  const style = document.createElement('style');
  style.dataset.plugin = 'dsh-ssh-manager';
  style.dataset.pluginCss = STYLE_TAG;
  style.textContent = cssText;
  document.head.appendChild(style);
}

/** The sidebar glyph; the shell owns the row, label and active highlight. */
export function SshManagerIcon({ size }: { size: number; active: boolean }): ReactElement {
  return (
    <svg
      data-dsh-panel-entry={PANEL_ID}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.75" />
      <path d="M4 5.5h8" />
      <path d="M4 8h8" />
      <path d="M4 10.5h4.5" />
    </svg>
  );
}

export function apply(ctx: ClientContext): void {
  ensureStyles();
  const slots = ctx.slots;
  const disposers: (() => void)[] = [];
  try {
    disposers.push(
      slots.inject('sidebar.panellist', () =>
        slots.register(
          {
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: PANEL_ORDER,
            label: () => 'SSH Manager',
          },
          SshManagerIcon,
        ),
      ),
    );
    disposers.push(
      slots.inject('main', () =>
        slots.register(
          {
            name: 'main',
            key: PANEL_ID,
          },
          SshManagerPage,
        ),
      ),
    );
  } catch (error) {
    console.warn('[dsh-ssh-manager] panel registration failed:', error);
  }
  ctx.effect(
    () => () => {
      for (const dispose of disposers.splice(0)) dispose();
    },
    'dsh-ssh-manager: ui mounts',
  );
}
