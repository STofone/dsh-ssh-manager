import { createContext, useContext } from 'react';

/** Host element that owns every modal/tooltip/select portal of the embedded UI. */
export const PortalContext = createContext<HTMLElement | null>(null);

/** Used by the build-time patched upstream radix primitives. */
export function usePortalContainer(): HTMLElement | null {
  return useContext(PortalContext);
}
