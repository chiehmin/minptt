# MinPtt Chrome Web Store 上架與審核實戰手冊

本文件彙整 MinPtt Chrome 擴充功能（Manifest V3）在 **Chrome Web Store Developer Dashboard** 首次手動建立與送審所需的套件、商店素材、中英文文案、單一用途與權限理由、隱私權實務聲明，以及後續以 Chrome Web Store API v2 自動化更新的步驟。

> **為何首次必須手動上傳？**
> Chrome Web Store API（含 API v2）**不支援建立全新擴充功能項目**，必須先於 [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/) 手動完成首次 `.zip` 上傳並取得 **Item ID** 與 **Publisher ID**（若尚未註冊開發者帳號，須先支付一次性 US$5 註冊費並完成兩步驟驗證與聯絡信箱驗證）。

---

## 1. 建置套件與商店素材

```bash
# 重新產生 128×128 圖示、宣傳圖與 5 張 1280×800 截圖（100% 離線，0 正式 PTT 連線）
npm run cws:assets

# 建置並打包可上傳之 dist-extension.zip（含 CSP、Manifest 與雙向 DCE 檢查）
npm run build:extension -- --zip
```

已就緒檔案：
- **上傳套件**：`dist-extension.zip`（由 `npm run build:extension -- --zip` 產生，不進 Git）
- **商店圖示（`128×128` 含透明通道 PNG，中央 `96×96` + 四周 `16px` 留白）**：`docs/screenshots/chrome-webstore/store-icon-128.png`
- **小型宣傳圖（`440×280` 24-bit 不透明 PNG）**：`docs/screenshots/chrome-webstore/promo-small-440x280.png`（建議上傳，避免搜尋排序降權）
- **橫幅宣傳圖（`1400×560` 24-bit 不透明 PNG，選填）**：`docs/screenshots/chrome-webstore/promo-marquee-1400x560.png`
- **商店截圖（5 張，`1280×800` 24-bit 不透明 PNG，全滿版無透明角）**：
  1. `docs/screenshots/chrome-webstore/01-desktop-dark.png`（深色雙欄閱讀）
  2. `docs/screenshots/chrome-webstore/02-desktop-light.png`（高對比淺色雙欄閱讀）
  3. `docs/screenshots/chrome-webstore/03-desktop-board-mode.png`（80 欄原色 ANSI 看板模式）
  4. `docs/screenshots/chrome-webstore/04-desktop-boards.png`（熱門看板目錄）
  5. `docs/screenshots/chrome-webstore/05-desktop-settings.png`（設定與隱私控制）

- **官方合規網址**：
  - 首頁 URL：`https://cmwang.dev/minptt/`
  - 支援 URL：`https://cmwang.dev/minptt/support.html`
  - 隱私權政策 URL：`https://cmwang.dev/minptt/privacy.html`（已包含 Chrome 擴充功能專屬雙語段落；送審前請確認線上頁面已更新）

> **上傳時若遇到 `wss://ws.ptt.cc/*` 驗證錯誤的備註**：
> 本機 Chrome 159 實測要求在 `host_permissions` 顯式宣告 `"wss://ws.ptt.cc/*"`，`declarativeNetRequestWithHostAccess` 才能改寫 WebSocket 握手 `Origin`（`https://` 與 `*://` 無法涵蓋 `websocket`）。若 Chrome Web Store 伺服器端驗證器在首次上傳時拒絕 `wss://` scheme（例如 `Invalid value for 'host_permissions'`），請截圖或複製錯誤訊息，再依實測改採動態權限或 `declarativeNetRequest` 調整後重新打包。

---

## 2. Store Listing（商店資訊）

- **主要語言（Default language）**：`中文（繁體）`（`zh_TW`）
- **類別（Category）**：`Communication`（或 `News & Weather` / `Social & Communication`，依後台最新分類名稱選擇）
- **名稱（自動讀取 manifest `name`）**：`MinPtt — 純淨無廣告 PTT`
- **簡短摘要（自動讀取 manifest `description`，132 字內）**：
  `零廣告、零伺服器、開源跨平台 PTT 閱讀與互動擴充功能（直連 PTT，不儲存明文密碼）。`

### 繁體中文（`zh_TW`）詳細說明

