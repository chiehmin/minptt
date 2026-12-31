# MinPtt Google Play Store 上架與審核實戰手冊

本文件彙整 MinPtt（`dev.cmwang.minptt`）在 Google Play Console 送審所需的簽章 AAB 建置、商店素材、中英文文案、資料安全表單（Data Safety）、分級問卷（IARC）與個人帳號封閉測試（Closed Testing）核對清單。

---

## 1. 專案內已備妥的合規項目與素材

- **Play Store 簽章 AAB（自動關閉自動更新與檢查更新，保留版本號顯示）**：
  - `.github/workflows/mobile.yml` 在每次推送 `main`（偵測到 `ANDROID_KEYSTORE_*` Secrets 時）、每次 `v*` Release Tag 以及手動 `workflow_dispatch`（`playstore_release=true`）時，都會自動以 `npm run build:mobile:playstore`（`VITE_DISTRIBUTION_CHANNEL=playstore`）建置並簽署產出 `minptt-<version>-playstore.aab`，完全不需要手動編譯。
  - **取得位置**：每次 `main` 建置皆會上傳至 GitHub Actions Artifact **`minptt-android-aab`**；正式版 `v*` Tag 則會一併附加在 **GitHub Release** 資產清單中（與 `.apk`、`.ipa` 並列）。
  - **Nightly 自動推送至 Google Play Internal testing**：獨立 workflow **Upload Nightly Android Build to Google Play Internal Testing**（`.github/workflows/playstore-nightly.yml`）會在 `mobile.yml` 於 `main` 分支 `push` 成功後自動下載 `minptt-android-aab` 並透過 `scripts/upload-play-internal.mjs` 上傳至 **`internal`** 測試軌道（不碰 Production）。需設定 Repository Secret `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` 與 Repository Variable `AUTO_PLAYSTORE_NIGHTLY = true`（移除或改值即可暫停自動推送；仍可隨時手動 `workflow_dispatch`）。
  - **正式 `v*` Tag 自動上傳為 Production Draft 草稿**：設定 Repository Variable `AUTO_STORE_RELEASE = true`（並於 Play Console 授予 `minptt-play-ci` 僅限 MinPtt 的「Release to production」權限）後，每次推送穩定版 Tag（如 `v0.4.12`），`mobile.yml` 的 `playstore-draft` job 會自動以 `--track production --status draft --allow-production-draft` 將簽章 AAB 暫存為 Google Play **Production Draft 草稿**（絕不自動發布或自動送審），確認雙語發行說明無誤後於後台點送審即可。
- **最小權限與安全強化**：
  - `AndroidManifest.xml` 僅直接宣告 `android.permission.INTERNET`，並設定 `android:allowBackup="false"`；整合 Google Play Billing 9.2.1 SDK 後，合併清單會自動帶入 `com.android.vending.BILLING` 與 `android.permission.ACCESS_NETWORK_STATE`。
  - PTT 帳密以 `AndroidKeyStore` AES-256-GCM 加密存於本機。
  - 內建 18+ 看板預設關閉、封鎖作者、關鍵字過濾、單篇文章／推文檢舉並即時隱藏（`ReportContentModal`），以及設定頁／登入頁之隱私權與使用條款連結。
- **自願性消耗型內購（僅限 Play Store AAB）**：
  - 於 Play Console → Monetize → One-time products 建立 4 個消耗型商品（不解鎖任何功能、純屬自願贊助；價格由商店後台設定並於 App 動態顯示）：
    - `dev.cmwang.minptt.tip.espresso`（一杯美式，NT$50）
    - `dev.cmwang.minptt.tip.latte`（一杯拿鐵，NT$100）
    - `dev.cmwang.minptt.tip.double`（一杯手沖，NT$150）
    - `dev.cmwang.minptt.tip.beans`（一杯單品，NT$300）
