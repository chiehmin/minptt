# 系統架構與自架部署指南

MinPtt 採用 **「同源程式碼、雙傳輸層自動切換」** 設計：同一套 React + TypeScript 介面與無頭 BBS 引擎，在 Android / iOS 原生 App 下直接以 TLS 與 PTT 官方端點通訊；在桌面瀏覽器或 NAS 自架 Web PWA 環境下，則可透過選配輕量 Hono + WebSocket 服務處理瀏覽器 CORS 與 WebSocket `Origin` 限制。

---

## 1. 不斷線雙層連線架構（Stateless HTTPS + On-Demand BBS）

傳統 PTT 客戶端將瀏覽看板、閱讀文章與推文全都綁在單一 BBS 長連線（Telnet / WebSocket）上，因此進電梯、切換 Wi-Fi / 5G 或鎖屏切 App 時容易彈出「已斷線」視窗。MinPtt 將讀取與互動徹底分層：

| 層級 | 傳輸協定 | 負責功能 | 網路切換表現 |
| --- | --- | --- | --- |
| **閱讀與即時推文層** | **無狀態 HTTPS**（`https://www.ptt.cc`） | 熱門文章聚合、看板列表、文章內文、48 KB 縮圖預載、`/v1/longpoll` + `/poll` 即時推文與底部單卡片上拉追文 | 每次請求獨立完成並搭配 SWR 快取；進電梯、切換 Wi-Fi / 5G 或鎖屏回來完全無感，不彈斷線視窗 |
| **互動與帳號層** | **隨需連線 BBS WebSocket（On-Demand）**（`wss://ws.ptt.cc/bbs`） | 推文、發文、回文、修改標題（`T`）與內文（`E`）、刪文（`d`）、站內信收發與刪信、我的最愛同步與拖曳排序（`M`） | 採**隨需連線（On-Demand）＋防風暴冷卻保護**，背景不維持無謂連線也不執行重連迴圈；搭配 4 態帳號模型（`connected \| reconnecting \| offline_ready \| logged_out`）、連線期間 120 秒心跳保活、前景僅對既有連線保活與 OS 金鑰庫加密憑證，且**自動保留其他登入（不踢電腦版下線）** |

---

## 2. 統一四分頁響應式介面與跨平台原生橋接

### 2.1 統一四分頁響應式外殼（Phone / Foldable / Tablet / Desktop）
MinPtt 以單一共享的四分頁導覽模型（`熱門` · `看板` · `信箱` · `設定`）驅動所有螢幕尺寸：
- **手機（`< md`）**：固定四分頁底部導覽列，搭配全螢幕列表與閱讀頁切換；`熱門` 為獨立首頁分頁，`看板` 支援鑽入看板與原生 1:1 整頁互動式右滑返回回到看板列表。
- **摺疊機展開、平板與桌面（`>= md`）**：自動切換為 72px（含 `env(safe-area-inset-left)` 水平安全區）**左側導覽列（Left Nav Rail）** ＋ **統一雙欄（彈性主清單欄 ＋ 閱讀器）**。主清單欄於 `BoardsPanel` 與 `ArticleList` 共用一致的流體寬度 `clamp(18.5rem, 35vw, 25rem)`（`768px` 約 `296px`、`1024px` 約 `358px`、`1280px+` 為 `400px`），切換「熱門」與「看板」完全無跳動；點進看板後左上角提供 `←` 返回看板列表（再點導覽列「看板」亦可直接返回），於 `1280px` 寬度下閱讀器擁有完整 `808px` 舒適空間。
- **共用內嵌工作區**：`MailPanel` 與 `SettingsPanel` 皆以單一內嵌視圖跨手機、摺疊機、平板與桌面共用，避免跨尺寸重複狀態與捲動衝突。

### 2.2 Capacitor 8 原生橋接（`PttNative`）

行動版透過 Capacitor 8 封裝自研原生橋接外掛 **`PttNative`**（`src/native/pttNative.ts`）：

```text
[MinPtt React UI + 無頭 24×80 BBS 引擎]
         │
         ▼  Capacitor.isNativePlatform() === true
[PttNativePlugin]
  ├─ Android (PttNativePlugin.java): OkHttp TLS / WS, AndroidKeyStore AES-256-GCM (v2 多帳號), Chrome Custom Tabs
  └─ iOS     (PttNativePlugin.swift): URLSession / URLSessionWebSocketTask, Apple Keychain (v2 多帳號), SFSafariViewController
         │
         ├─ Stateless HTTPS ──▶ https://www.ptt.cc/bbs/* (端內 DOMParser 解析)
         └─ On-Demand WSS   ──▶ wss://ws.ptt.cc/bbs (注入 Origin: https://term.ptt.cc)
```

### 2.3 原生平台細節
- **iOS 原生鍵盤視窗鎖定與動態字級（`AppBridgeViewController.swift`）**：
  - 鎖定外層 `WKWebView` 的縮放與捲動（`bouncesZoom = false`、`maximumZoomScale = 1.0`、`isScrollEnabled = false`、`bounces = false`、`contentInsetAdjustmentBehavior = .never`），並以 KVO 監看 `scrollView.contentOffset` 即時歸零，徹底防止 iOS 鍵盤彈出時整個頁面被推偏。
  - 直接監聽 UIKit `keyboardWillChangeFrameNotification` / `keyboardWillHideNotification`，將精準鍵盤高度寫入 `--keyboard-height` 與 `data-keyboard-open`（並標記 `data-native-keyboard="ios"`；Web / Safari PWA 則由 `src/lib/keyboardInset.ts` 以 `visualViewport` 補位）。
  - 即時同步系統 Dynamic Type 字級（`--ios-root-font-size`，全站採 `rem` 比例縮放），並於 `AppDelegate.swift` 停用搖晃復原（`applicationSupportsShakeToEdit = false`）。
