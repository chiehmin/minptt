import type { BoardInfo } from '../../shared/types';

/**
 * Curated directory of popular & essential PTT boards across all categories so
 * full-site board search works instantaneously on-device (by English board name,
 * Chinese title, or category) even for boards outside the live Top 128 hotboards.
 *
 * Format: [BoardName, Category, Title]
 */
const RAW_PTT_BOARDS: ReadonlyArray<readonly [string, string, string]> = [
  // 綜合・時事・政治・站務
  ['Gossiping', '綜合', '八卦板'],
  ['HatePolitics', '政治', '政黑板'],
  ['Military', '軍武', '軍武板'],
  ['IA', '國際', '國際政治與國際關係'],
  ['PublicIssue', '公共', '公共議題'],
  ['WomenTalk', '女孩', '女孩板'],
  ['Boy-Girl', '男女', '男女板'],
  ['marriage', '婚姻', '婚姻板'],
  ['BabyMother', '媽寶', '媽寶板'],
  ['GetMarry', '結婚', '結婚板'],
  ['AllTogether', '聯誼', '歐兔聯誼板'],
  ['Wanted', '徵求', '汪踢徵求板'],
  ['joke', '娛樂', '就可笑話板'],
  ['StupidClown', '笨板', '笨板'],
  ['Marvel', '靈異', '飄板／靈異故事'],
  ['Beauty', '表特', '表特正妹帥哥板'],
  ['sex', '西斯', '西斯板 (18+)'],
  ['AC_In', '裡洽', 'AC_In (18+)'],
  ['Test', '測試', '測試專用看板'],
  ['SYSOP', '站務', '站長公告與站務'],
  ['PttNewhand', '新手', '批踢踢新手板'],
  ['PttBug', '站務', '批踢踢系統錯誤回報'],
  ['PttEarnMoney', '站務', '批幣活動與紅包板'],
  ['GossipPicket', '站務', '八卦檢舉板'],
  ['Ask', '問板', '問板'],
  ['ask-why', '知識', '十萬個為什麼'],
  ['PttLifeLaw', '法律', '生活法律板'],
  ['Law', '法律', '法律板'],
  ['consumer', '消費', '消費者保護與申訴'],
  ['Anti-ramp', '黑店', '黑心店家反推板'],

  // 財經・理財・房產・省錢
  ['Stock', '學術', '股票板'],
  ['Option', '期貨', '期貨選擇權'],
  ['Foreign_Inv', '投資', '海外投資／美股 ETF'],
  ['DigiCurrency', '幣圈', '數位貨幣／加密貨幣'],
  ['CFP', '理財', '理財規劃'],
  ['Fund', '基金', '基金板'],
  ['CreditCard', '卡片', '信用卡板'],
  ['MobilePay', '支付', '行動支付板'],
  ['Bank_Service', '銀行', '銀行服務板'],
  ['Insurance', '保險', '保險板'],
  ['Loan', '貸款', '貸款板'],
  ['home-sale', '房產', '房屋買賣板'],
  ['rent-exp', '租屋', '租屋經驗板'],
  ['Interior', '裝潢', '室內設計與裝潢'],
  ['Lifeismoney', '省錢', '省錢情報板'],
  ['e-coupon', '優惠', '電子折價券與優惠碼'],
  ['Actuary', '精算', '特賣會／折扣情報'],
  ['Tax', '稅務', '稅務板'],

  // 科技・蘋果・手機・電腦硬體・買賣
  ['MobileComm', '通訊', '手機通訊板'],
  ['iOS', '蘋果', 'iPhone / iPad / iOS'],
  ['MAC', '蘋果', 'Mac / macOS 討論板'],
  ['MacShop', '買賣', '蘋果產品二手買賣板'],
  ['mobilesales', '買賣', '手機二手買賣板'],
  ['Android', '系統', 'Android 手機與 App'],
  ['AndroidDev', '開發', 'Android 開發板'],
  ['PC_Shopping', '電蝦', '電腦組裝／電蝦板'],
  ['HardwareSale', '買賣', '電腦硬體二手買賣板'],
  ['nb-shopping', '筆電', '筆記型電腦選購板'],
  ['LCD', '螢幕', '液晶螢幕板'],
  ['Storage_Zone', '儲存', '硬碟／SSD／NAS 儲存板'],
  ['Key_Mou_Pad', '鍵鼠', '鍵盤／滑鼠／電競周邊'],
  ['Headphone', '耳機', '耳機板'],
  ['Audiophile', '音響', '發燒音響板'],
  ['DSLR', '攝影', '單眼／無反相機攝影板'],
  ['DC', '攝影', '數位相機討論板'],
  ['DC_SALE', '買賣', '相機二手買賣板'],
  ['Digitalhome', '家電', '數位家庭／電視音響'],
  ['OTT', '影音', '串流影音 Netflix / Disney+'],
  ['MOD', '影音', '中華電信 MOD 與第四台'],
  ['E-appliance', '家電', '家電選購板'],
  ['Broad_Band', '網路', '寬頻與路由器網路板'],
  ['Fix-Network', '網路', '網路疑難排解'],
  ['Windows', '系統', 'Windows 系統板'],
  ['Linux', '系統', 'Linux 與開源系統'],
  ['Soft_Job', '工作', '軟體工程師求職工作板'],
  ['Tech_Job', '工作', '科技業求職工作板'],
  ['Programming', '程式', '程式設計板'],
  ['C_and_CPP', '程式', 'C / C++ 程式語言'],
  ['Java', '程式', 'Java 程式語言'],
  ['Python', '程式', 'Python 語言板'],
  ['Web_Design', '網頁', '網頁設計與前端開發'],
  ['Database', '資料', '資料庫系統板'],
  ['NetSecurity', '資安', '資訊安全與網路防護'],
  ['DataScience', '資料', '資料科學與機器學習'],
  ['AI_Art', 'AI', 'AI 繪圖與生成式 AI'],
  ['SmartHome', '居家', '智慧家庭 IoT'],

  // 網購・交易・團購
  ['e-shopping', '網購', '網路購物板'],
  ['forsale', '買賣', '跳蚤市場買賣板'],
  ['Give', '贈送', '贈送板'],
  ['HelpBuy', '代買', '代買代購板'],
  ['BuyTogether', '合購', '合購團購板'],
  ['Taobao', '網購', '淘寶購物板'],
  ['e-seller', '拍賣', '網拍賣家板'],
  ['CVS', '超商', '便利商店新品優惠板'],
  ['hypermall', '量販', '好市多／大賣場情報'],
  ['fastfood', '速食', '速食店優惠新品板'],
  ['Drama-Ticket', '票券', '演唱會／戲劇讓票板'],

  // 職場・考試・留學・語言
  ['Salary', '職場', '職場薪資板'],
  ['job', '求職', '工作職缺與徵才板'],
  ['part-time', '打工', '兼職與打工板'],
  ['CareerPlan', '職涯', '職涯規劃板'],
  ['CareerLady', '職場', '職場女性板'],
  ['Finance', '金融', '金融業工作板'],
  ['Accounting', '會計', '會計板'],
  ['Civil', '工程', '土木工程板'],
  ['Mechanical', '工程', '機械工程板'],
  ['Bioindustry', '生技', '生技醫藥產業'],
  ['Oversea_Job', '海外', '海外工作板'],
  ['WorkanTravel', '海外', '打工度假板'],
  ['WorkinChina', '工作', '大陸工作板'],
  ['Militarylife', '軍旅', '軍旅生活板'],
  ['SMSlife', '服役', '替代役生活板'],
  ['RDSS', '服役', '研發替代役板'],
  ['Examination', '國考', '國家考試板'],
  ['PublicServan', '公職', '公務員板'],
  ['Gov_owned', '國營', '國營事業板'],
  ['Teacher', '教育', '教師板'],
  ['Nurse', '護理', '護理師板'],
  ['Medstudent', '醫學', '醫學生板'],
  ['Doctor-Info', '醫療', '看診與醫師資訊'],
  ['studyabroad', '留學', '留學申請板'],
  ['graduate', '研所', '研究所板'],
  ['Grad-ProbAsk', '研所', '研究所考試問題'],
  ['TOEIC', '英文', '多益英文考試'],
  ['IELTS', '英文', '雅思英文考試'],
  ['TOEFL_iBT', '英文', '托福英文考試'],
  ['Eng-Class', '英文', '英文學習板'],
  ['NIHONGO', '日文', '日文學習與 JLPT'],
  ['JLPT', '日文', '日本語能力試驗'],
  ['Korean', '韓文', '韓文學習板'],

  // 汽機車・交通・航空
  ['car', '汽車', '汽車討論板'],
  ['CarShop', '買賣', '二手汽車買賣板'],
  ['EuropeanCar', '汽車', '歐系車討論板'],
  ['biker', '機車', '機車討論板'],
  ['BikerShop', '買賣', '機車二手買賣板'],
  ['SuperBike', '重機', '大型重型機車板'],
  ['EV', '電動', '電動車／Tesla 討論板'],
  ['bicycle', '單車', '單車／公路車板'],
  ['Aviation', '航空', '航空與機票討論板'],
  ['points', '哩程', '航空哩程與飯店點數'],
  ['Railway', '鐵道', '鐵道／台鐵高鐵板'],
  ['MRT', '捷運', '捷運板'],
  ['Bus', '公車', '公車客運板'],

  // 旅遊・美食・生活嗜好
  ['Japan_Travel', '日旅', '日本旅遊板'],
  ['Korea_Travel', '韓旅', '韓國旅遊板'],
  ['EuropeTravel', '歐旅', '歐洲旅遊板'],
  ['Hong_Kong', '港旅', '香港澳門旅遊板'],
  ['Singapore', '星旅', '新加坡旅遊板'],
  ['Aussiekiwi', '紐澳', '澳洲與紐西蘭旅遊'],
  ['China_Travel', '旅陸', '大陸旅遊板'],
  ['Thailand', '泰旅', '泰國旅遊板'],
  ['Vietnam', '越旅', '越南旅遊板'],
  ['Ind-travel', '自助', '自助旅行板'],
  ['Tour-Agency', '旅遊', '旅行社與跟團'],
  ['Hotel', '住宿', '飯店與旅宿板'],
  ['Food', '美食', '美食食記板'],
  ['EatToDie', '吃到飽', '吃到飽餐廳板'],
  ['Drink', '飲料', '手搖飲料板'],
  ['Starbucks', '咖啡', '星巴克情報與討論'],
  ['Coffee', '咖啡', '咖啡板'],
  ['Wine', '品酒', '品酒／威士忌／清酒'],
  ['cookclub', '烹飪', '料理與烹飪板'],
  ['baking', '烘焙', '烘焙板'],
  ['camping', '露營', '露營板'],
  ['Hiking', '登山', '登山健行板'],
  ['DivingSport', '潛水', '潛水與自由潛水'],
  ['cat', '寵物', '貓板'],
  ['dog', '寵物', '狗板'],
  ['Aquarium', '水族', '水族板'],
  ['Plant', '園藝', '植物與多肉園藝'],
  ['Watch', '手錶', '手錶腕錶板'],
  ['Brand', '精品', '精品名牌板'],
  ['Shoes', '鞋板', '球鞋與鞋類討論'],
  ['Mix_Match', '穿搭', '穿搭板'],
  ['MakeUp', '美妝', '美妝彩妝板'],
  ['BeautySalon', '保養', '美保皮膚保養板'],
  ['hairdo', '美髮', '美髮造型板'],
  ['Perfume', '香水', '香水板'],
  ['facelift', '醫美', '醫美板'],
  ['teeth_salon', '牙齒', '牙齒矯正與保健'],
  ['Laser_eye', '眼科', '雷射近視手術板'],

  // ACG・電玩・桌遊
  ['C_Chat', '閒談', '希洽動漫遊戲綜合板'],
  ['Steam', '電玩', 'Steam PC 遊戲板'],
  ['NSwitch', '電玩', 'Nintendo Switch 任天堂'],
  ['PlayStation', '電玩', 'PlayStation PS5 主機板'],
  ['XBOX', '電玩', 'Xbox / Game Pass 板'],
  ['Gamesale', '買賣', '遊戲片與主機二手買賣'],
  ['LoL', '電競', '英雄聯盟 League of Legends'],
  ['Mobile-game', '手遊', '手機遊戲板'],
  ['PokemonGO', '手遊', 'Pokemon GO 寶可夢'],
  ['PokeMon', '電玩', '寶可夢本傳與卡牌'],
  ['miHoYo', '手遊', '米哈遊（原神／星鐵／絕區零）'],
  ['BlueArchive', '手遊', '蔚藍檔案 Blue Archive'],
  ['Arknights', '手遊', '明日方舟 Arknights'],
  ['ToS', '手遊', '神魔之塔 Tower of Saviors'],
  ['PuzzleDragon', '手遊', '龍族拼圖 Puzzle & Dragons'],
  ['FATE_GO', '手遊', 'Fate/Grand Order'],
  ['UmaMusume', '手遊', '賽馬娘'],
  ['Hearthstone', '卡牌', '爐石戰記'],
  ['MH', '電玩', '魔物獵人 Monster Hunter'],
  ['PathofExile', '電玩', '流亡黯道 PoE'],
  ['DIABLO', '電玩', '暗黑破壞神 Diablo'],
  ['ApexLegends', '射擊', 'Apex 英雄'],
  ['OverWatch', '射擊', '鬥陣特攻 Overwatch'],
  ['PUBG', '射擊', '絕地求生 PUBG'],
  ['StarCraft', '策略', '星海爭霸 StarCraft'],
  ['AgeOfEmpire', '策略', '世紀帝國 AoE'],
  ['Minecraft', '電玩', '當個創世神 Minecraft'],
  ['MapleStory', '網遊', '新楓之谷'],
  ['WOW', '網遊', '魔獸世界 World of Warcraft'],
  ['FFXIV', '網遊', 'Final Fantasy XIV'],
  ['Vtuber', '虛擬', 'VTuber 討論板'],
  ['Seiyuu', '聲優', '日本聲優板'],
  ['TypeMoon', '動漫', 'TYPE-MOON 作品板'],
  ['Touhou', '動漫', '東方 Project'],
  ['Palmar_Drama', '布袋戲', '布袋戲板'],
  ['BoardGame', '桌遊', '桌遊板'],
  ['LightNovel', '小說', '輕小說板'],
  ['CFantasy', '小說', '玄幻修仙網路小說'],
  ['YuanChuang', '小說', '原創言情小說'],
  ['Comic', '漫畫', '漫畫板'],
  ['Suckcomic', '吐槽', '漫吐板'],
  ['One_Piece', '漫畫', '航海王 One Piece'],
  ['HUNTER', '漫畫', '獵人 Hunter x Hunter'],
  ['ONE_PUNCH', '漫畫', '一拳超人'],
  ['Conan', '漫畫', '名偵探柯南'],
  ['Model', '模型', '鋼彈與塑膠模型'],
  ['Toy', '玩具', '玩具與公仔板'],

  // 運動・健身
  ['Baseball', '棒球', '棒球板'],
  ['BaseballXXXX', '棒球', '四叉棒球閒聊板'],
  ['MLB', '棒球', '美國職棒 MLB'],
  ['Elephants', '中職', '中信兄弟象'],
  ['Lions', '中職', '統一7-ELEVEn獅'],
  ['Monkeys', '中職', '樂天桃猿'],
  ['Guardians', '中職', '富邦悍將'],
  ['WCDragons', '中職', '味全龍'],
  ['TSG-Hawks', '中職', '台鋼雄鷹'],
  ['NBA', '籃球', 'NBA 美國職籃'],
  ['NBA_Film', '籃球', 'NBA 影片精華'],
  ['basketballTW', '籃球', '台灣籃球 PLG / TPBL'],
  ['Lakers', '籃球', '洛杉磯湖人'],
  ['Warriors', '籃球', '金州勇士'],
  ['Tennis', '網球', '網球板'],
  ['Badminton', '羽球', '羽球板'],
  ['TableTennis', '桌球', '桌球板'],
  ['Volleyball', '排球', '排球板'],
  ['WorldCup', '足球', '足球與世界盃'],
  ['FAPL', '足球', '英超足球'],
  ['FORMULA1', '賽車', 'F1 一級方程式賽車'],
  ['Moto_GP', '賽車', 'MotoGP 摩托車賽'],
  ['MuscleBeach', '健身', '健身重訓板'],
  ['FITNESS', '體適能', '減脂與有氧體適能'],
  ['Road_Running', '路跑', '路跑馬拉松板'],
  ['swim', '游泳', '游泳板'],
  ['SportLottery', '運彩', '運動彩券板'],

  // 影視・音樂・閱讀
  ['movie', '電影', '電影板'],
  ['Theater', '戲院', '電影院與購票資訊'],
  ['EAseries', '美劇', '歐美影集板'],
  ['KoreaDrama', '韓劇', '韓劇板'],
  ['Japandrama', '日劇', '日劇板'],
  ['TaiwanDrama', '台劇', '台劇板'],
  ['China-Drama', '陸劇', '陸劇板'],
  ['TW_Entertain', '台綜', '台灣綜藝節目'],
  ['KR_Entertain', '韓綜', '韓國綜藝節目'],
  ['JP_Entertain', '日綜', '日本綜藝節目'],
  ['KoreaStar', '韓星', '韓國明星 K-POP'],
  ['KoreanPop', '韓樂', '韓國流行音樂'],
  ['TWICE', '韓星', 'TWICE 專板'],
  ['BLACKPINK', '韓星', 'BLACKPINK 專板'],
  ['BTS', '韓星', '防彈少年團 BTS'],
  ['MayDay', '音樂', '五月天'],
  ['Jay', '音樂', '周杰倫'],
  ['WesternMusic', '音樂', '西洋音樂'],
  ['J-PopStation', '音樂', '日本流行音樂'],
  ['book', '閱讀', '閱讀與好書推薦'],
  ['History', '歷史', '歷史板'],
  ['TW-history', '歷史', '台灣歷史板'],

  // 台灣地方板・校園板
  ['Taipei', '台北', '台北地方板'],
  ['BigBanciao', '新北', '板橋地方板'],
  ['ShuangHe', '新北', '雙和（中和永和）'],
  ['HsinChuang', '新北', '新莊地方板'],
  ['BigSanchung', '新北', '三重蘆洲地方板'],
  ['LinKou', '新北', '林口地方板'],
  ['Taoyuan', '桃園', '桃園地方板'],
  ['ChungLi', '桃園', '中壢地方板'],
  ['Hsinchu', '新竹', '新竹地方板'],
  ['Miaoli', '苗栗', '苗栗地方板'],
  ['TaichungBun', '台中', '台中地方板'],
  ['ChangHua', '彰化', '彰化地方板'],
  ['Nantou', '南投', '南投地方板'],
  ['Yunlin', '雲林', '雲林地方板'],
  ['Chiayi', '嘉義', '嘉義地方板'],
  ['Tainan', '台南', '台南地方板'],
  ['Kaohsiung', '高雄', '高雄地方板'],
  ['PingTung', '屏東', '屏東地方板'],
  ['I-Lan', '宜蘭', '宜蘭地方板'],
  ['Hualien', '花蓮', '花蓮地方板'],
  ['Taitung', '台東', '台東地方板'],
  ['Keelung', '基隆', '基隆地方板'],
  ['Penghu', '離島', '澎湖地方板'],
  ['NTU', '校園', '台灣大學'],
  ['NTUcourse', '校園', '台大課程資訊板'],
  ['NTHU', '校園', '清華大學'],
  ['NCTU', '校園', '陽明交通大學'],
  ['NCKU', '校園', '成功大學'],
  ['NCCU', '校園', '政治大學'],
  ['NTUST', '校園', '台灣科技大學'],
  ['NTNU', '校園', '台灣師範大學'],
  ['NSYSU', '校園', '中山大學'],
  ['NCHU', '校園', '中興大學'],
  ['NCU', '校園', '中央大學'],
  ['FJU', '校園', '輔仁大學'],
  ['SCU', '校園', '東吳大學'],
  ['TKU', '校園', '淡江大學'],
  ['CYCU', '校園', '中原大學'],
  ['FCU', '校園', '逢甲大學'],
  ['THU', '校園', '東海大學'],
  ['YZU', '校園', '元智大學'],
  ['CGU', '校園', '長庚大學'],

  // 心理・占卜・多元
  ['Depression', '心理', '憂鬱與心情抒發'],
  ['prozac', '心理', '身心科與心理支持'],
  ['LGBT_Sex', '多元', '彩虹與多元性別'],
  ['gay', '甲板', '男同志板'],
  ['lesbian', '拉板', '女同志板'],
  ['Zastrology', '星座', '星座占星板'],
  ['Tarot', '占卜', '塔羅占卜'],
  ['Folklore', '民俗', '民俗信仰板'],
];