- **已就緒的商店視覺素材**（可透過 `node scripts/generate-playstore-assets.mjs` 重新產生）：
  - **App Icon（`512×512` 滿版無透明角 PNG）**：`docs/screenshots/playstore/app-icon-512.png`
  - **置頂大圖 Feature Graphic（`1024×500` PNG）**：
    - 繁體中文：`docs/screenshots/playstore/feature-graphic-1024x500.png`
    - English：`docs/screenshots/playstore/feature-graphic-en-1024x500.png`
  - **手機截圖（5 張，`828×1620` 無 iOS 介面）**：`docs/screenshots/playstore/phone/`
  - **10 吋平板／Chromebook 截圖（2 張，`1920×1206`）**：`docs/screenshots/playstore/tablet/`
  - **商店截圖合規自檢（上傳前必檢）**：每張商店截圖與置頂大圖皆不得出現 18+ 提示橫幅（如「滿 18 歲並納入」）、18+ 看板、軍事／暴力／犯罪／政治爭議新聞、粗俗用語或 `(本文已被移除)` 列表項，且 Android 截圖不得出現任何 iOS 狀態列或底部指示條（詳見 `.agents/skills/site-screenshots/SKILL.md` 第 3 節）。
- **已上線的官方合規網址（HTTP 200）**：
  - 隱私權政策：`https://cmwang.dev/minptt/privacy.html`
  - 使用條款：`https://cmwang.dev/minptt/terms.html`
  - 支援頁面：`https://cmwang.dev/minptt/support.html`

---

## 2. Main Store Listing（商店資訊文案）

### 繁體中文（台灣 `zh-TW`）

- **應用程式名稱（30 字內）**：`MinPtt - 純淨開源 PTT`（或 `MinPtt`）
- **簡短說明（80 字內）**：
  `免費、零廣告、開源直連的現代批踢踢（PTT）閱讀器，支援 80 欄看板模式與即時推文。`
- **完整說明（4000 字內）**：
  ```text
  MinPtt 是一款免費、完全無廣告且 MIT 授權開源的批踢踢實業坊（PTT）第三方閱讀與互動應用程式，支援 Android 手機與平板多欄排版。

  【核心特色】
  • 零伺服器直連與硬體加密：瀏覽看板與文章直連 PTT 官方網站，推文、發文、站內信與我的最愛同步隨需直連 PTT BBS；帳密僅以 AndroidKeyStore AES-256-GCM 加密儲存於本機（停用雲端備份），不經由開發者伺服器。
  • 免登入即可閱讀：開啟 App 就能瀏覽全站熱門文章、熱門看板、站內搜尋與推文討論。
  • 自動偵測 80 欄 ANSI 看板模式：看 NBA Boxscore、棒球文字轉播與 ANSI 表格自動原色零折行顯示。
  • 流暢互動與閱讀體驗：支援即時拉取新推文、長文多段自動分段推文、回覆／修文／刪文、站內信箱、我的最愛雙向同步，以及平板雙欄工作區。
  • 護眼主題與自訂字體：提供深邃暗黑、純黑 OLED、清爽淺色三種主題，支援連續字體縮放、現代／PTT 原色推文配色與可選隱藏熱門縮圖。
  • 完善的內容安全管理：預設關閉 18 歲以上分級看板，內建一鍵封鎖作者、標題關鍵字過濾，以及單篇文章／推文檢舉與即時隱藏功能。

  【免責聲明】
  MinPtt 為獨立第三方開源應用程式，與國立臺灣大學及批踢踢實業坊官方無關。完整原始碼公開於 GitHub（chiehmin/minptt）。
  ```

### English (`en-US`)

- **App name**：`MinPtt - Ad-Free PTT Client`
- **Short description（80 chars max）**：
  `Free, ad-free, open-source PTT reader with 80-col ANSI mode & live comments.`
- **Full description**：
  ```text
  MinPtt is a free, ad-free, MIT-licensed open-source third-party client for PTT (批踢踢實業坊), designed for clean reading on Android phones and tablets.

  Key Features:
  • Direct Connection & AndroidKeyStore Encryption: Connects directly to official PTT servers with no developer relay. Optional saved credentials stay encrypted on-device in AndroidKeyStore (cloud backup disabled).
  • Browse Without Login: Read hot posts, browse boards, and search articles immediately without signing in.
  • 80-Column ANSI Board Mode: Auto-detects ANSI art and boxscore tables for crisp zero-wrap rendering.
  • Live Comments & Full BBS Features: Real-time comment updates, auto-split long replies, posting, editing, deleting, mailbox, and two-way PTT Favorites sync.
  • Customizable Reading Experience: Dark, OLED Black, and High-Contrast Light themes, continuous font scaling, and modern/classic comment styles.
  • Safety & Moderation Controls: Mature (18+) boards are off by default, with built-in author blocking, keyword filtering, and one-tap content reporting/hiding.
  ```

