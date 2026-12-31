declare module 'virtual:dsh-ssh-manager-css' {
  const css: string;
  export default css;
}

declare module 'virtual:dsh-ssh-manager-portal' {
  export { PortalContext, usePortalContainer } from './portal';
}

declare module 'virtual:dsh-ssh-manager-files' {
  export { uploadDroppedItems, triggerBrowserDownload } from './files-extension';
  export type { DropUploadApi, BrowserDownloadPayload } from './files-extension';
}
