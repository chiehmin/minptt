# Android & iOS 安裝指南

Google Play 與 App Store 目前審核中，上架後即可直接於商店安裝並自動更新。正式上架前（或無法使用商店的裝置），可從 **[GitHub Releases](https://github.com/chiehmin/minptt/releases/latest)** 直接下載 Android `.apk` 與未簽章 iOS `.ipa`。

> **想先免安裝體驗介面？** 可直接開啟每日定期更新真實 PTT 快照的 **[線上試用 Web Demo](https://cmwang.dev/minptt/demo/)**（純瀏覽模式；登入、推文、發文、修文與站內信請安裝 Android / iOS App）。

---

## Android（`.apk` · Android 7.0+）

1. 前往 **[GitHub Releases](https://github.com/chiehmin/minptt/releases/latest)** 下載最新的 `minptt-*-android.apk`。
2. 開啟檔案並依系統提示允許安裝未知來源應用程式即可完成。

> **覆蓋升級不掉資料**：MinPtt 正式版與 Nightly APK 皆使用相同的固定正式簽章金鑰建置，升級時直接覆蓋安裝即可，最愛看板、書籤、瀏覽紀錄、已存帳號與黑名單都會完整保留。

---

## iOS / iPadOS（`.ipa` · iOS 15.0+）

若需在 App Store 以外手動安裝，可下載未簽章的 ARM64 `.ipa` 並自行使用 **[Sideloadly](https://sideloadly.io/)** 安裝（支援 Windows / macOS）：

1. 從 **[GitHub Releases](https://github.com/chiehmin/minptt/releases/latest)** 下載最新的 `minptt-*-ios-unsigned.ipa`。
2. 透過 **[Sideloadly](https://sideloadly.io/)** 自行簽章並安裝至裝置（Windows 需使用蘋果官網非 Microsoft Store 版本的 iTunes 與 iCloud）。
3. 首次安裝完成後，請至裝置的 **設定 → 一般 → VPN 與裝置管理** 信任開發者憑證；**iOS 16 以上** 請於 **設定 → 隱私權與安全性 → 開發者模式** 開啟開發者模式並依指示重新啟動。

---

## App 內更新提示與商店合規設計

- **直接下載版本（`sideload` 通道）**：App 內提供「檢查更新」與新版橫幅提醒，偵測到新版時引導下載最新 APK／IPA 或前往 GitHub Releases 更新。
- **商店／網頁合規模式**：自我更新模組採編譯期可插拔設計（`VITE_DISTRIBUTION_CHANNEL=sideload|playstore|appstore|web` 或 `VITE_ENABLE_SELF_UPDATE=false`）；於 App Store / Google Play 建置與 Web Demo 中會自動切換為零網路請求的空實作並隱藏更新介面，完全符合各平台商店規範。

---

## Nightly 預覽通道

Nightly 預覽版在每次推送至 `main` 並通過自動化測試後發佈：

- 與正式版共用相同的 Bundle ID（`dev.cmwang.minptt`）與 Android 簽章金鑰。
- 發佈頁面：[GitHub Nightly Pre-release](https://github.com/chiehmin/minptt/releases/tag/nightly)
  - Android APK：`minptt-nightly-android.apk`
  - iOS IPA（未簽章，可自行以 Sideloadly 安裝）：`minptt-nightly-ios-unsigned.ipa`

遇到憑證信任、開發者模式、PTT 註冊或連線冷卻問題？請參閱 **[常見問題與疑難排解](Troubleshooting)**。