---

## 3. App Content（應用程式內容聲明對照）

| Play Console 項目 | 建議填寫 |
| :--- | :--- |
| **Privacy Policy** | `https://cmwang.dev/minptt/privacy.html` |
| **Ads（廣告）** | **No, my app does not contain ads** |
| **App access（應用程式存取權）** | 建議選 **All or some functionality is restricted**，說明「瀏覽所有公開看板與文章免登入；若審核員要測試推文／發文／信箱，請使用下方測試 PTT 帳號於 `Test` 板測試」（填一組未啟用 2FA 之 PTT 測試帳密） |
| **Content rating（內容分級 IARC）** | 類別選 **Social / Communication（社交／通訊）**；User-generated content 選 **Yes**；Mature / 18+ boards 存在但預設關閉 → 依問卷誠實填寫，通常取得 **16+ / 18+（輔 15 / 限制級）** |
| **Target audience（目標對象）** | 僅勾選 **18 and over**（避免觸發 Families Policy 兒童審查） |
| **News / COVID-19 / Health / Financial / Government** | 全部選 **No** |
| **Data Safety（資料安全）** | 見下方第 4 節 |

---

## 4. Data Safety（資料安全表單對照）

與 `site/privacy.html` 保持 100% 一致：

1. **Does your app collect or share any of the required user data types?** → **Yes**（若未來以 `VITE_DISABLE_ANALYTICS=true` 編譯則可選 **No**）
2. **Is all of the user data collected by your app encrypted in transit?** → **Yes**（全站 HTTPS）
3. **Which of the following methods of account creation does your app support?** → **My app does not allow users to create an account**（第三方 PTT 客戶端，無自有帳號系統）
4. **Do you provide a way for users to request that their data is deleted?** → **No**（僅收集無法識別個人身分之匿名統計，且可於設定一鍵關閉；無個人資料儲存於開發者伺服器）
5. **Data types collected（僅勾選 Collected，全部 NOT Shared）**：
   > 因首次冷啟動預設即發送當日第 1 次匿名統計（使用者須進入「設定 → 匿名使用統計」方可關閉後續所有統計），依 Google Play Data Safety 規範 `Optional` 請填 **No（Required）**。
   - **Location → Approximate location**：Collected = Yes, Shared = No, Optional = No, Purpose = **Analytics**（Umami Cloud 依標準 HTTPS 連線 IP 推算之粗略地區；不請求裝置定位權限）
   - **App activity → App interactions**：Collected = Yes, Shared = No, Optional = No, Purpose = **Analytics**
   - **Device or other IDs**：**必須勾選** Collected = Yes, Shared = No, Optional = No, Purpose = **Analytics**（對應本機 `localStorage` 隨機安裝 UUID，用於每日匿名去重；完全不關聯身分、非 Advertising ID）
   - 其餘所有個人資料（帳號密碼、姓名、Email、訊息、照片、Diagnostics 等）：**不勾選**（帳密僅存本機 AndroidKeyStore 並直連 PTT，不經由開發者伺服器）。

---

## 5. 個人開發者帳號封閉測試提醒（Closed Testing）

若此 Google Play Console 為 2023 年 11 月後註冊的**個人帳號（Personal Account）**：
- 首次發布至 **Production（正式版）** 前，Google Play 規定須先建立 **Closed testing（封閉測試）**，邀請至少 **12 位測試人員連續 opt-in 測試滿 14 天**，才可點擊「Apply for production」。
- 可同時於 **Internal testing（內部測試）** 先快速上傳 `.aab` 驗證簽章、安裝與 Play Store 審查無誤，再升級至 Closed testing！
