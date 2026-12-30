/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
  readonly VITE_BASE_PATH?: string;
  readonly VITE_DEMO_MODE?: string;
  readonly VITE_DEMO_CHANNEL?: string;
  readonly VITE_NIGHTLY_BUILD?: string;
  readonly VITE_DISTRIBUTION_CHANNEL?: string;
  readonly VITE_ENABLE_SELF_UPDATE?: string;
  readonly VITE_DISABLE_ANALYTICS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
