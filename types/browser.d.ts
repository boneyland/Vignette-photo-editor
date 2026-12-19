// Browser APIs the editor feature-detects that TypeScript's DOM types do not have yet (npm run typecheck reads this
// file; the page does not). Each is optional: the code checks that it is there before using it.
interface Document {
  /** WebMCP built into the browser (current spec), agent/vignette-webmcp.js */
  modelContext?: any;
}
interface Navigator {
  /** WebMCP built into the browser (earlier builds), agent/vignette-webmcp.js */
  modelContext?: any;
}
interface Window {
  /** File System Access: Pro folders' live link, js/app/folders.js */
  showDirectoryPicker?: (options?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<any>;
  /** older Safari, js/ui/simple.js */
  webkitAudioContext?: typeof AudioContext;
  /** the Claude artifact host's API, when the page runs inside a Claude artifact, js/main.js */
  claude?: any;
}
/** the install prompt (Chromium), js/pwa.js */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}
interface WindowEventMap {
  beforeinstallprompt: BeforeInstallPromptEvent;
}