- **Android 返回鍵雙次確認防誤退**：使用 LIFO 覆蓋層堆疊（`src/lib/backButton.ts`）管理燈箱、表單與文章頁返回；回到首頁根畫面後，首次返回僅顯示「再返回一次即可退出」提示，2 秒內再次返回才退出 App，兼顧防誤觸與原生手勢習慣。
- **行動手勢**：支援左右滑動切換分頁（`全站熱門 ⇄ 最愛熱門`、`最愛 ⇄ 熱門 ⇄ 收藏 ⇄ 紀錄`，避開 iOS 左緣 28px 返回手勢與橫向捲動區塊）、下拉同步最愛與右滑返回。

更多多帳號硬體加密、網域白名單與隱私細節請見 **[隱私與安全性](Privacy-and-Security)**。

---

## 3. 靜態每日 Web Demo 與可插拔自我更新

- **靜態每日 Web Demo（`https://cmwang.dev/minptt/demo/`）**：由 GitHub Actions 定期從 PTT 公開網頁擷取最新快照建置為純靜態站點並部署至 GitHub Pages（含備援快照機制），無需後端中繼即可於瀏覽器體驗熱門文章、主題切換與 80 欄看板模式。
- **可插拔、商店合規的自我更新模組（`src/lib/update/`）**：
  - 透過編譯期環境變數 `VITE_DISTRIBUTION_CHANNEL=sideload|playstore|appstore|web`（或 `VITE_ENABLE_SELF_UPDATE=false`）決定更新提供者。
  - 手動安裝版透過 `sideload` 通道檢查新版；`playstore`、`appstore` 與停用旗標皆強制切換至零網路請求的 `noopUpdateProvider` 並隱藏更新橫幅與檢查按鈕，確保上架審查合規。

---

## 4. 本機資料儲存與雙向同步

- **本機偏好與紀錄（`localStorage`）**：收藏書籤、最近 100 篇閱讀紀錄、本機搜尋紀錄（分板／全站／看板目錄／文章內）、黑名單與過濾（作者 ID、標題關鍵字與隱藏看板）、外觀主題（深邃暗黑 / 純黑 OLED / WCAG 高對比淺色）、字級與開圖設定、發文簽名檔（支援 iOS / Android 硬體機型偵測與開關）、發文草稿、依帳號隔離的冷卻與防風暴紀錄（`minptt_bbs_login_cooldown_v2`、`minptt_bbs_autologin_guard_v1`）與 SWR 冷啟動快取。
- **我的最愛多頁同步、自訂目錄與拖曳排序**：登入 PTT 或於看板頁下拉更新時自動同步多頁 PTT 我的最愛與自訂目錄資料夾（`MyFavFolder`／`目錄`），以可折疊樹狀列表呈現並將目錄內看板同步納入「熱門文章 → 我的最愛」；支援雙向星號新增／移除看板，並可透過拖曳重新排序後即時透過 BBS `M` 指令雙向寫回 PTT。
- **v2 多帳號加密憑證**：絕不寫入 `localStorage`，僅加密存放於 Apple Keychain（iOS）或 AndroidKeyStore（Android），支援登出保留與一鍵切換。

---

## 5. 選配：自架 Web PWA（Docker / Node.js）

手機與平板使用者建議直接安裝 Android APK 或 iOS IPA（見 [Android & iOS 安裝指南](Android-and-iOS-Install)）。若希望在電腦瀏覽器或自家 NAS（如 Synology / TrueNAS / 樹莓派）執行 Web PWA，可使用內建輕量 Hono + `ws` 單一容器部署：

### Docker Compose

```yaml
services:
  minptt:
    build: .
    container_name: minptt
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
      - PORT=3000
      # 選配：跨網域存取時指定允許的 Origin（逗號分隔）
      # - CORS_ORIGIN=https://ptt.example.com
```

### Node.js 本機開發與正式啟動

```bash
git clone https://github.com/chiehmin/minptt.git
cd minptt
npm ci

# 本機開發（Hono 中繼 + Vite）
npm run dev

# 正式建置與單一 Port 啟動（預設監聽 0.0.0.0:3000）
npm run build
npm start
```

啟動後單一 Port 同時提供 Web PWA 靜態檔、健康檢查 `/api/health`、閱讀 API `/api/*` 以及 WebSocket 通道 `/api/ws/bbs`。

### 啟用 HTTPS 以解鎖手機「加入主畫面」PWA

瀏覽器規定 Service Worker 與獨立全螢幕 PWA 必須運行於 `localhost` 或 **HTTPS** 網域。建議在前方搭配任一反向代理加上 TLS 憑證：

- **Tailscale Serve**：一條指令即可在私人網路取得自動 HTTPS（`tailscale serve --bg 3000`）
- **Cloudflare Tunnel**：免開防火牆埠口即可綁定網域與 HTTPS
- **Caddy / Nginx Proxy Manager**：請務必為 `/api/ws/bbs` 開啟 WebSocket Upgrade 標頭（`Upgrade` 與 `Connection`）
