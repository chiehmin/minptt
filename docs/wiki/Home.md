# MinPtt Wiki

歡迎來到 **MinPtt** 官方文件庫。MinPtt 是一款開源、無廣告的跨平台 PTT 客戶端，支援 **Android APK**、**iOS / iPadOS IPA** 與選配 **Web PWA**，專為純淨流暢的日常閱讀與不斷線體驗打造。最新版本請參閱 **[GitHub Releases](https://github.com/chiehmin/minptt/releases/latest)**。

## 文件導覽

| 主題 | 說明 | 連結 |
| --- | --- | --- |
| **Android & iOS 安裝與自動更新** | iOS Sideloadly（推薦）與 AltStore / SideStore 側載、Android Obtainium 自動更新、線上靜態 Demo 與可插拔更新通道 | **[Android & iOS Install](Android-and-iOS-Install)** |
| **系統架構與自架部署** | 無狀態 HTTPS＋隨需連線（On-Demand）BBS 不斷線架構、統一四分頁響應式介面、iOS 鍵盤視窗鎖定、原生橋接與 Docker / Node.js 選配自架 | **[Architecture & Self-Hosting](Architecture-and-Self-Hosting)** |
| **本機熱門文章排行演算法** | 零雲端、100% 裝置端計算全站與個人最愛熱門文章：選板策略、自適應推文門檻、時間衰減公式、多樣性降權與 48 KB 縮圖預載 | **[On-Device Hot Ranking](On-Device-Hot-Ranking)** |
| **PTT 協議與核心引擎** | 自動 80 欄 `2ch` SVG 看板模式、即時推文輪詢、文章編修（`T` / `E`）、最愛拖曳排序（`M`）與分隔線同步（`L`）、Anti-DDoS 防護與 `#AID` 演算法 | **[PTT Protocol & Engine](PTT-Protocol-and-Engine)** |
| **隱私與安全性** | v2 多帳號 Keychain / AndroidKeyStore 硬體加密儲存庫、網域白名單、零 XSS 結構化渲染與可關閉的無 Cookie 統計 | **[Privacy & Security](Privacy-and-Security)** |
| **常見問題與疑難排解** | Sideloadly / AltStore 側載排錯、`term.ptt.cc` 註冊新帳號、多帳號切換、Anti-DDoS 冷卻與 Web PWA 反向代理排解 | **[Troubleshooting](Troubleshooting)** |

## 核心設計重點

- **進電梯與切換 Wi-Fi / 5G 依然順暢不中斷：** 閱讀看板、看文章與即時追文採用無狀態 HTTPS，不綁定易斷的長連線；推文、發文、修文、刪文、站內信與我的最愛同步時才**隨需連線（On-Demand）** `wss://ws.ptt.cc/bbs`（背景不維持無謂連線也不頻繁重連，切前景純閱讀零額外登入），搭配防風暴冷卻保護且**自動保留其他登入不踢電腦版下線**。
- **v2 多帳號硬體加密與一鍵切換：** 支援多組 PTT 帳號加密儲存於裝置本機 **Apple Keychain / AndroidKeyStore**，登出預設保留已存帳號清單方便一鍵切換，且各帳號的 PTT 防護冷卻與錯誤狀態完全獨立隔離。
- **完整日常互動與雙向同步：** 支援單行／多行推文（含輸入框一鍵清除）、發文與回文、修改本人文章標題（`T`）與保留推文安全修內文（`E`）、本人刪文（`d`）、PTT 我的最愛多頁、自訂目錄資料夾（`MyFavFolder`）與分隔線（`L`）遞迴自動同步、拖曳排序雙向寫回（`M`），以及站內信收發管理與長按多選批次刪除。
- **本機運算全站與最愛熱門文章（非雲端）：** 無開發者爬蟲與雲端推薦伺服器，原生 App 直接於裝置端向 `www.ptt.cc` 抓取公開搜尋頁並以開源演算法計算時間衰減與看板多樣性降權（支援 `6h / 24h / 3天`、全站／最愛、混搭／分區零網路即時切換），詳見 **[本機熱門文章排行演算法](On-Device-Hot-Ranking)**。
- **統一四分頁響應式體驗與 80 欄 SVG 看板模式：** 一套四分頁導覽自然適配手機底部導覽列（單欄）與摺疊機（如 iPhone Duo 展開）／平板／桌面左側導覽列（統一雙欄，彈性主清單欄與水平安全區適配），並支援自訂啟動首頁、Android 首頁雙返回防誤退與原生 1:1 整頁互動式右滑返回；提供手機端推文全寬滿版、同作者連續推文合併（含換時微標頭與開關）、原 PO 作者補充獨立區塊、底部單手常用功能列（推文膠囊＋重整／智慧跳轉／更多，支援左右手位置切換）、長按保留上下文高亮同 ID 推文與跳轉、推文原色／現代配色、可選隱藏熱門縮圖、已讀標題色差區分（明顯／柔和）與 75%–150% 連續字體縮放；並自動偵測 NBA Boxscore、賽程表與 ANSI 繪圖，以 `2ch` 無縫 SVG 框線呈現 80 欄原色看板模式，零折行不走位。
- **免安裝每日線上試用與開源透明：** 提供每日更新真實 PTT 快照的 [線上試用 Demo](https://cmwang.dev/minptt/demo/)，完整原始碼 MIT 開源，零商業廣告追蹤。

---

## 相關連結

- 🌐 **專案官網**：https://cmwang.dev/minptt/
- 🖥️ **線上試用 Demo（每日靜態快照）**：https://cmwang.dev/minptt/demo/
- 📦 **GitHub Releases（最新 APK / IPA）**：https://github.com/chiehmin/minptt/releases/latest
- 📱 **iOS 側載指南（繁中 / EN）**：[docs/ios-sideload.md](https://github.com/chiehmin/minptt/blob/main/docs/ios-sideload.md)
- 🍎 **AltStore 正式版軟體源**：`https://cmwang.dev/minptt/altstore-source.json`
- 🤖 **Obtainium 正式版 JSON**：`https://cmwang.dev/minptt/obtainium-stable.json`
