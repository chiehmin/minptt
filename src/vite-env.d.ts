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
  readonly VITE_NATIVE_SMOKE?: string;
  readonly VITE_NATIVE_SMOKE_MODE?: string;
  readonly VITE_NATIVE_SMOKE_SCOPE?: string;
  readonly VITE_NATIVE_SMOKE_CREDS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
