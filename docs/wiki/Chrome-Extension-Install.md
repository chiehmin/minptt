# Chrome 擴充功能安裝指南

MinPtt Chrome 擴充功能（Manifest V3）目前正在 **Chrome Web Store 審核中**，通過後即可直接於商店安裝並自動更新。  
審核通過前，你可以直接下載打包好的 `.zip` 手動載入（sideload），適用於 **Google Chrome**、**Microsoft Edge**、**Brave**、**Vivaldi**、**Arc** 等支援 Manifest V3 的桌面 Chromium 瀏覽器。

> **不存明文密碼**：擴充功能直接從你的瀏覽器連線 `www.ptt.cc` 與 `wss://ws.ptt.cc/bbs`，不經由開發者中繼伺服器；為避免在瀏覽器明文保存密碼，帳號僅於本次工作階段暫存於記憶體（關閉視窗或分頁即清除），且完全停用廣告與匿名使用統計。

---

## 方法一：下載現成 ZIP 手動載入（推薦）

1. **下載擴充功能壓縮檔**：  
   前往下載 **[minptt-nightly-chrome-extension.zip](https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-chrome-extension.zip)**（來自 [GitHub Nightly Release](https://github.com/chiehmin/minptt/releases/tag/nightly)）。
2. **解壓縮至固定資料夾**：  
   將 `.zip` 解壓縮到一個**平常不會誤刪的資料夾**（例如 `~/Applications/minptt-extension` 或 `C:\minptt-extension`），確認資料夾內直接包含 `manifest.json` 與 `index.html`。
   > **注意**：以未封裝模式載入後，瀏覽器會持續讀取這個資料夾；若把資料夾刪掉或移動，擴充功能會失效。
3. **開啟擴充功能管理頁面**：  
   - Chrome：在網址列輸入 `chrome://extensions`
   - Edge：在網址列輸入 `edge://extensions`
   - Brave：在網址列輸入 `brave://extensions`
4. **開啟「開發人員模式（Developer mode）」**：  
   切換管理頁面右上角（Edge 為左側）的「開發人員模式」開關。
5. **載入未封裝項目（Load unpacked）**：  
   點擊左上角「**載入未封裝項目**」，選擇步驟 2 解壓縮出來的資料夾（含 `manifest.json` 的那一層）。
6. **開始使用**：  
   建議點瀏覽器工具列右上角的拼圖圖示，將 **MinPtt** 釘選到工具列；之後點擊圖示即可於獨立視窗開啟 MinPtt（若環境不支援則退回一般分頁；再次點擊會自動聚焦並還原既有視窗）。

---

## 如何更新（手動載入版）

1. 重新下載最新的 **[minptt-nightly-chrome-extension.zip](https://github.com/chiehmin/minptt/releases/download/nightly/minptt-nightly-chrome-extension.zip)**。
2. 將內容解壓縮並**覆蓋**原本的資料夾。
3. 回到 `chrome://extensions`，點 MinPtt 卡片右下角的 **重新整理（↻）** 圖示即可完成更新（閱讀偏好、書籤、紀錄與黑名單會保留）。

---

## 方法二：從原始碼自行建置

若希望自行檢查並從原始碼編譯（需 Node.js 22+）：

```bash
git clone https://github.com/chiehmin/minptt.git
cd minptt
npm ci
npm run build:extension
```

建置完成後，於 `chrome://extensions` 載入產出的 `dist-extension/` 資料夾即可（加上 `-- --zip` 可額外產出 `dist-extension.zip`）。

---

## 權限與隱私摘要

- **零追蹤、零統計、零遠端程式碼**：所有 JS/CSS 皆打包在本地套件內，並以嚴格 CSP（`script-src 'self'; object-src 'none'`）限制；統計與自我更新模組於編譯期完全移除。
- **不儲存明文密碼**：因擴充功能缺少作業系統硬體金鑰庫，登入憑證僅於記憶體中使用，關閉視窗或分頁即清除。
- **最小權限與分頁隔離**：
  - `declarativeNetRequestWithHostAccess`：所有規則皆透過 `initiatorDomains` 嚴格限定於 MinPtt 自身分頁，不會讀取或修改你在其他一般網頁分頁的流量（僅用於 `wss://ws.ptt.cc/bbs` 補上必要 `Origin` 標頭，以及 `www.ptt.cc` 預設去除 Cookie 並在你確認開啟 18+ 看板時於單一分頁、單一網址當次請求暫時附加 `over18=1`）。
  - 6 個固定網域：`www.ptt.cc`、`ws.ptt.cc`、`freeimage.host`、`catbox.moe`、`is.gd`、`tinyurl.com`（圖床與縮網址僅於編輯器主動點擊時使用）。
  - 選用權限 `https://*/*`：**預設未授權**，僅在你於「設定」主動開啟「顯示網址預覽卡片」時向瀏覽器請求，用於抓取公開 HTTPS 網頁標題與縮圖摘要（不含 Cookie、不送 Referer、不跟隨重導向）。
- 完整雙語政策請參閱 **[MinPtt 隱私權政策](https://cmwang.dev/minptt/privacy.html)**。

---

## 常見問題

- **為什麼開兩個 MinPtt 視窗／分頁時，第二個不能同時連線 BBS？**<br />
  為避免同時開啟多條 WebSocket 觸發 PTT 連線保護，擴充功能以跨分頁鎖（Web Locks）限制同一時間僅一個視窗／分頁持有 BBS 連線；純瀏覽文章不受影響，關閉第一個視窗／分頁或切回原本視窗即可繼續推文。
- **為什麼 Chrome 密碼管理員沒有跳出儲存密碼？**  
  Chrome 的內建密碼管理員與多數第三方密碼管理員擴充功能不會在 `chrome-extension://` 頁面自動填入，請手動輸入或從密碼管理員複製貼上。
- **想等商店自動更新？**  
  Chrome Web Store 審核通過後會自動上架，屆時安裝商店版本並移除手動載入版即可。

---

相關連結：[Android & iOS 安裝指南](Android-and-iOS-Install) · [系統架構與自架部署](Architecture-and-Self-Hosting) · [隱私與安全性](Privacy-and-Security) · [常見問題與疑難排解](Troubleshooting)
