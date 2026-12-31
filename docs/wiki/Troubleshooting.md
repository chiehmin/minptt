# 常見問題與疑難排解

本頁整理 MinPtt 在 iOS 側載、Android 更新、PTT 帳號註冊與多帳號切換、Anti-DDoS 冷卻以及自架 Web PWA 過程中最常見的問題與解法。

---

## iOS / iPadOS 側載排錯（Sideloadly / AltStore / SideStore）

### 1. Windows 使用 Sideloadly 找不到 iPhone / iPad 或安裝失敗
- Windows 必須安裝**蘋果官網提供的非 Microsoft Store 版本**的 **iTunes** 與 **iCloud**（微軟商店版本缺少 Sideloadly 所需的系統服務）。
- 連接 USB 後請在 iPhone 上點選「信任這部電腦」，並暫時關閉可能攔截簽章流程的防毒即時防護。

### 2. 開啟 MinPtt 顯示「未受信任的企業級開發者」
- 首次以免費 Apple ID 側載安裝後，請至 iPhone / iPad：
  **設定 → 一般 → VPN 與裝置管理** → 點選你的 Apple ID 憑證 → 點按 **「信任」**。

### 3. iOS 16 以上提示「需要開發者模式」
- 請至 **設定 → 隱私權與安全性 → 開發者模式**，開啟開關並依指示重新啟動裝置即可。

### 4. 免費 Apple ID 的 7 天續簽與 3 個 App 數量限制
- **7 天自動續簽**：使用 Sideloadly 時可在安裝畫面啟用 Wi-Fi 自動續簽（電腦與手機在同一個區域網路時會自動續簽）；若使用 AltStore / SideStore 亦可透過 Wi-Fi 續簽。
- **3 個側載 App 上限**：免費 Apple ID 同時最多只能啟用 3 個側載 App；若已滿額，可搭配 **LiveContainer** 匯入 MinPtt `.ipa` 執行。

