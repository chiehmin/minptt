<div align="center">

<img src="public/favicon.svg" alt="MinPtt Logo" width="84" height="84" />

# MinPtt

**把純淨與流暢還給 PTT 閱讀——開源、零廣告的跨平台 PTT App。**

**[官方網站](https://cmwang.dev/minptt/)** · **[免安裝線上試用](https://cmwang.dev/minptt/demo/)** · **[下載與安裝](#下載與安裝)** · **[Wiki 文件](https://github.com/chiehmin/minptt/wiki)** · **[回報問題](https://github.com/chiehmin/minptt/issues/new/choose)**

[![GitHub Stars](https://img.shields.io/github/stars/chiehmin/minptt?style=flat-square&logo=github&color=fbbf24&label=Stars)](https://github.com/chiehmin/minptt/stargazers)
[![Latest Release](https://img.shields.io/github/v/release/chiehmin/minptt?style=flat-square&label=Release&color=10b981)](https://github.com/chiehmin/minptt/releases/latest)
[![Mobile CI](https://img.shields.io/github/actions/workflow/status/chiehmin/minptt/mobile.yml?style=flat-square&label=Build)](https://github.com/chiehmin/minptt/actions/workflows/mobile.yml)
[![Google Play](https://img.shields.io/badge/Google%20Play-Coming%20Soon-f59e0b?style=flat-square&logo=googleplay&logoColor=white)](#android)
[![App Store](https://img.shields.io/badge/App%20Store-Coming%20Soon-f59e0b?style=flat-square&logo=apple&logoColor=white)](#ios)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat-square&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/4TUQJT2GZZYGQ)
[![License: MIT](https://img.shields.io/badge/License-MIT-6b7280?style=flat-square)](LICENSE)

<br />

<img src="docs/screenshots/readme-hero.png" alt="MinPtt 桌面雙欄與手機閱讀器介面（深色主題）" width="100%" />

</div>

---

MinPtt 是一款免費、無廣告且採 MIT 授權的現代化批踢踢實業坊（PTT）第三方客戶端，支援 **Android**、**iOS / iPadOS**、摺疊機與選配自架 **Web PWA**。沒有開發者中繼伺服器、免登入即可純瀏覽，進電梯或切換 Wi-Fi / 5G 也不會動不動彈出斷線視窗。

> [!NOTE]
> **Google Play 與 App Store 正積極準備上架中。** 在正式上架前，Android 與 iOS 皆由 GitHub Actions 公開自動編譯；想先試滑手感也可以直接開啟免安裝的 **[線上試用版（Live Demo）](https://cmwang.dev/minptt/demo/)**。覺得不錯或想等上架的話，歡迎先點右上角 **★ Star** 收藏追蹤。

## 核心亮點

| | |
| :--- | :--- |
| **免登入就能直接看** | 打開 App 就能逛全站熱門、看板列表、文章與即時推文；只有要推文、發文、修刪文、收發信或同步最愛時才需要登入。 |
| **進電梯、切網路不斷線** | 將「閱讀」與「互動」拆開：看文與追推文走無狀態 HTTPS，絕不彈「已斷線」；需要互動時才隨需連線 PTT BBS，省電且**不會踢掉電腦版**。 |
| **開源無廣告、零伺服器直連** | 裝置直接連線 PTT 官方，沒有中繼站、廣告或商業追蹤。多組 PTT 帳號密碼僅加密存於系統 `Apple Keychain` / `AndroidKeyStore`，隨時一鍵切換。 |
| **本機計算熱門文章** | 全站與個人最愛熱門文章直接在手機端即時排序，不上傳你的最愛看板清單，沒有廣告置頂，也無需擔心雲端伺服器當機。 |
| **本機推文追蹤** | 於「信箱」頁籤切換至「追蹤」，發文／推文後自動加入，也可於文章選單或列表長按手動追蹤（免登入也能用）。清單僅存本機，打開或切回 App 時透過公開網頁檢查新推文與回覆提醒（`>>樓層`、`@ID`、原 PO 回覆），支援篩選、置頂、靜音與一鍵跳至未讀／回覆樓層。 |
| **自動 80 欄看板模式** | 自動辨識 ANSI 色塊、製表框線與寬版數據表（避開簽名檔誤判），點開 NBA 計分板自動零折行對齊，並可隨時一鍵切回純淨閱讀。 |
| **多裝置與流暢原生手勢** | 支援手機單手操作、**iPhone Duo** 合蓋右側選單與展開雙欄、平板／桌面雙欄排版，搭配左右滑換頁、跟手右滑返回與高度自訂閱讀設定。 |

<details>
<summary><b>查看完整日常功能清單</b></summary>

- **閱讀與排版**
  - 深邃暗黑、純黑 OLED、高對比淺色三種主題
  - 連續字體縮放（75%–150%，可獨立調整文章字級）、三段列表密度、已讀標題色差區分
  - 看板文章反序排列（最新在底）、自訂啟動首頁、同標題串讀、書籤收藏、最近 100 篇紀錄
  - 熱門文章支援 `6h / 24h / 3 天`、全站／最愛、混搭／依看板分區即時切換
  - 內嵌圖片預覽、集中相冊燈箱、網址 Open Graph 預覽卡片
- **互動與發文**
  - 即時追推文、推／噓／→ 原色與現代雙配色、長推文自動分段、可選同作者連續推文合併
  - 長按推文高亮同 ID 並跳轉、只看原 PO、自己的推文標記與可選同 IP 分組篩選、一鍵複製、`>>N` 樓層跳轉與引用、原 PO 推文補充區塊
  - 分類發文與引文回文（草稿自動保存）、修改文章標題與內文、兩段式本人刪文
  - 內建自動清除 EXIF／GIF 中繼資料的圖片上傳與一鍵縮網址
  - 搶先完成 PTT 新式多行留言（`X`）與獨立評分系統（`%`）雙模相容（已於 PTT2 實測）
- **看板、信箱與安全**
  - 全站 280+ 看板搜尋、`#AID` 與 PTT 網址直達
  - 我的最愛目錄資料夾、分隔線、跨目錄拖曳排序與雙向同步
  - 完整 PTT 站內信收發與長按多選批次刪除
  - 本機推文追蹤（發文／推文自動追蹤或手動加入，不經伺服器、免登入透過公開網頁檢查新推文與回覆提醒，支援快速跳至未讀、回覆與自己的最後樓層）
  - 單手底部常用操作列（支援左右手配置）、Android 首頁雙返回防誤退
  - 預設關閉 18+ 看板，內建封鎖作者、關鍵字過濾與單篇內容檢舉／隱藏

</details>

## 畫面預覽

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="MinPtt 手機 App 畫面預覽：看板與紀錄、熱門文章、高對比淺色閱讀、夜間閱讀、80 欄看板模式" width="100%" />
  <br />
  <sub>看板與紀錄 · 熱門文章 · 高對比淺色閱讀 · 夜間閱讀 · 80 欄 NBA 計分板看板模式</sub>
</p>

<details>
<summary><b>展開更多畫面：iPhone Duo 摺疊適配、80 欄看板模式特寫與淺色雙欄</b></summary>

<br />

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-board-mode.png" alt="MinPtt 80 欄原色 ANSI 看板模式" width="240" /><br />
      <sub><b>80 欄看板模式特寫</b><br />NBA 計分板原色零折行</sub>
    </td>
    <td align="center" width="26%">
      <img src="docs/screenshots/duo-outer-dark.png" alt="MinPtt iPhone Duo 合蓋外螢幕" width="200" /><br />
      <sub><b>iPhone Duo 合蓋外螢幕</b><br />右側垂直選單單手操作</sub>
    </td>
    <td align="center" width="41%">
      <img src="docs/screenshots/duo-inner-dark.png" alt="MinPtt iPhone Duo 展開內螢幕" width="360" /><br />
      <sub><b>iPhone Duo 展開內螢幕</b><br />左列右文雙欄並列閱讀</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/desktop-light.png" alt="MinPtt 高對比淺色主題雙欄介面" width="100%" />
  <br />
  <sub>高對比淺色主題雙欄工作區（平板 / 選配自架 Web PWA）</sub>
</p>

</details>

## 下載與安裝

| 平台 | 商店狀態 | 目前取得方式 |
| :--- | :--- | :--- |
| **Web 線上試用** | 免安裝立即可用（定期更新快照） | [正式版 Demo](https://cmwang.dev/minptt/demo/) · [Nightly Demo](https://cmwang.dev/minptt/demo/nightly/) |
| **Android** | 🟡 **Google Play 上架準備中** | [Obtainium 自動更新 / 下載 APK](#android) |
| **iOS / iPadOS** | 🟡 **App Store 上架準備中** | [Sideloadly / AltStore 側載](#ios) |
| **桌面端 / NAS** | 選配自架 Web PWA | [自架部署指南 (Wiki)](https://github.com/chiehmin/minptt/wiki/Architecture-and-Self-Hosting) |

### 加入測試志工（Android / iOS 統一申請）

如果你想幫忙提前測試 **Android（Google Play 測試版）** 或 **iOS（TestFlight）**，並願意在遇到問題時回到 [GitHub Issues](https://github.com/chiehmin/minptt/issues/new/choose)（或透過 TestFlight 截圖／信箱）回報，歡迎填寫**[測試志工申請表單](https://docs.google.com/forms/d/e/1FAIpQLSe7pkQ0tFsaO2Ty8qqfpOG7ztDZS7KtHQEjl16NQZrKYmy7MQ/viewform)**。表單內可直接選擇平台，不用在公開 Issue 留下個人信箱；我會人工查看後寄出邀請（填寫的 Email 僅供開通測試資格使用）。

<a id="android"></a>

### Android

- **推薦（自動更新）：** [一鍵加入 Obtainium 正式版](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.minptt%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fminptt%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MinPtt%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Afalse%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522minptt-%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D)（設定檔：`https://cmwang.dev/minptt/obtainium-stable.json`）
- **手動安裝：** 前往 [GitHub Releases](https://github.com/chiehmin/minptt/releases/latest) 下載最新 `minptt-*-android.apk`。採用固定簽章金鑰，日後新版 APK 可直接覆蓋升級並保留最愛看板、書籤、紀錄與黑名單。

<a id="ios"></a>

### iOS / iPadOS

App Store 正式上架前提供未簽章 `.ipa`（iOS 15+）供搶先體驗。使用免費 Apple ID 側載需每 7 天重新續簽，完整圖文步驟見 **[iOS 側載指南](docs/ios-sideload.md#繁體中文指南)**。

- **Sideloadly（推薦，免架設 AltServer）：**
  1. 安裝 [Sideloadly](https://sideloadly.io/)（Windows 需使用非 Microsoft Store 版 iTunes 與 iCloud）。
  2. 從 [GitHub Releases](https://github.com/chiehmin/minptt/releases/latest) 下載最新 `minptt-*-ios-unsigned.ipa`。
  3. USB 連接裝置，拖入 `.ipa`、登入 Apple ID 並點擊 **Start** 安裝（支援同區網 Wi-Fi 自動續簽）。
  4. 首次安裝至 **設定 → 一般 → VPN 與裝置管理** 信任憑證（iOS 16+ 需於 **隱私權與安全性 → 開發者模式** 開啟）。
- **AltStore / SideStore：** 在 iPhone Safari 點擊 **[一鍵加入 AltStore 軟體源](https://cmwang.dev/minptt/#altstore-source)**（`https://cmwang.dev/minptt/altstore-source.json`），亦支援 **LiveContainer** 匯入 `.ipa`。

### 桌面端 / NAS

目前尚未推出獨立打包的 Windows / macOS / Linux 桌面安裝檔。若想在電腦瀏覽器或 NAS 使用雙欄介面，可部署專案內建的輕量 Hono + WebSocket 服務（亦附 `Dockerfile`），步驟見 **[系統架構與自架部署指南](https://github.com/chiehmin/minptt/wiki/Architecture-and-Self-Hosting)**。

<details>
<summary><b>Nightly 預覽測試版</b>（搶先體驗 <code>main</code> 最新改動）</summary>

<br />

每次推送至 `main` 並通過測試後自動建置，與正式版共用相同 Bundle ID（`dev.cmwang.minptt`）與簽章金鑰，可直接覆蓋升級測試：

- **Web Demo Nightly：** https://cmwang.dev/minptt/demo/nightly/
- **GitHub Nightly Release：** https://github.com/chiehmin/minptt/releases/tag/nightly
- **Android Nightly（Obtainium）：** [一鍵加入 MinPtt Nightly](https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2F%257B%2522id%2522%253A%2522dev.cmwang.minptt%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fgithub.com%252Fchiehmin%252Fminptt%2522%252C%2522author%2522%253A%2522chiehmin%2522%252C%2522name%2522%253A%2522MinPtt%2520Nightly%2522%252C%2522additionalSettings%2522%253A%2522%257B%255C%2522includePrereleases%255C%2522%253Atrue%252C%255C%2522fallbackToOlderReleases%255C%2522%253Atrue%252C%255C%2522filterReleaseTitlesByRegEx%255C%2522%253A%255C%2522%255ENightly%2520Preview%255C%2522%252C%255C%2522releaseTitleAsVersion%255C%2522%253Atrue%252C%255C%2522versionExtractionRegEx%255C%2522%253A%255C%2522%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B%255C%255C%255C%255C.%255B0-9%255D%252B-nightly%255C%255C%255C%255C%252B%255B0-9%255D%252B%255C%2522%252C%255C%2522versionDetection%255C%2522%253Atrue%252C%255C%2522refreshBeforeDownload%255C%2522%253Atrue%252C%255C%2522apkFilterRegEx%255C%2522%253A%255C%2522minptt-nightly-android%255C%255C%255C%255C.apk%2524%255C%2522%257D%2522%257D)（JSON：`https://cmwang.dev/minptt/obtainium-nightly.json`）
- **iOS Nightly（AltStore）：** `https://cmwang.dev/minptt/altstore-nightly-source.json`

</details>

## 架構與隱私

```text
Android / iOS 原生 App（零開發者伺服器）
 ├── 瀏覽・閱讀・追文・推文追蹤 ──► HTTPS ──► www.ptt.cc
 └── 推文・發文・信箱・最愛     ──► WSS   ──► wss.ptt.cc/bbs（僅互動時隨需連線）
```

- **直連與憑證加密：** 原生 App 透過自建 `PttNative` 插件（Android `OkHttp` + `AndroidKeyStore` AES-256-GCM；iOS `URLSession` + `Apple Keychain`）直接連線 PTT，帳密絕不離開你的裝置。
- **無個人資料收集：** 零廣告、不收集 PTT 帳號、密碼、逛過的看板、文章或推文內容；僅含可於 App 內「設定 → 匿名使用統計」一鍵關閉的無 Cookie 基礎統計（版本與平台）。詳見 **[隱私與安全 Wiki](https://github.com/chiehmin/minptt/wiki/Privacy-and-Security)** 與 **[隱私權政策](https://cmwang.dev/minptt/privacy.html)**。
- **技術棧：** React 19 · TypeScript · Tailwind CSS v4 · Capacitor 8 · Swift / Java · Hono · Vitest。

## 支持 MinPtt

MinPtt 完全免費、沒有任何廣告。如果這個 App 讓你滑 PTT 更順手，或你正在等商店上架，歡迎透過以下方式支持我們：

- ⭐ **點擊頁面右上角 `★ Star`**：不只是持續維護的最大動力，也能讓更多人看到專案並追蹤新版本
- ☕ **[透過 PayPal 請我喝杯咖啡](https://www.paypal.com/ncp/payment/4TUQJT2GZZYGQ)** *（選配贊助 — 用於分攤 App Store / Google Play 開發者帳號上架維護費；MinPtt 所有功能皆 100% 免費開源、無廣告）*
- 💬 **分享給身邊的朋友**，或在 **[Issues](https://github.com/chiehmin/minptt/issues)** 許願功能與回報問題

## 開發與貢獻

```bash
npm install
npm run dev           # 啟動本機 Hono 代理與 Vite 開發伺服器
npm run typecheck     # 前後端嚴格 TypeScript 檢查
npm run test          # 執行完整離線單元與契約測試（預設）
npm run build:mobile  # 建置獨立行動版 Web 套件（VITE_MOBILE_BUILD=1）
npm run build         # 建置 Web PWA 與 Node 伺服器
```

> [!IMPORTANT]
> 日常開發與 PR 驗證請使用離線 `npm run test`。切勿頻繁執行 `npm run test:live` 或在迴圈中重複連線 PTT，以免觸發 PTT 防護系統鎖定。

歡迎透過 **[Issues](https://github.com/chiehmin/minptt/issues)** 回報問題或提出建議，也歡迎直接提交 Pull Request。開始改動前建議先閱讀 **[AGENTS.md](AGENTS.md)**（包含 BBS 協議、原生橋接與反風暴保護的不變量），送出前請確認 `npm run typecheck && npm run test` 通過。

### 延伸文件

- **[MinPtt Wiki 首頁](https://github.com/chiehmin/minptt/wiki)** — 完整功能與操作說明
- **[系統架構與自架部署](https://github.com/chiehmin/minptt/wiki/Architecture-and-Self-Hosting)** — 原生模式、Web PWA 與商店合規建置
- **[PTT 協議與連線引擎](https://github.com/chiehmin/minptt/wiki/PTT-Protocol-and-Engine)** — 24×80 畫面模擬、隨需連線與冷卻保護
- **[本機熱門文章排行演算法](https://github.com/chiehmin/minptt/wiki/On-Device-Hot-Ranking)** — 評分權重、時間衰減與多樣性設計
- **[疑難排解 FAQ](https://github.com/chiehmin/minptt/wiki/Troubleshooting)** · **[發版前手動 QA 清單](docs/manual-qa.md)** · **[工程與 Agent 規範](AGENTS.md)**

---

<sub>MinPtt 為獨立第三方開源應用程式，與國立臺灣大學及批踢踢實業坊官方無關。以 [MIT License](LICENSE) 釋出。</sub>