```text
MinPtt 是一款免費、完全無廣告且 MIT 授權開源的批踢踢實業坊（PTT）第三方閱讀與互動擴充功能，讓你在 Chrome 獨立視窗中直接連線瀏覽與互動。

【核心特色】
• 零伺服器直連：點擊工具列圖示即於獨立視窗開啟 MinPtt（不支援時退回一般分頁；再次點擊自動聚焦原視窗）。瀏覽看板與文章直連 https://www.ptt.cc，推文、發文、修文、刪文、站內信與我的最愛同步則在登入後隨需直連 wss://ws.ptt.cc/bbs，不經由任何開發者中繼伺服器。
• 隱私優先、不存明文密碼：瀏覽器擴充功能不具備系統硬體金鑰庫，因此本擴充功能強制不儲存 PTT 密碼（僅本次工作階段於記憶體中直連驗證，關閉視窗或分頁即清除），且完全停用匿名使用統計與廣告追蹤。
• 免登入即可閱讀：開啟就能瀏覽熱門文章、熱門看板、分類目錄、站內搜尋與即時推文。
• 自動偵測 80 欄 ANSI 看板模式：看球賽 Boxscore、文字轉播與 ANSI 表格自動以原色零折行呈現。
• 桌面雙欄工作區與護眼主題：左側精簡導覽列搭配文章列表與閱讀器雙欄，支援深邃暗黑、純黑 OLED、清爽淺色三種主題與字體縮放。
• 選用外部工具：網址預覽卡片預設關閉，僅在你於設定主動開啟並授權後才抓取公開 HTTPS 標題與縮圖；編輯器內建本機移除 EXIF 的選用傳圖與一鍵縮網址工具。
• 內容安全管理：預設關閉 18 歲以上看板，內建封鎖作者、關鍵字過濾與檢舉／隱藏功能。

【免責聲明】
MinPtt 為獨立第三方開源專案，與國立臺灣大學及批踢踢實業坊官方無關。完整原始碼公開於 GitHub：https://github.com/chiehmin/minptt
```

### English（`en`，建議於後台新增第二語系）

```text
MinPtt is a free, ad-free, MIT-licensed open-source third-party client for PTT (批踢踢實業坊) running directly inside a standalone Chrome window (falling back to a tab when unsupported) with zero relay servers.

Key Features:
• Zero-Server Direct Connection: Click the toolbar icon to open or focus MinPtt in its own standalone window (or a normal tab when unsupported). Browsing connects directly to https://www.ptt.cc; interactive actions (pushing, posting, editing, deleting, mailbox, and two-way Favorites sync) connect on demand directly to wss://ws.ptt.cc/bbs with no developer-owned backend.
• Privacy-First, No Saved Passwords: Because browser extensions lack a native OS hardware keystore, MinPtt never saves PTT passwords to localStorage or chrome.storage (credentials are used strictly in memory for the active session). Analytics and tracking are completely compiled out.
• Browse Without Login: Read hot articles, browse boards, search posts, and follow live comments immediately.
• 80-Column ANSI Board Mode: Automatically detects ANSI art and boxscore tables for crisp, zero-wrap rendering.
• Desktop Two-Pane Layout & Themes: Clean 4-tab side rail with Dark, OLED Black, and High-Contrast Light themes plus font scaling.
• Opt-In External Tools: Link preview cards are OFF by default and request optional HTTPS host access only when enabled. The composer includes user-initiated EXIF-stripped image upload and URL shortening.
• Content Controls: Mature (18+) boards are off by default, alongside author blocking, keyword filtering, and report/hide tools.

Disclaimer: MinPtt is an independent open-source project unaffiliated with National Taiwan University or PTT. Source code: https://github.com/chiehmin/minptt
```

---

## 3. Privacy Practices（隱私權實務與權限理由）

> 審核團隊主要閱讀英文，以下理由可直接複製貼上。

### 3.1 Single Purpose Description（單一用途說明）

```text
Provide a self-contained, ad-free, zero-server desktop reader and interactive client for PTT (批踢踢實業坊) inside a standalone extension window (falling back to a tab when unsupported), allowing users to browse boards/articles and perform authenticated PTT BBS actions directly against official PTT servers.
```

### 3.2 Permission Justifications（各項權限理由）

