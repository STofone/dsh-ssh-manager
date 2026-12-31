import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import { App } from '@/App';
import { initializeLanguage } from '@/lib/i18n';
import { hydratePreferences } from '@/lib/preferences';
import { initializeTheme } from '@/stores/theme';
import { initializeWorkspace } from '@/stores/workspace';
import { initializeSettings, useSettingsStore } from '@/stores/settings.store';
import { useServersStore } from '@/stores/servers.store';
import { PortalContext } from './portal';

let bootOnce: Promise<void> | undefined;

async function boot(): Promise<void> {
  if (!bootOnce) {
    bootOnce = (async () => {
      await hydratePreferences();
      await initializeLanguage();
      initializeWorkspace();
      initializeSettings();
      useServersStore.setState({ viewMode: useSettingsStore.getState().serverViewMode });
    })().catch((error: unknown) => {
      bootOnce = undefined;
      throw error;
    });
  }
  await bootOnce;
  // The DSH theme may have changed while the panel was not mounted.
  initializeTheme();
}

/**
 * The React surface mounted inside the DSH main slot. The wrapper mirrors
 * upstream `main.tsx`, but renders into the panel's own root instead of
 * replacing `#root` of a standalone page.
 */
export function SshManagerPage(): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let root: Root | undefined;
    let observer: MutationObserver | undefined;

    void boot()
      .then(() => {
        if (disposed) return;
        root = createRoot(host);
        root.render(
          <StrictMode>
            <PortalContext.Provider value={host}>
              <TooltipPrimitive.Provider delayDuration={300}>
                <App />
              </TooltipPrimitive.Provider>
            </PortalContext.Provider>
          </StrictMode>,
        );

        observer = new MutationObserver(() => {
          initializeTheme();
        });
        observer.observe(document.body, {
          attributes: true,
          attributeFilter: ['data-ds-dark-theme'],
        });
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-ds-theme-source', 'style', 'class'],
        });
      })
      .catch((reason: unknown) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      });

    return () => {
      disposed = true;
      observer?.disconnect();
      root?.unmount();
    };
  }, []);

  return (
    <div className="dsh-ssh-manager-view">
      <div ref={hostRef} className="dsh-ssh-manager-root" data-dsh-ssh-manager-root="" />
      {error ? <div className="dsh-ssh-manager-error">SSH Manager failed to load: {error}</div> : null}
    </div>
  );
}
