# PTT 協議與核心引擎技術參考

本頁說明 MinPtt 在解析 `www.ptt.cc`、即時推文輪詢、自動 80 欄 `2ch` SVG 看板模式、Anti-DDoS 防護以及驅動原生 `wss://ws.ptt.cc/bbs` 無頭終端機時的技術設計，核心邏輯皆受離線 Vitest 單元／契約測試保護。最新版本發佈紀錄請見 **[GitHub Releases](https://github.com/chiehmin/minptt/releases/latest)**。

---

## 1. 網頁閱讀解析、80 欄 SVG 看板模式與即時推文

實作檔案：`src/lib/pttHtmlParser.ts`（App 端內使用原生 `DOMParser`）、`server/pttParser.ts`（Node.js 選配中繼使用 `cheerio`）、`src/components/Reader/boardModeCells.tsx`、`src/api/pttApi.ts`

### 1.1 新版 18 禁偵測與文章列表解析
- **雙重 18+ 偵測**：近年 `www.ptt.cc` 對 `Gossiping`、`C_Chat`、`Sex` 等看板除了傳統 `over18-notice` 頁面，也會在 `<head>` 注入前端 `<script>` 檢查 `over18=1` Cookie 並導向 `/ask/over18`。解析器同時偵測兩種模式，確認後帶入 `Cookie: over18=1`。
- **置底公告分離**：走訪 `.r-list-container` 子節點並以 `.r-list-sep` 切分一般文章與置底公告，一般文章倒序排列使最新文置頂，置底公告預設折疊。
- **結構化媒體萃取與圖床相容強化**：先掃描正文再掃描推文，確保相冊燈箱呈現「正文圖片 → 推文圖片」順序；自動將明文 `http://` 圖片升級為 `https://`，並支援 `imgur.com`（單圖轉換與 `.gifv` 等延伸格式）、`meee.com.tw`、`duk.tw`、轉址圖片預覽與 YouTube 辨識，圖片渲染一律加上 `referrerPolicy="no-referrer"` 避免破圖。

### 1.2 自動偵測 80 欄原色 ANSI 看板模式與 `2ch` SVG 製表框線
- 解析器完整保留 PTT HTML 中的 ANSI 色彩類別（前景色 `f0..f7`、背景色 `b0..b7` 與高亮 `hl`）及巢狀繼承合併，並具備 `metaline` 遭去除時的 fallback 標題與時間復原機制。
- 透過 `hasAnsiArt` 自動偵測包含框線字元、方塊繪圖、彩色背景區塊或寬版多欄數據表的文章（同時避開簽名檔誤判），點開 NBA Boxscore 計分板、賽程表或 ANSI 畫時自動切換至 **80 欄原色看板模式**，並可隨時一鍵切回純淨閱讀。
- **`2ch` 無縫 SVG 框線繪製（`boardModeCells.tsx`）**：為了克服各作業系統字體對 Unicode 製表符與方塊字元寬度不一致造成的斷線錯位，MinPtt 將框線與方塊繪圖字元轉為標準化 `0..20 × 0..20` SVG 儲存格（`width: 2ch; height: 1.25em; preserveAspectRatio="none"`），使相鄰欄位與上下列邊線精準銜接、在手機上零折行且無縫對齊。

### 1.3 即時推文長輪詢、開文補齊與樂觀顯示
- **開文即時補齊與 `cacheKey` 飄移恢復（`shared/polling.ts`）**：`www.ptt.cc` 靜態文章 HTML 快取最長達 900 秒。開啟文章時若看板列表推文數高於靜態 HTML，會直接透過 `#article-polling` 的 `/v1/longpoll` 與 `/poll` 增量端點即時補齊最新推文（一般文章亦會於背景非阻塞補齊，且避免 nchan 緩衝過期後回退推文數）；當鄰近文章刪除導致 `cacheKey` 偏移而 `/poll` 回傳 404 時，會自動改用 `/v1/longpoll` 回傳的最新 `cacheKey` 復原。
- **即時 `bbs.js` 長輪詢 Live 追文**：閱讀器底部整合單一即時狀態卡，支援**底部上拉即時更新推文**與真正的 **Live 即時推播追文**模式——沿用 `www.ptt.cc` 官方 `bbs.js` 長輪詢協議，以 `If-Modified-Since` 搭配 `If-None-Match`（Cloudflare 剝除 `ETag` 時自動補 `'0'`）維持 `/v1/longpoll` 連線，新推文抵達後立即增量解析並銜接下一組 `pollUrl`（背景化或切出閱讀器時自動暫停與釋放）；使用者送出推文後，UI 亦立即樂觀顯示並於實推抵達後自動去重合併。

### 1.4 熱門文章聚合與全站看板搜尋
- **熱門文章聚合（`shared/hotRank.ts`）**：支援全站熱門與最愛熱門（自動涵蓋我的最愛目錄內看板），提供混搭與依看板分區檢視（分區預設依文章熱度排序，並可於「設定 → 閱讀與流量偏好」切換為最愛順序或看板人氣）；以時間衰減搭配跨板多樣性演算法排序，並提供 `6h / 24h / 3天` 零延遲篩選、SWR 冷啟動秒開快取與 `48 KB` `maxBytes` 省流量縮圖預載（`src/lib/hotThumbnailHydrator.ts`）。
- **全站看板搜尋（`src/data/pttBoardDirectory.ts`）**：內建 280+ 精選全站看板索引，結合最愛、即時熱門與 `www.ptt.cc` 即時存在性驗證，於任何看板分頁皆可直接搜尋並一鍵加入最愛。

---

## 2. BBS WebSocket 協議與 Big5 → UTF-8 自動切換

實作檔案：`src/bbs/protocol.ts`（`PttStreamDecoder`）

1. **握手標頭**：連線 `wss://ws.ptt.cc/bbs` 必須夾帶 `Origin: https://term.ptt.cc`，否則伺服器會拒絕握手（`1002` / `403`）。
2. **HTTP 前導碼剝離**：第一個 WebSocket binary frame 前緣會夾帶 `HTTP/1.1 200 OK\r\n\r\n` 文字前導，解碼器以逐位元組前綴比對濾除。
3. **Telnet IAC 與 NAWS 協商**：濾除所有 `0xFF` 開頭的 Telnet 控制序列與 `SB...SE` 子協商；收到 `IAC DO NAWS (0xFF 0xFD 0x1F)` 時自動回覆 `WILL NAWS` 並宣告 `80×24` 視窗尺寸。
4. **無縫 Big5 → UTF-8 切換**：
   - 進站歡迎畫面與帳號提示為 Big5 編碼。
   - 登入時於帳號尾端自動附加逗號（`<username>,\r`）請求 PTT 切換 UTF-8 輸出。
   - 送出帳號後進入自動偵測模式：收到含高位元組（`>= 0x80`）的區塊且通過嚴格 `TextDecoder('utf-8', { fatal: true })` 驗證即鎖定 UTF-8 解碼。

---

## 3. 無頭 24×80 ANSI 畫面引擎、操作佇列與 Anti-DDoS 防護

實作檔案：`src/bbs/screen.ts`（`AnsiScreen`）、`src/bbs/prompts.ts`、`src/bbs/session.ts`（`PttBbsSession`）

- **24×80 雙寬字元模擬**：維護 24 行 × 80 欄字元格陣列（含前景色、背景色、亮色、反白與字元寬度 `0 | 1 | 2`），將 CJK 漢字、全形符號與框線字元準確對齊為 2 欄寬。
- **底部提示列嚴格隔離（`prompts.ts`）**：看板文章列表（第 4–22 列）常包含「水桶」「確定」「分類」「禁止推薦」等標題文字；所有權限錯誤與確認提示皆嚴格比對底部第 23–24 列提示行（或官方非看板全畫面標記），杜絕誤判。
- **序列化 FIFO 佇列與去重**：所有互動操作（最愛同步與排序、推文、發文、回文、修改文章、刪文、站內信讀寫刪）皆經由 `runQueuedOp` 依序排隊執行而非直接報忙碌錯誤，並對並發的信箱與最愛讀取自動去重（`inFlightMailList`、`inFlightFavorites`）。
- **隨需連線（On-Demand）與前景僅保活**：透過統一的 `accountState`（`connected | reconnecting | offline_ready | logged_out`）在冷啟動時僅從系統 Keychain / Keystore 還原已存帳號狀態並保持平靜待機（`待命中 · 操作時自動連線`），不主動開啟 BBS WebSocket、也不執行背景重連迴圈；切回前景（`handleAppResume`）僅在既有連線仍存活時送出 `TELNET_NOP`（`0xFF 0xF1`）保活，連線於背景結束後平靜維持待機（含停留於信箱分頁且已有快取／已載入信件時亦不觸發背景重連，反覆切換 App 純閱讀產生 0 次 BBS 登入）。僅在使用者實際執行推文、發文、修刪文、讀取／寄送／重新整理站內信或最愛同步／編修時才隨需建立連線，並於連線期間維持 120 秒 `TELNET_NOP` 心跳與保留電腦版登入不踢下線。
- **PTT Anti-DDoS 與多層防風暴冷卻保護**：
  - `detectPttLoginBlock` 於進站初始畫面、輸入帳號後與登入後即時偵測 `[PTT DDoS/BOT 偵測系統]`、`暫停連線`、`PTT 防護系統` 與 `登入太頻繁`，剖析 PTT 回傳的恢復時間（區間 5–60 分鐘，預設 15 分鐘）並立即釋放連線。
  - 冷卻期間以 `minptt_bbs_login_cooldown_v2` 依帳號獨立持久化於本機，跨 App 重啟仍有效，所有隨需連線操作皆嚴格遵守，且**不影響切換至其他未受限帳號**。
  - 自動登入保護以 `minptt_bbs_autologin_guard_v1` 依帳號獨立持久化三層防風暴機制：**3 分鐘最小自動登入間隔（`AUTO_LOGIN_MIN_INTERVAL_MS`）**、**15 分鐘滑動視窗最多 3 次上限（`AUTO_LOGIN_WINDOW_MS` / `AUTO_LOGIN_MAX_PER_WINDOW`）**，以及連續失敗 **30 秒 → 2 分鐘 → 5 分鐘 → 15 分鐘指數退避（`AUTO_LOGIN_FAILURE_BACKOFF_MS`）**（登入成功即重置），超限時平靜維持待機，杜絕網路抖動或高頻切前景引發登入風暴。

---

## 4. 48-bit `#AID` 演算法與完整互動狀態機

實作檔案：`shared/aid.ts`、`src/bbs/session.ts`、`src/bbs/mailParser.ts`

### 4.1 48-bit `#AID` 雙向換算
PTT 文章檔名（如 `M.1419434423.A.DF0`）與站內文章代碼 `#AID`（`#1Kcjcttm`）遵循 `pttbbs/mbbsd/aids.c` 的 48-bit 位元封裝：

```text
bits 47..44 (4 bits)  : 類型前綴（M. = 0, G. = 1）
bits 43..12 (32 bits) : Unix Timestamp
bits 11..0  (12 bits) : 16 進位亂數後綴 (0x000..0xFFF)
```

以 64 進位碼表 `0-9A-Za-z-_` 每 6 bits 映射一字元，即可確定性雙向換算，並透過 `parseArticleJumpTarget` 支援貼上 `#1xxxxx (看板)`、板內 `#AID` 或完整 `ptt.cc` 網址一鍵直達。

### 4.2 主要 BBS 操作規格與位元組限制
- **雙模式推文／新式留言（`X`，`shared/nestComments.ts`）**：以 `#<AID>\r` 精準跳至目標文章（不受新文章推移影響），動態偵測畫面狀態並無縫相容兩種模式：
  - **傳統 PTT1 推文模式**：依 `pttbbs` `bof_bbs_comment_width(author_shown, show_from) - 1` 動態計算單行寬度（初次推文超過 33 欄時透過看板 `i` 資訊畫面讀取 `BRD_COMMENT_SHOWIP` 與 `BRD_ALIGNEDCMT` 並快取於該次連線，最多 30 分鐘、64 板 LRU；對齊板不記 IP 為 **48 欄**、記 IP 為 **33 欄**，未對齊板依 ID 長度計算為 `60 - len(ID)` 或 `45 - len(ID)`；未知一律退回 **33 Big5 bytes** 安全下限，送出 `y` 前並比對確認列防止截斷）與 `推 / 噓 / →` 選項。
  - **新式留言模式（`pttbbs` `CONFIG_NEST`）**：依上游 `WrapComment` 規則（每列 **60 顯示欄**、最多 **15 列**、**1000 bytes** 安全上限）自動區分單行送出（`vta_line` → `y\r`）與多行模式（`Tab` 進入 `vtextarea` → 以 `\r` 分段 → `Ctrl-X` → `y`），亦相容舊版偏好 `UF_LEGACY_RECOMMEND`（`3.只留言`）；閱讀器雙引擎解析器同時支援 `>>N` 樓層引用跳轉、純文字 `\x1e`（RS）格式與前瞻 `.comment`／`[data-comment-floor]` HTML 結構。
- **獨立文章評分（`%`）與評分明細（`Q → V`）**：在啟用 `BRD_SCORE` 的看板支援獨立按讚／噓文／取消評分（`1` / `2` / `0`）與 `文章評分明細` 分頁讀取；未開放評分看板會立即以 `Ctrl-C` 乾淨退出不誤發留言，且針對 `UF_LEGACY_RECOMMEND` 偏好帳號自動改走 `Q → V → %` 路徑完成評分或取消評分。
- **發文 / 回文（`Ctrl-P` / `y`）**：標題嚴格限制 **44 Big5 bytes**（保留 `DISP_TTLEN=46` 安全餘量避免 `vkey_purge`），使用 one-shot 存檔提示旗標避免回顯誤觸，支援選配裝置型號簽名檔，發佈完成後自動擷取新文章 `{ aid, articleId }` 並即時樂觀呈現於文章列表。
- **修改文章標題（`T`）、保留推文安全修內文與管理本人留言（`E`）**：
  - `editArticleTitle`（`T`）：支援修改本人文章標題，上限 **64 Big5 bytes**（`MAX_EDIT_TITLE_BYTES`）。
  - `editArticleBody`（`E`）與整合流程 `editArticle`：採用**推文安全編輯策略**，完整保留文章檔頭、`※ 發信站:` 標記與其下所有推文（由 PTT 自動附加 `※ 編輯:` 紀錄），並在 `CONFIG_NEST` 原 PO 曾留言出現 `編輯: [1] 文章內文 [2] 我的留言` 分流提示時自動選擇 `[1]`；修改後即時同步更新閱讀器與列表顯示。
  - `listMyComments` / `editMyComment` / `deleteMyComment`（`E → [2] 我的留言`）：在 `CONFIG_NEST` 看板支援於閱讀器內直接編輯或刪除本人留言。
- **刪除本人文章（`d`）**：於列表長按選單或閱讀器內提供二段確認刪除，並檢查 PTT 退回提示（非本人文章、權限限制等）。
- **我的最愛多頁同步、自訂目錄資料夾與拖曳排序（`M`）**：完整翻頁讀取多頁 PTT 我的最愛，並遞迴解析與同步自訂目錄資料夾（`MyFavFolder`／`目錄`）為可折疊樹狀列表（目錄內看板一併納入「熱門文章 → 我的最愛」）；支援雙向星號新增／移除看板（`addFavoriteBoard` / `removeFavoriteBoard`），並可透過拖曳重新排列最愛順序後由 `moveFavoriteBoard`（BBS `M` 指令）雙向寫回 PTT。
- **站內信箱（`mailParser.ts`）**：支援信箱列表快取、分頁載入舊信、信件內文多頁合併解析、回信、撰寫新信與刪信。
