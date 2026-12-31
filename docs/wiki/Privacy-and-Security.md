# 隱私與安全性

MinPtt 以 **開源透明、憑證本機硬體加密、最小權限邊界** 為核心原則設計，所有程式碼皆可於 [GitHub Repository](https://github.com/chiehmin/minptt) 公開檢視。

---

## 1. v2 多帳號硬體加密儲存庫（Apple Keychain / AndroidKeyStore）

當你登入並儲存 PTT 帳號以便互動操作時**隨需連線（On-Demand）**（搭配防風暴冷卻保護）與多帳號一鍵切換時，所有帳號密碼**絕不會**寫入瀏覽器 `localStorage`，也不會上傳至任何第三方伺服器或雲端資料庫：

- **v2 多帳號加密架構（`version: 2`）**：
  - 支援在同一裝置上安全儲存多組 PTT 帳號並記錄目前啟用帳號（`activeUsername`），可隨時於登入面板或設定頁一鍵切換登入。
  - **登出預設安全保留清單**：執行登出時預設僅停用目前工作階段（`deactivateOnly`），保留系統金鑰庫中的已存帳號清單以利快速切回；使用者亦可隨時個別刪除任一已存帳號，或一次清除全部本機憑證。
- **iOS / iPadOS（`PttNativePlugin.swift`）**：
  - 使用系統原生 **Apple Keychain**（`kSecClassGenericPassword`，service：`dev.cmwang.minptt.ptt`）加密儲存，並限制僅限本裝置（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`）。
  - **重新安裝自動清理（升級安全哨兵）**：因 iOS 系統在解除安裝 App 後不會自動刪除 Keychain 項目，MinPtt 於初次啟動時透過 `UserDefaults` 哨兵旗標檢查既有 `Library/WebKit/WebsiteData` 目錄——僅在哨兵不存在**且** `Library/WebKit/WebsiteData` 不存在（代表全新安裝／移除後重裝）時清除殘留 Keychain 項目；既有使用者原地升級時會完整保留已儲存帳號。
  - **暫時性錯誤保護**：更新 Keychain 時僅在項目不存在（`errSecItemNotFound`）時改走新增流程；若遭遇裝置鎖定（如 `-25308`）或暫時性 I/O 錯誤會直接回傳錯誤，絕不刪除既有帳號庫。
- **Android（`PttNativePlugin.java`）**：
  - 使用硬體支援的 **AndroidKeyStore** 產生對稱金鑰（`AES-256-GCM`），以同步 `commit()` 寫入 App 專屬私密空間並驗證寫入結果；若系統金鑰遭撤銷或損毀（`KeyPermanentlyInvalidatedException` / `InvalidKeyException` / `UnrecoverableKeyException`），會安全移除並重建金鑰別名以免鎖死。
  - 於 `AndroidManifest.xml` 同時設定 `android:allowBackup="false"`、`android:fullBackupContent="@xml/backup_rules"` 與 `android:dataExtractionRules="@xml/data_extraction_rules"`，全面排除雲端備份與 Android 裝置間轉移（D2D）複製 App 資料。
- **連線傳輸**：
  - 登入帳號與密碼直接透過 TLS 加密連線送往批踢踢官方站台（`wss://ws.ptt.cc/bbs`）。

---

## 2. 網路白名單與重導向安全邊界

原生橋接外掛 `PttNative` 對所有網路請求強制套用最小權限白名單：

- **網域、連接埠與 Origin 白名單鎖死**：原生 HTTP 僅允許連線 `https://www.ptt.cc`（僅限預設／443 連接埠，禁止 URL `userinfo`），原生 WebSocket 僅允許連線 `wss://ws.ptt.cc`（僅限預設／443 連接埠，禁止 URL `userinfo`，並強制鎖定 `Origin: https://term.ptt.cc`），拒絕任何其他網域、非標準連接埠、明文 HTTP 或內網位址。
- **重導向防護**：HTTP 請求停用自動跟隨重導向並逐跳驗證每一次 3xx 目標（最多 5 次），若跳轉離開 `https://www.ptt.cc` 會立即阻斷。
- **回應大小上限**：單次 HTTP 回應硬性限制最大 8 MB；熱門文章縮圖預載額外限制 `maxBytes` 為 48 KB，兼顧省流量與安全性。
- **外部連結隔離**：點擊文章內外部網址時，透過系統原生 **SFSafariViewController**（iOS）或 **Chrome Custom Tabs**（Android）開啟，與 App 主程序隔離。
- **選配自架中繼保護（`server/`）**：Node.js 中繼伺服端強制檢查 WebSocket Origin 白名單、設定 256 KB 單筆訊息上限與最多 20 個並發連線，且禁止萬用字元 `*` CORS 設定。

---

## 3. 零 XSS 結構化渲染與媒體隱私

- **絕不使用 `dangerouslySetInnerHTML`**：所有自 `www.ptt.cc` 取得的 HTML 皆經由 `DOMParser` 解析為純資料結構節點（文字、ANSI 色彩 token、`2ch` SVG 框線格、連結、圖片、YouTube 卡片），從結構上杜絕跨站腳本（XSS）注入風險。
- **外連圖片隱私保護**：一般文章與推文圖片皆加上 `referrerPolicy="no-referrer"`，不向外部圖床洩漏來源頁面；僅少數因防盜鏈限制而要求來源網域的圖床（如 `i.verb.tw`／`img.verb.tw`）套用 `strict-origin-when-cross-origin`（與隱私權政策一致）。
- **上傳圖片中繼資料清除（Fail-Closed）**：透過發文框或推文列上傳圖片時，優先以本機 Canvas 重編碼清除 EXIF／GPS 等中繼資料；若 Canvas 不可用或解碼失敗，自動改以零依賴二進位清除器（`src/lib/imageMetadataStrip.ts`）移除 JPEG／PNG／WebP 敏感區段與尾端資料。GIF 圖片則驗證 `GIF87a`/`GIF89a` 魔術位元組並移除 Comment、Plain Text、XMP 等非動畫擴充與尾端資料（保留 `NETSCAPE2.0`／`ANIMEXTS1.0` 動圖資訊）。若解析失敗或格式不符即**直接拒絕上傳**，不會略過清除；並支援於上傳途中取消原生／網頁請求。
- **圖片下載安全邊界**：在圖片檢視器點擊下載時，原生 `saveImage` 複用連結預覽的 SSRF 防護（僅允許 `http`/`https` 公開主機與 `80`/`443` 連接埠、禁止 `userinfo`、DNS 解析封鎖私網／迴路／中繼資料位址、最多 4 跳逐跳驗證重導向、完全停用 Cookie 與 `Referer`）、硬性限制單張大小 20 MB，並驗證圖片 `Content-Type`（`application/octet-stream` 或缺省時強制檢查魔術位元組，拒絕 HTML／SVG）。
- **最小化裝置權限（相機、相簿與剪貼簿）**：僅在使用者主動點選上傳圖片並選擇「拍照」或「挑選相片」時請求相機（iOS `NSCameraUsageDescription`）或相簿權限（iOS `NSPhotoLibraryUsageDescription`）；儲存圖片時 iOS 僅請求單向寫入權限（`NSPhotoLibraryAddUsageDescription`），Android 10+ 透過系統 `MediaStore`（Android 7–9 透過系統 `ACTION_CREATE_DOCUMENT` 對話框）寫入，不額外宣告儲存權限（因整合 Google Play Billing SDK，Android 建置合併清單會自動包含 `com.android.vending.BILLING` 與 `ACCESS_NETWORK_STATE`）；複製推文或 `#AID` 僅透過原生 API 執行**單向寫入**剪貼簿，絕不讀取使用者既有的剪貼簿內容。
- **自願性商店內購贊助（僅限 App Store／Google Play 版本）**：設定頁提供一次性消耗型「請作者喝杯咖啡」贊助品項（不解鎖任何額外功能），所有付款與交易驗證皆由 Apple StoreKit 2 或 Google Play Billing 直接處理；MinPtt 不收集、不傳輸亦不在任何開發者伺服器儲存付款方式、收據或購買紀錄（Android 端僅於本機 `SharedPreferences` 暫存單一布林旗標，以便在交易待處理或中斷時自動完成核銷）。

---

## 4. 透明、無 Cookie 的匿名使用統計與可插拔更新

MinPtt **沒有任何廣告，也不包含商業廣告追蹤 SDK**。

- **無 Cookie 匿名彙總統計（Umami）**：僅用於掌握各平台的大致活躍人數，每天（UTC）最多傳送 **1 次**。
  - **僅收集**：作業系統平台（`ios` / `android` / `web`）、系統／瀏覽器語系、粗略螢幕解析度與一組僅存於本機 `localStorage` 的純隨機識別碼 `installId`（UUID v4，用於計算匿名人數去重，絕非由硬體序號、IP 或 PTT 帳號推導）。此外，標準 HTTPS 傳輸會包含連線 **IP 位址**與 **User-Agent**，Umami Cloud 會據此推算粗略地區（國家／地區／城市）與作業系統類型，不關聯任何個人身分，亦**不追蹤**登入、推文、發文、站內信等個別操作事件。
  - **絕不收集**：你的 PTT 帳號、密碼、瀏覽看板、文章編號、推文文字、站內信內容或任何可識別個人身分的資料（零 PII）。
  - **備援轉發端點**：預設傳送至 `gateway.umami.is`；僅在主端點遭遇網路失敗、逾時或 HTTP 403／451／5xx 時，自動備援至 `mp-edge.chiehmin18.workers.dev`（Cloudflare Workers 遙測轉發代理），且僅於代理成功回應時暫時快取該工作階段的備援狀態。
  - **隨時退出與試用模式停用**：可隨時在 App 內 **設定 → 匿名使用統計** 一鍵關閉（會立即中止進行中的統計請求並清除記憶體中的工作階段快取 token）；線上試用（Demo）模式會自動停用統計傳送；自行從原始碼建置時可設定 `VITE_DISABLE_ANALYTICS=true` 於編譯期完全停用。
- **商店合規的自我更新隔離**：於 App Store / Google Play 建置（`VITE_DISTRIBUTION_CHANNEL=appstore|playstore`）或設定 `VITE_ENABLE_SELF_UPDATE=false` 時，更新模組切換為零網路請求的 `noopUpdateProvider`，不向任何外部端點發送版本查詢。

---

## 5. 選用第三方端點揭露

除批踢踢官方站台（`www.ptt.cc`、`ws.ptt.cc`）與 Umami 主收集端點（`gateway.umami.is`）外，MinPtt 僅於下列情境連線以下第三方端點（圖片上傳與縮網址請求均停用 Cookie 並禁止自動跟隨重導向）：

| 端點 | 用途 | 觸發條件 | 傳送內容 |
| --- | --- | --- | --- |
| `freeimage.host` | 圖片上傳（主要圖床） | 僅在使用者於發文／推文列主動選擇上傳圖片時 | 已於本機清除 EXIF／GPS 中繼資料的圖片檔案 |
| `catbox.moe` | 圖片上傳（自動備援圖床） | 僅在 `freeimage.host` 上傳失敗時 | 同上（已清除中繼資料的圖片檔案） |
| `is.gd` | 縮網址（主要服務） | 僅在使用者於編輯器主動點擊縮網址時 | 使用者指定縮短的公開網址 |
| `tinyurl.com` | 縮網址（自動備援服務） | 僅在 `is.gd` 縮網址失敗時 | 同上（使用者指定縮短的公開網址） |
| `mp-edge.chiehmin18.workers.dev` | 匿名統計備援代理 | 未關閉匿名統計，且 `gateway.umami.is` 無法連線／逾時／回傳 403、451、5xx 時 | 與主端點相同的無 Cookie 匿名統計 payload（含隨機 `installId`，零 PII） |