export const PTT_BOARD_DIRECTORY: BoardInfo[] = RAW_PTT_BOARDS.map(([name, className, title]) => ({
  name,
  nuser: 0,
  nuserRaw: '',
  className,
  title,
}));

const PTT_DIRECTORY_SEARCH_INDEX = PTT_BOARD_DIRECTORY.map((board) => ({
  key: board.name.toLowerCase(),
  titleL: board.title.toLowerCase(),
  clsL: board.className.toLowerCase(),
  board,
}));

const PTT_DIRECTORY_BY_LOWER = new Map<string, BoardInfo>(
  PTT_DIRECTORY_SEARCH_INDEX.map((entry) => [entry.key, entry.board]),
);

/**
 * Look up static directory metadata (canonical casing, category, Chinese title)
 * for any board name case-insensitively.
 */
export function getDirectoryBoard(name: string): BoardInfo | undefined {
  return PTT_DIRECTORY_BY_LOWER.get(name.trim().toLowerCase());
}

export interface BoardSearchResult {
  matchedFavorites: BoardInfo[];
  matchedSiteBoards: BoardInfo[];
  hasExactMatch: boolean;
}

function scoreBoardFields(nameL: string, titleL: string, clsL: string, query: string): number {
  if (nameL === query) return 400;
  if (nameL.startsWith(query)) return 300;
  if (nameL.includes(query)) return 200;
  if (titleL.includes(query) || clsL.includes(query)) return 100;
  return 0;
}