| 權限項目 | 填寫內容（直接貼上） |
| :--- | :--- |
| **`declarativeNetRequestWithHostAccess`** | `Used solely to register session-scoped header-modification rules restricted via initiatorDomains to this extension's own pages (never touching other browser tabs). Specifically: (1) sets the required "Origin: https://term.ptt.cc" header on the wss://ws.ptt.cc/bbs WebSocket handshake (official PTT rejects WebSocket upgrades without this origin); (2) strips Cookie and Set-Cookie headers on www.ptt.cc by default; and (3) temporarily attaches a per-tab, per-URL "Cookie: over18=1" header only after the user explicitly confirms viewing an 18+ board, removing the rule immediately once response headers arrive.` |
| **Host permission (`https://www.ptt.cc/*`, `wss://ws.ptt.cc/*`, `https://freeimage.host/*`, `https://catbox.moe/*`, `https://is.gd/*`, `https://tinyurl.com/*`)** | `All six origins are strictly required for direct, zero-server operation without a developer proxy: (1) https://www.ptt.cc/* to read public PTT board lists, articles, and live comment polling and strip/scope over18 cookies; (2) wss://ws.ptt.cc/* for user-initiated authenticated BBS actions (commenting, posting, editing, deleting, mailbox, and favorites sync) with the required Origin header; (3) https://freeimage.host/* and https://catbox.moe/* (fallback) for user-initiated, EXIF-stripped image uploads when the user clicks "Insert Image"; (4) https://is.gd/* and https://tinyurl.com/* (fallback) for user-initiated URL shortening when the user clicks "Shorten URL".` |
| **Optional host permission (`https://*/*`)** *(若後台出現欄位)* | `Requested at runtime only if the user explicitly turns on the "Show Link Preview Cards" toggle in Settings (OFF by default). Used exclusively to fetch cookieless, no-referrer, no-redirect Open Graph title/thumbnail metadata (up to 96 KB, hard-capped at 128 KB; non-HTML image bodies canceled immediately) for links appearing inside PTT articles and comments.` |
| **Are you using remote code?** | 選 **No, I am not using Remote code**（所有 JS/CSS 皆打包於 `dist-extension/` 內，且 `CSP` 為 `script-src 'self'; object-src 'none'`）。 |

### 3.3 Data Usage（資料使用聲明）

Chrome Web Store 要求即使資料僅在裝置端處理或直連第三方服務（不經開發者伺服器），涉及敏感類別仍須誠實揭露並與隱私權政策一致：
- **`Authentication information`（驗證資訊）**：**建議勾選**（若使用者主動登入 PTT，擴充功能會於記憶體中接收 PTT 帳密並直連 `wss://ws.ptt.cc/bbs`；**不持久化儲存、不傳送至開發者伺服器**，於 Privacy Policy 第 2 節已明確說明）。
- **`Website content` / `User activity` / `Web history` / `Location` / `Personally identifiable information` / `Financial` / `Health` / `Personal communications`**：**不勾選**（不追蹤瀏覽紀錄、不收集分析統計、無廣告；若審核員進一步詢問站內信或發文內容，可於下方備註說明僅在擴充功能分頁內直連 PTT 官方伺服器顯示與送出，不收集亦不外傳開發者）。
- **三個 Limited Use 認證核取方塊**：**全部勾選**（不販售資料、僅用於上述單一用途、不用於信用／放款判斷）。
- **Privacy Policy URL**：`https://cmwang.dev/minptt/privacy.html`

### 3.4 給審核員的測試備註（Test instructions）

```text
- Public browsing (Hot articles, Boards, Search, 80-col ANSI Board Mode, Dark/OLED/Light themes, and Settings) works immediately without signing in. Click the MinPtt toolbar icon to open the standalone MinPtt window (or a normal tab when unsupported).
- The extension uses zero remote code, zero ads, zero analytics/telemetry, and zero developer-owned servers. Full source code: https://github.com/chiehmin/minptt
- Link preview cards are disabled by default; enabling "顯示網址預覽卡片" in Settings triggers Chrome's optional https://*/* permission prompt.
- Interactive BBS features (pushing, posting, mailbox) require a PTT account and connect directly to wss://ws.ptt.cc/bbs; credentials are never persisted.
```

---

## 4. 首次上架後：自動化更新（Chrome Web Store API v2）

目前已在 Developer Dashboard 建立項目（待審核通過後將自動發布）：
1. **Item ID**：`ecmijkfnaplochmjopjeajkelfojfigm`（審核通過後公開網址：`https://chromewebstore.google.com/detail/ecmijkfnaplochmjopjeajkelfojfigm`）
2. **Publisher ID**：`ff15b0d1-9a1f-4fa8-b35b-2335a999ce9d`
3. Google Cloud Service Account 或 OAuth 2.0 憑證（僅授權 `https://www.googleapis.com/auth/chromewebstore` scope）

之後即可在 GitHub Repository Secrets 新增 `CWS_PUBLISHER_ID`、`CWS_ITEM_ID`、`CWS_CLIENT_ID`、`CWS_CLIENT_SECRET`、`CWS_REFRESH_TOKEN`，並補上獨立 GitHub Actions workflow（於穩定 `v*` Tag 自動建置 `dist-extension.zip` 並呼叫 Chrome Web Store API v2 上傳草稿或送審）。
