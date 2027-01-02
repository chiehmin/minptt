# MinPtt iOS App Store 上架與送審實戰手冊

本文件記錄 MinPtt（`dev.cmwang.minptt`，Universal **iPhone / iPad**）提交至 Apple App Store 所需的開發者帳號設定、建置與上傳流程、App Store Connect 問卷對照表、商店文案、審核員備忘錄（Review Notes）及截圖擷取步驟。

---

## 1. 專案內已備妥的合規前置作業

- **Universal（iPhone + iPad）目標**：`ios/App/App.xcodeproj/project.pbxproj` 已設為 `TARGETED_DEVICE_FAMILY = "1,2"`（原生支援 iPhone、iPad / iPad mini 全螢幕與多工視窗，以及 **iPhone Duo** 展開內螢幕的 `.regular` horizontal size class），送審時須同時於 App Store Connect 提供 iPhone 6.9" 與 iPad 13" 截圖。CI 以 **Xcode 27.1 / `iphoneos27.1` SDK** 建置。
- **App Store 建置通道（停用自更新）**：`npm run build:mobile:appstore` 帶入 `VITE_DISTRIBUTION_CHANNEL=appstore`，完全切換為 `noopUpdateProvider`（零 GitHub API 請求），並隱藏更新橫幅與設定頁「檢查更新」區塊（符合 Guideline 2.5.2）。
- **Privacy Manifest**：`ios/App/App/PrivacyInfo.xcprivacy` 已註冊於 Xcode target Resources，宣告 `NSPrivacyTracking = false` 與非關聯身分之裝置識別碼（`Device ID`，本機隨機安裝識別碼）、產品互動（`Product Interaction`）與粗略位置（`Coarse Location`，Umami Cloud 依連線 IP 推算之國家／地區）。
- **Info.plist 權限與語系**：
  - `ITSAppUsesNonExemptEncryption = false`
  - `NSCameraUsageDescription` + `NSPhotoLibraryUsageDescription` + `NSPhotoLibraryAddUsageDescription`
  - `CFBundleDevelopmentRegion = zh-Hant`、`CFBundleLocalizations = ["zh-Hant"]`（與純繁體中文介面一致）
- **UGC 安全機制（Guideline 1.2）**：
  - 預設關閉 18+ 看板（`over18Confirmed = false`）
  - 文章 `⋯` 更多選單、文章列表長按選單、推文操作選單均提供 **「檢舉／隱藏」**（即時隱藏並附預填 Email 回報）與 **「封鎖作者」**
  - 設定頁內建「黑名單與關鍵字過濾」、「還原已隱藏內容」以及可點擊之 **隱私權政策 / 使用條款 / 支援頁面**
  - 登入視窗附有《使用條款與社群規範》與《隱私權政策》同意聲明
- **自願性消耗型內購（僅限 App Store／TestFlight 版本，Guideline 3.1.1）**：
  - 透過 StoreKit 2 支援 4 個一次性消耗型商品（不解鎖任何功能，故無須「恢復購買」按鈕；無任何外部付款連結）：
    - `dev.cmwang.minptt.tip.espresso`（一杯美式，NT$50）
    - `dev.cmwang.minptt.tip.latte`（一杯拿鐵，NT$100）
    - `dev.cmwang.minptt.tip.double`（一杯手沖，NT$150）
    - `dev.cmwang.minptt.tip.beans`（一杯單品，NT$300）
- **對外合規網頁（GitHub Pages `https://cmwang.dev/minptt/`）**：
  - 隱私權政策：`https://cmwang.dev/minptt/privacy.html`
  - 使用條款（EULA）：`https://cmwang.dev/minptt/terms.html`
  - 支援頁面（Support URL）：`https://cmwang.dev/minptt/support.html`

---

## 2. Apple Developer 與 App Store Connect 一次性設定

