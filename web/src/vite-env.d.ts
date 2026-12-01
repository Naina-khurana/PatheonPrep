/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the Video Review server is, e.g. http://localhost:8787. */
  readonly VITE_API_BASE_URL?: string;
  /** "true" to use the in-memory mock instead (dev builds only; it invents feedback). */
  readonly VITE_USE_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