### 5. AltStore 安裝或續簽異常怎麼辦？
- 若近期遇到 AltStore 簽章失敗或無法連線 AltServer，建議改用 **[Sideloadly](https://sideloadly.io/)**（免架設 AltServer，支援 Windows / macOS）直接拖入最新 `minptt-*-ios-unsigned.ipa` 安裝。詳見 [Android & iOS 安裝指南](Android-and-iOS-Install)。

---

## Android 安裝與更新

### 1. 手動下載 APK 後無法安裝
- 請於 Android 系統提示中開啟該瀏覽器或檔案管理員的 **「允許安裝未知應用程式」** 權限。
- 更推薦使用 **Obtainium** 訂閱 `https://cmwang.dev/minptt/obtainium-stable.json` 自動追蹤更新。

### 2. 升級新版後，最愛看板、書籤、已存帳號與黑名單會不見嗎？
- **不會**。MinPtt 正式版與 Nightly APK 皆採用相同的固定正式簽章金鑰建置，升級時直接覆蓋安裝，所有本機資料與 Keystore 憑證都會完整保留。

---

## PTT 帳號註冊、多帳號切換與連線問題

### 1. 還沒有 PTT 帳號，該怎麼註冊？
PTT 新帳號必須透過批踢踢官方終端機流程註冊。MinPtt 登入視窗內建引導按鈕，或可直接依以下步驟操作：
1. 使用瀏覽器開啟 PTT 官方網頁終端機 **[https://term.ptt.cc/](https://term.ptt.cc/)**。
2. 在帳號輸入欄鍵入 **`new`** 並按 Enter，依畫面指示填寫帳號、密碼、基本資料並完成信箱／手機驗證。
3. 註冊完成後，回到 MinPtt 登入即可使用完整推文、發文、站內信與我的最愛同步功能。

### 2. 登出後為什麼已存帳號還在清單裡？怎麼更換密碼或移除帳號？
- MinPtt 支援 **v2 多帳號硬體加密儲存**，登出時預設僅中斷目前連線並保留系統 Keychain / AndroidKeyStore 中的已存帳號清單，方便你一鍵切換不同帳號。
- 若修改了 PTT 密碼，直接以該帳號輸入新密碼重新登入即可覆寫更新；若要徹底移除某組已存帳號，請在登入／帳號管理清單中點選移除該帳號即可從系統金鑰庫清除。

### 3. 出現 `[PTT DDoS/BOT 偵測系統]`、`暫停連線` 或 `登入太頻繁` 怎麼辦？
- 這是 PTT 官方防禦機制在短時間偵測到頻繁 BBS 連線時的暫時保護，通常持續 5 至 60 分鐘。
- MinPtt 會自動偵測並顯示剩餘冷卻時間，並以依帳號獨立的**防風暴冷卻保護**嚴格遵守站方冷卻期間（不重複敲打站台）；**請等待冷卻結束再重新登入，切勿反覆連按重試**（重複嘗試會延長站方冷卻時間）。
- **單帳號隔離**：冷卻與錯誤狀態皆依帳號獨立記錄，不會影響你繼續透過無狀態 HTTPS 閱讀文章，也不會波及切換至其他未受限帳號。

### 4. 進電梯、切換 Wi-Fi / 5G 或鎖屏回來會斷線嗎？會踢電腦版下線嗎？
- **閱讀不斷線**：滑看板、讀文章與即時推文皆走無狀態 HTTPS，切換網路完全無感且絕不彈出「已斷線」視窗。
- **不踢電腦版下線**：推文、發文、修文、刪文、站內信與最愛同步時才採**隨需連線（On-Demand）**啟用 `wss://ws.ptt.cc/bbs`（背景不維持無謂連線也不頻繁重連，切前景純閱讀僅對既有連線保活），搭配防風暴冷卻保護；隨需連線若遇 PTT「重複登入」提示，預設自動選擇**保留其他登入**，不會把電腦版踢下線。

### 5. 推文、發文、修改文章或刪文失敗的常見原因
- **看板權限不足 / 水桶中**：部分看板（如 `Gossiping`、`Stock`）對登入次數、退文數或水桶狀態有限制，MinPtt 會直接顯示 PTT 回傳的真實提示原因。
- **字數與冷卻限制**：
  - 傳統單行推文每段上限 **33 Big5 bytes**（最多 16 個全形中文字，MinPtt 會自動分段送出）；2026 新版多行留言支援每行 62 bytes、最多 15 行。
  - 發文與回文標題上限為 **44 Big5 bytes**；修改既有文章標題（`T`）上限為 **64 Big5 bytes**。
  - 編輯本人文章內文（`E`）採推文安全模式，僅更新正文區段並完整保留既有推文。
  - 連續推文過快可能觸發 PTT 站方冷卻間隔，稍候幾秒再送即可。
- **刪除文章**：僅能刪除本人發表且符合該看板規定的文章，部分看板不開放作者自行刪文。

### 6. 18 禁看板（如 `Gossiping`、`Sex`）無法直接看到文章
- 首次進入滿 18 歲分級看板時，點選確認已滿 18 歲後，App 即會自動記住設定並帶入 `over18=1`，之後不需重複確認。

---

## 自架 Web PWA 問題（Docker / Node.js）

### 1. 手機瀏覽器沒有「加入主畫面」獨立視窗模式
- 瀏覽器僅在 `localhost` 或 **HTTPS** 網域下啟用 Service Worker 與全螢幕 PWA。請在容器前方使用 Tailscale Serve、Cloudflare Tunnel、Caddy 或 Nginx 加上 HTTPS 憑證。

### 2. Web 版可以瀏覽文章，但無法登入、推文或收信
- 瀏覽文章走 `/api/*`（HTTP），而登入與互動走 `/api/ws/bbs`（WebSocket）。請確認你的反向代理已正確為 `/api/ws/bbs` 啟用 WebSocket Upgrade 標頭（`Upgrade: $http_upgrade` 與 `Connection: "upgrade"`）。

---

若遇到上述未涵蓋的問題，歡迎至 [GitHub Issues](https://github.com/chiehmin/minptt/issues) 回報並附上版本號與裝置平台（iOS / Android / Web）。