1. **加入 Apple Developer Program（USD $99/年）**並記下 **Team ID**（Membership Details 頁面 10 碼英數）。
2. **註冊 Explicit App ID**：
   - 前往 [Certificates, Identifiers & Profiles → Identifiers](https://developer.apple.com/account/resources/identifiers/list)
   - 新增 App ID：`dev.cmwang.minptt`（無須勾選額外 Capabilities；標準 Keychain 由系統自動授權）。
3. **建立 App Store Connect 專案**：
   - 前往 [App Store Connect → Apps → `+`](https://appstoreconnect.apple.com/apps)
   - Platform：iOS
   - Name：`MinPtt`（若名稱被佔用可用 `MinPtt - 純淨開源 PTT`）
   - Primary Language：Traditional Chinese (`zh-Hant`)
   - Bundle ID：`dev.cmwang.minptt`
   - SKU：`dev.cmwang.minptt`
4. **建立 App Store Connect API Key（用於 CI 自動簽章與 TestFlight 上傳）**：
   - 前往 App Store Connect → Users and Access → Integrations → App Store Connect API → Generate API Key（角色選 **App Manager**）。
   - 下載 `AuthKey_<KEY_ID>.p8`（僅能下載一次），並設定以下 **GitHub Repository Secrets**：
     - `APPLE_TEAM_ID`：10 碼 Apple Team ID
     - `ASC_API_KEY_ID`：API Key ID
     - `ASC_ISSUER_ID`：Issuer ID（UUID）
     - `ASC_API_KEY_BASE64`：`base64 -i AuthKey_<KEY_ID>.p8 | tr -d '\n'`

---

## 3. 建置與上傳至 TestFlight / App Store Connect

### 方式 A：每次 `main` 推送自動上傳 Nightly 至 TestFlight（推薦）

獨立 workflow **Upload Nightly iOS Build to TestFlight**（`.github/workflows/testflight-nightly.yml`）會在 **Mobile App (Android APK & iOS Build)** 於 `main` 分支的 `push` 執行成功後自動觸發：

1. **總開關**：透過 GitHub → Settings → Secrets and variables → Actions → **Variables** 的 `AUTO_TESTFLIGHT_NIGHTLY = true` 控制（移除或改為其他值即可暫停自動上傳；仍可隨時手動 `workflow_dispatch`）。
2. **版號規則（與所有 Nightly 管道一致，並避免與已上架正式版衝突）**：由 `scripts/resolve-nightly-version.mjs` 統一決定（若 `package.json` 設有且大於 `version` 的 `nightlyVersion`，例如 `0.5.0`，則採用之；否則自動使用下一個 patch 版號，例如 `0.5.0` → `0.5.1`）。Apple 規範 `CFBundleShortVersionString` 僅能為三段數字（因此 TestFlight 顯示 `0.5.0 (183)`），`CFBundleVersion` 沿用上游 `mobile.yml` 的 `run_number`（手動觸發時為 `<mobile_run>.<tf_run>`），App 內設定頁則顯示 `0.5.0-nightly+<build>.<sha>` 方便辨識 commit。
3. **排隊覆蓋**：採用獨立 `concurrency`（`cancel-in-progress: true`），短時間連推多筆 commit 時會自動取消舊排隊、只上傳最新一筆，且不阻塞 Android APK／無簽章 IPA 的 Nightly 發布。
4. **內部自動分發**：於 App Store Connect → TestFlight → 內部測試群組開啟 **Enable automatic distribution**，Apple 處理完成（約 5–15 分鐘）後即自動推播更新。

### 方式 B：推正式 `v*` Tag 自動上傳／或手動觸發 App Store 送審 IPA

- **推正式 `v*` Tag 自動上傳（推薦，已預設開啟）**：設定 Repository Variable `AUTO_STORE_RELEASE = true` 後，每次推送穩定版 Tag（如 `v0.4.12`，不含 `-` pre-release 後綴），`.github/workflows/mobile.yml` 的 `Build Signed iOS App Store IPA` 會自動於 `xcode-27` 執行 `npm run build:mobile:appstore`，雲端簽章打包乾淨正式版並透過 `xcrun altool` 直傳 App Store Connect（不自動送審，保留人工於後台確認文案後送審）。
- **手動觸發（隨時可補跑）**：前往 GitHub → Actions → **Mobile App (Android APK & iOS Build)** → **Run workflow**，勾選 **`appstore_release = true`** 與 **`appstore_upload = true`**。

### 方式 C：本機 Xcode 27 Archive 上傳

```bash
npm run build:mobile:appstore
node scripts/sync-version.mjs --ios-only "$(node -p "require('./package.json').version")" --build-number 100
npm run cap:sync:ios
open ios/App/App.xcodeproj
```

在 Xcode 中：
1. 選擇 **App target → Signing & Capabilities**，勾選 **Automatically manage signing** 並選取你的 Team。
2. Destination 選 **Any iOS Device (arm64)**，點選 **Product → Archive**。
3. 在 Organizer 可點右鍵 **Generate Privacy Report** 再次確認 Privacy Manifest，接著點 **Distribute App → App Store Connect → Upload**。

> **備註（純「未收集資料」選項）**：若未來希望在 App Store 顯示「未收集資料（Data Not Collected）」徽章，只需在 App Store 建置時額外加入 `VITE_DISABLE_ANALYTICS=true` 並將 `ios/App/App/PrivacyInfo.xcprivacy` 的 `NSPrivacyCollectedDataTypes` 改為 `<array/>` 即可。

---

## 4. App Store Connect 問卷逐題填寫對照

### 4.1 App Privacy（隱私權營養標示）

| 項目 | 建議勾選 | 說明（與 `PrivacyInfo.xcprivacy` 一致） |
| :--- | :--- | :--- |
| Privacy Policy URL | `https://cmwang.dev/minptt/privacy.html` | 雙語隱私權政策 |
| Do you or your third-party partners collect data from this app? | **Yes** | 預設啟用的無 Cookie 匿名統計（Umami，每日最多 1 次，可於設定一鍵關閉） |
| **Identifiers → Device ID** | 勾選 | Purpose: **Analytics**；Linked to User: **No**；Used for Tracking: **No**（對應本機隨機安裝 UUID，用於每日去重） |
| **Usage Data → Product Interaction** | 勾選 | Purpose: **Analytics**；Linked to User: **No**；Used for Tracking: **No** |
| **Location → Coarse Location** | 勾選 | Purpose: **Analytics**；Linked to User: **No**；Used for Tracking: **No**（Umami Cloud 依標準 HTTPS 連線 IP 推算之國家／地區／城市；不請求 GPS／CoreLocation 權限） |
| 其他所有資料類別（聯絡資訊、定位、帳號憑證、使用者內容等） | **不勾選** | PTT 帳密僅存本機 Apple Keychain 並直連 PTT 官方伺服器，絕不經由開發者伺服器 |

### 4.2 Export Compliance（出口合規）

- `Info.plist` 已設定 `ITSAppUsesNonExemptEncryption = false`，上傳後會自動豁免標準 HTTPS/TLS 加密審查。

### 4.3 Age Rating（2026 新制 5 級制）

因 PTT 為公開社群論壇且含成人議題／18+ 看板（App 內預設關閉，需使用者手動確認），問卷請依實況誠實填答：
- Unrestricted Web Access：**No**（外部連結以 `SFSafariViewController` 開啟，App 本體為 PTT 客戶端，但若審核員認定連結可導向任意網站，可依建議填寫）
- User-Generated Content / Mature or Suggestive Themes / Profanity or Crude Humor：勾選 **Frequent/Intense** 或 **Infrequent/Mild**（通常會對應 **16+** 或 **18+**，直接接受高分級可大幅降低內容審核退件率）。

---

## 5. 商店上架文案範本（可直接複製貼上）

### 繁體中文（`zh-Hant`）

- **Name**：`MinPtt`（備案：`MinPtt - 純淨開源 PTT`）
- **Subtitle**（30 字內）：`零廣告、開源直連的現代 PTT 閱讀器`
- **Promotional Text**（170 字內）：
  `免費、零廣告、完全開源的批踢踢實業坊（PTT）iPhone / iPad 閱讀器。免登入即可瀏覽熱門文章與看板，支援 iPhone Duo 合蓋單手與展開雙欄閱讀、iPad 雙欄排版、80 欄 ANSI 看板模式與即時推文。`
- **Keywords**（100 字元內，逗號分隔；**勿**填入 `iPhone` 等 Apple 商標字以免觸犯規範）：
  `PTT,批踢踢,批踢踢實業坊,BBS,看板,熱門文章,NBA,股板,八卦,開源,無廣告,閱讀器,摺疊,折疊,雙欄,雙螢幕`
- **Support URL**：`https://cmwang.dev/minptt/support.html`
- **Marketing URL**：`https://cmwang.dev/minptt/`
- **Copyright**：`2026-2027 Chieh-Min Wang`（跨年時更新為 `2026-<currentYear>`）
- **What's New**（下一版補上 iPhone Duo 3× 截圖與更新時可參考）：
  ```text
  • 完整支援 iPhone Duo：合蓋外螢幕採用右側共享垂直導覽列方便單手操作，展開內螢幕自動切換左列右文雙欄閱讀，並補齊 3× 商店預覽截圖。
  • 新增本機推文追蹤與回覆提醒、文章解析加速與跨模組限流保護。
  • 修正多項捲動、手勢與 iOS 鍵盤轉換細節，提升日常閱讀穩定度。
  ```
- **Description**：
  ```text
  MinPtt 是一款免費、完全無廣告且 MIT 授權開源的批踢踢實業坊（PTT）第三方 iPhone / iPad 客戶端，專為流暢閱讀與直覺操作設計，並原生適配 iPad 雙欄與 iPhone Duo。

  【核心特色】
  • 零伺服器直連與硬體加密：瀏覽直接連線 PTT 官方網站，推文、發文、站內信與我的最愛同步隨需直連 PTT BBS；帳密僅加密存於本機 Apple Keychain，絕不經過開發者伺服器。
  • 免登入即可閱讀：打開 App 立即瀏覽全站熱門文章、熱門看板、站內搜尋與推文討論。
  • 原生適配 iPhone Duo：合蓋外螢幕自動將導覽列收至右側，方便單手拇指操作並保留完整閱讀高度；展開內螢幕即時切換左列右文雙欄閱讀，開合之間流暢銜接。
  • 自動偵測 80 欄 ANSI 看板模式：看 NBA Boxscore、棒球文字轉播與 ANSI 表格自動原色零折行顯示。
  • 即時推文與順暢手勢：支援即時拉取新推文、長文多段自動分段推文、回覆／修文／刪文、站內信箱與左右滑動切換分頁。
  • 舒適護眼與無障礙排版：內建深邃暗黑、純黑 OLED、清爽淺色三種主題，支援 iOS 動態字體縮放、現代／PTT 原色推文配色與可選隱藏熱門縮圖。
  • 完善的內容管理：預設關閉 18 歲以上分級看板，提供一鍵封鎖作者、標題關鍵字過濾，以及單篇文章／推文檢舉與即時隱藏功能。

  【免責聲明】
  MinPtt 為獨立第三方開源應用程式，與國立臺灣大學及批踢踢實業坊官方無關。所有程式碼公開於 GitHub（chiehmin/minptt）。
  ```

### English (`en-US`)

- **Name**：`MinPtt`
- **Subtitle**：`Ad-Free Open-Source PTT Client`
- **Promotional Text**（170 字內）：
  `Free, ad-free, open-source PTT (批踢踢實業坊) reader. Browse hot posts without signing in, with iPhone Duo dual-pane support, 80-col ANSI Board Mode, and live comments.`
- **Keywords**（100 字元內，逗號分隔；avoid Apple trademarks like `iPhone`）：
  `PTT,BBS,Taiwan,forum,reader,open source,ad free,ANSI,NBA,news,community,foldable,dual screen`
- **What's New**：
  ```text
  • Optimized for iPhone Duo: right-edge vertical navigation bar when folded for one-handed browsing, and seamless two-pane list-and-reader layout when unfolded.
  • Added on-device push tracking with reply alerts, faster article parsing, and smarter rate-limit protection.
  • Refined scrolling, swipe gestures, and iOS keyboard transitions for smoother daily reading.
  ```
- **Description**：
  ```text
  MinPtt is a free, ad-free, MIT-licensed open-source third-party client for PTT (批踢踢實業坊), designed for clean reading, effortless one-handed navigation, and native iPhone Duo adaptation.

  Key Features:
  • Direct Connection & Keychain Security: Connects directly to official PTT servers with no developer relay. Optional saved credentials stay encrypted on-device in Apple Keychain.
  • Browse Without Login: Read hot articles, browse boards, and search posts immediately without signing in.
  • Made for iPhone Duo: Moves the shared navigation bar to the right edge on the outer display for one-handed use, and expands seamlessly into a side-by-side two-pane reader on the unfolded inner display.
  • 80-Column ANSI Board Mode: Automatically detects ANSI art and boxscore tables for crisp, zero-wrap rendering.
  • Live Comments & Full Interaction: Real-time comment updates, auto-split long replies, posting, editing, deleting, mailbox, and two-way PTT Favorites sync.
  • Customizable Reading Experience: Dark, OLED Black, and High-Contrast Light themes, Dynamic Type support, and classic/modern comment color styles.
  • Safety & Content Controls: Mature (18+) boards are off by default, with built-in author blocking, keyword filtering, and instant content reporting/hiding.
  ```

---

## 6. App Review Notes（審核員備忘錄範本）

將以下內容貼入 App Store Connect 的 **App Review Information → Notes**（並建議於 **Sign-in required** 欄位填入一組已通過手機認證、**關閉兩步驟驗證（2FA）** 的測試用 PTT 帳號，讓審核員能於 `Test` 板驗證推文與信箱功能）：

```text
Thank you for reviewing MinPtt!

1. About the App:
MinPtt is a free, ad-free, MIT-licensed open-source third-party client for PTT (批踢踢實業坊, https://www.ptt.cc), Taiwan's largest public BBS forum. MinPtt operates zero developer relay servers—it connects directly to PTT's official HTTPS and WebSocket endpoints.

2. No Login Required for Browsing (Guideline 5.1.1(ii)):
Reviewers can browse Hot Articles, Boards, Search, and read all public posts and comments immediately without logging in. Logging in with an existing PTT account is optional and only required for interactive BBS actions (commenting, posting, mailbox, and syncing PTT Favorites). If you wish to test authenticated features, you may sign in with the provided demo PTT account and post/comment safely in the public "Test" board.

3. Account Creation / Sign in with Apple / Account Deletion (Guidelines 4.8 & 5.1.1(v)):
MinPtt does NOT create, register, or manage its own user accounts, and does NOT offer any third-party social login services. Users sign in solely with their existing PTT BBS credentials. Saved credentials are stored locally in Apple Keychain only and can be deleted at any time in Settings -> PTT 帳號 (PTT Account).

4. User-Generated Content Safeguards (Guideline 1.2):
- Mature (18+) boards are disabled by default behind an age confirmation gate.
- Report / Hide Content: Tap the More menu ("⋯") in any article (or long-press an article in any list, tap any comment author ID, or open any private mail in 信箱) -> select "檢舉／隱藏此文章" / "檢舉／隱藏此推文" / "檢舉／隱藏此信件" (includes explicit CSAE/CSAM reason). Confirming hides the item immediately on-device (with optional simultaneous author blocking) and opens a follow-up step with a pre-filled Email button, a one-tap copy-report & contact email fallback (chiehmin18@gmail.com, for devices without a mail client), and a web support/form link (reviewed within 24 hours).
- Block Users & Keyword Filters: Available inside the article "⋯" menu, article list long-press menu, comment author menu, private mail reader (immediately hiding the open article/mail as well), and Settings -> 黑名單與關鍵字過濾.
- Terms of Use (EULA) & Privacy Policy: Accessible in Settings -> 隱私與使用統計 and with an explicit agreement checkbox on the Login screen, as well as https://cmwang.dev/minptt/terms.html and https://cmwang.dev/minptt/privacy.html.

5. Camera & Photo Library Permissions:
- NSCameraUsageDescription / NSPhotoLibraryUsageDescription are triggered when a signed-in user opens the post composer or quick-push bar, taps the image upload icon, and chooses Take Photo or Photo Library to attach an image (EXIF stripped on-device before upload). NSPhotoLibraryAddUsageDescription is triggered only when tapping Download inside the image lightbox.

6. Optional Consumable Tip Jar (Guideline 3.1.1):
Settings -> 支持 MinPtt -> 請作者喝杯咖啡 offers 4 voluntary, one-time consumable in-app purchases processed solely via StoreKit 2 (dev.cmwang.minptt.tip.espresso, .latte, .double, .beans). Tips unlock no features or content, so no "Restore Purchases" button is shown. No external payment links exist in the app.

7. iPhone Duo Adaptive Layout (iOS 27.1+):
Built with the iOS 27.1+ SDK. MinPtt bridges UITraitCollection.verticalBarEdge and fold geometry into the UI so the outer cover display tucks navigation onto the shared vertical bar and the unfolded inner display dynamically adapts into a two-pane list-and-reader layout without restarting or letterboxing.
```

---

## 7. 自動擷取 App Store 截圖（iPhone 6.9"、iPad 13" 與 iPhone Duo 3×）與 4+ 合規檢查

### 7.1 支援的顯示規格

| Target ID | 裝置 / 螢幕 | 規定解析度（無 Alpha 通道） | 輸出目錄 | 備註 |
| :--- | :--- | :--- | :--- | :--- |
| `iphone-6.9` | iPhone 6.9"（Dynamic Island） | `1320×2868`（相容 `1290×2796` 等） | `docs/screenshots/appstore/iphone-6.9/` | 必填欄位（Media Manager 標示為 *iPhone with Dynamic Island (medium display)*） |
| `ipad-13` | iPad 13"（2×） | 直向 `2064×2752` ／ 橫向 `2752×2064`（相容 `2048×2732` ／ `2732×2048`） | `docs/screenshots/appstore/ipad-13/` | 必填欄位（Universal `"1,2"` 必附 iPad 13" 截圖） |
| `iphone-duo-outer` | iPhone Duo 外螢幕（合蓋 5.4"） | 直向 `1398×2034` ／ 橫向 `2034×1398` | `docs/screenshots/appstore/iphone-duo-outer/` | 3× 實機尺寸（勿直接拿官網 2× `932×1356` 圖上傳） |
| `iphone-duo-inner` | iPhone Duo 內螢幕（展開 7.6"） | 直向 `2007×2853` ／ 橫向 `2853×2007` | `docs/screenshots/appstore/iphone-duo-inner/` | 3× 實機尺寸（勿直接拿官網 2× `1902×1338` 圖上傳） |

> **Made for iPhone Duo 徽章與期限**：於 App Store Connect 上傳 iPhone Duo 專用截圖即可自動取得 **Made for iPhone Duo** 徽章（無需另外申請）。目前為選填，**2027 年 4 月起**以 iOS 27.1+ SDK 建置的新送審／更新版本將**強制**要求提供。
> **新行銷版位**：App Store Connect 另有選填的 **Header** 與 **Search Results** 視覺素材欄位（位於 `Header and Search Results` 分頁），日後可視需要設計補上。

### 7.2 擷取指令

#### 標準 iPhone 6.9" 與 iPad 13"

```bash
npm run screenshots:ios
npm run screenshots:ios:ipad
```

#### iPhone Duo 3×（外螢幕 ＋ 內螢幕）

Apple 的 `xcrun simctl` 目前**沒有**內建切換摺疊機開合姿態（posture / hinge）的 CLI 指令，因此分兩段執行，中間於 Xcode 的 **Device Hub / Simulator** 視窗手動展開：

```bash
# 1. 先將 iPhone Duo 模擬器保持「合蓋（外螢幕）」狀態，編譯並擷取 1398×2034 截圖（保留開機）
npm run screenshots:ios:duo-outer

# 2. 在 Xcode Device Hub / Simulator 視窗將 iPhone Duo 切換為「展開（內螢幕）」

# 3. 沿用既有編譯產物擷取 2007×2853（或橫向 2853×2007）截圖
npm run screenshots:ios:duo-inner
```

- 腳本會自動帶入 `--mask=ignored` 避免圓角透明遮罩、透過 `simctl io <udid> enumerate` 偵測對應螢幕並驗證解析度；若開合狀態不符或擷取到錯誤螢幕，會中止並提示切換姿態（也可先執行 `xcrun simctl io booted enumerate` 後加上 `--display <id>` 指定螢幕）。
- 查看所有支援目標：`node scripts/capture-appstore-screenshots.mjs --list-targets`。

### 商店截圖 4+ 合規檢查清單（Apple Guideline 2.3.8 / 2.3.9，必檢）

即使 App 本體依 UGC 分級為 16+／18+，**App Store 商店頁面截圖仍須符合 4+ 全年齡安全標準**。每次重新擷取並上傳截圖前，務必逐張目視檢查：

1. **禁止出現 18+ 橫幅或 18+ 看板**：畫面上不得出現 `已略過 ... 18+ 看板`、`滿 18 歲並納入` 提示條，亦不得出現 `Gossiping`、`C_Chat`、`HatePolitics`、`Sex`、`Beauty` 等 18+ 看板。
2. **禁止出現軍事、戰爭、暴力、犯罪或重大政治爭議新聞**：`scripts/capture-appstore-screenshots.mjs` 預設排除 `Stock`（常出現軍事／地緣政治即時新聞）並對候選看板標題與內文執行 `isScreenshotSafeTitle` / `isScreenshotSafeContent` 前置過濾；如遇突發新聞仍須人工複檢。
3. **禁止出現粗話、不雅手勢／用語或大量刪文／水桶公告**：避免 `(本文已被移除)`、`比中指`、髒話或版務懲處公告出現在截圖可見範圍內，必要時自動切換至乾淨看板或常綠範例文章（`NBA/M.1798265140.A.C62`、`Soft_Job/M.1797814677.A.688`）。
4. **檔案格式規範**：每張皆須為不透明 PNG（`hasAlpha: no`）、精準符合上方目標解析度（`1320×2868`、`2064×2752`/`2752×2064` 相容 `2048×2732`/`2732×2048`、`1398×2034`/`2034×1398` 或 `2007×2853`/`2853×2007`）、完整載入無骨架／錯誤提示，且狀態列為乾淨 `9:41`。

---

## 8. App Store 編輯精選提名（Featuring Nominations）草稿

前往 **App Store Connect → MinPtt → Featuring → Nominations → Get Started** 提交（建議**先**隨新版上傳 iPhone Duo 3× 截圖、確認 `Made for iPhone Duo` 徽章就緒後再送出，並將預計發佈日期設在提交後約 2–3 週的視窗）。

| 欄位 | 建議填寫值 |
| :--- | :--- |
| **Related Apps** | `MinPtt`（Apple ID：`6853591373`） |
| **Nomination Type** | `App Enhancements`（`0.4.11` 上架後隨更新提名）；若於首發窗口期則改選 `App Launch` |
| **Nomination Name**（≤ 60 字元） | `MinPtt — Ad-Free PTT Reader Optimized for iPhone Duo`（52 字元） |
| **Target Countries / Regions** | Taiwan（可加上 Hong Kong、Macao、Singapore、United States 等海外華語社群地區） |
| **Publish Date (Start / End)** | 填入下一版預計發佈日期起算之 1–2 週視窗 |

### Nomination Description（英文，≤ 1,000 字元，可直接貼上）

```text
MinPtt is a free, ad-free, MIT-licensed open-source reader for PTT (批踢踢實業坊), Taiwan's largest online community—rebuilt from the ground up with native iOS 27.1 support for iPhone Duo.

When folded, MinPtt follows iPhone Duo's shared verticalBarEdge navigation bar along the right edge, keeping tabs effortless to reach one-handed while maximizing vertical reading space. Unfolding instantly transitions into a clean, side-by-side two-pane workspace—browse boards or hot feeds on the left while reading posts and live comments on the right, with zero restarts or letterboxing.

Beyond foldable ergonomics, MinPtt separates reading from persistent BBS connections so switching between Wi-Fi, 5G, and elevators never interrupts readers with disconnect alerts. It also includes an auto-detected 80-column ANSI Board Mode for crisp, zero-wrap sports boxscores, on-device hot article ranking and reply tracking, Apple Keychain multi-account encryption, and zero developer relay servers.
```

> **送出前確認**：
> - `Nomination Type` 與 `Related Apps` 送出後無法修改，請確認無誤。
> - 切勿在提名內容提及任何競品 PTT App 名稱。
> - 若 Apple 台灣區編輯來信需要中文補充簡介，可直接附上上方繁中版 `Description` 與官網（`https://cmwang.dev/minptt/`）。