/**
 * Full-site board search merging favorites, live hotboards (top 128), and the curated
 * on-device PTT directory. Ranks exact -> prefix -> substring board-name matches ahead
 * of Chinese title/category matches, ordered by live popularity.
 */
export function searchAllBoards(
  rawQuery: string,
  hotBoards: BoardInfo[],
  favorites: string[],
): BoardSearchResult {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return { matchedFavorites: [], matchedSiteBoards: [], hasExactMatch: false };
  }

  const favSet = new Set<string>();
  for (let i = 0; i < favorites.length; i += 1) {
    favSet.add(favorites[i].toLowerCase());
  }

  const seenHot = new Set<string>();
  const matchedFavorites: Array<{ board: BoardInfo; score: number }> = [];
  const matchedSiteBoards: Array<{ board: BoardInfo; score: number }> = [];
  let hasExactMatch = false;

  const pushMatch = (key: string, board: BoardInfo, score: number) => {
    if (score === 0) return;
    if (key === query) hasExactMatch = true;
    if (favSet.has(key)) {
      matchedFavorites.push({ board, score });
    } else {
      matchedSiteBoards.push({ board, score });
    }
  };

  // 1. Live hotboards carry real-time popularity and up-to-date titles
  for (let i = 0; i < hotBoards.length; i += 1) {
    const b = hotBoards[i];
    const key = b.name.toLowerCase();
    if (seenHot.has(key)) continue;
    seenHot.add(key);
    pushMatch(key, b, scoreBoardFields(key, b.title.toLowerCase(), b.className.toLowerCase(), query));
  }
  // 2. Curated PTT directory fills out ~280+ non-hot essential boards (pre-lowercased once)
  for (let i = 0; i < PTT_DIRECTORY_SEARCH_INDEX.length; i += 1) {
    const entry = PTT_DIRECTORY_SEARCH_INDEX[i];
    if (seenHot.has(entry.key)) continue;
    pushMatch(entry.key, entry.board, scoreBoardFields(entry.key, entry.titleL, entry.clsL, query));
  }
  // 3. Any custom user favorites not in hotboards or directory
  const seenCustom = new Set<string>();
  for (let i = 0; i < favorites.length; i += 1) {
    const fav = favorites[i];
    const key = fav.toLowerCase();
    if (seenHot.has(key) || PTT_DIRECTORY_BY_LOWER.has(key) || seenCustom.has(key)) continue;
    seenCustom.add(key);
    const score = scoreBoardFields(key, '自訂最愛看板', '', query);
    if (score === 0) continue;
    if (key === query) hasExactMatch = true;
    matchedFavorites.push({
      board: {
        name: fav,
        nuser: 0,
        nuserRaw: '',
        className: '',
        title: '自訂最愛看板',
      },
      score,
    });
  }

  const cmp = (a: { board: BoardInfo; score: number }, b: { board: BoardInfo; score: number }) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.board.nuser !== a.board.nuser) return b.board.nuser - a.board.nuser;
    return a.board.name.localeCompare(b.board.name);
  };

  matchedFavorites.sort(cmp);
  matchedSiteBoards.sort(cmp);

  return {
    matchedFavorites: matchedFavorites.map((x) => x.board),
    matchedSiteBoards: matchedSiteBoards.slice(0, 60).map((x) => x.board),
    hasExactMatch,
  };
}
