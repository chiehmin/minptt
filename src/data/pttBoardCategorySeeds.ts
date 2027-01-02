/**
 * Curated static category filter lists for major high-traffic PTT boards (4–6 high-signal tags).
 *
 * Used directly by `ArticleList` (inside the mobile bottom search sheet and the desktop top strip)
 * without runtime `localStorage` collection or decay. Unlisted boards and boards whose `[category]`
 * token encodes dynamic metadata (e.g. `HardwareSale`'s `[賣/台北/皆可]`) are intentionally omitted
 * and hide the category filter section.
 *
 * Refreshed before releases via `npm run categories:sync` (stateless www.ptt.cc HTTPS, 0 BBS logins).
 */
export const BOARD_CATEGORY_SEEDS_UPDATED_AT = '2027-01-02';

const RAW_BOARD_CATEGORY_SEEDS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Gossiping', ['問卦', '新聞', '爆卦']],
  ['C_Chat', ['閒聊', 'Vtub', '蔚藍', '白銀', '情報']],
  ['NBA', ['花邊', '情報', 'BOX', 'Live', '新聞']],
  ['Stock', ['新聞', '心得', '請益']],
  ['Baseball', ['新聞', '分享', '情報', '討論', '閒聊', 'LIVE']],
  ['HatePolitics', ['討論', '新聞', '黑特']],
  ['Lifeismoney', ['情報', '討論', '新聞']],
  ['Road_Running', ['新聞', '心得', '討論', '問題', '徵人', 'LIVE']],
  ['BaseballXXXX', ['閒聊', '分享', '脆文']],
  ['LoL', ['閒聊', '外絮', '情報', '實況']],
  ['KoreaStar', ['新聞', '閒聊', '情報']],
  ['car', ['新聞', '閒聊', '情報', '心得', '問題', '分享']],
  ['movie', ['新聞', '討論', '情報', '好雷', '心得', '神雷']],
  ['Military', ['新聞', '情報', '提問', '分享', '討論']],
  ['PC_Shopping', ['情報', '菜單', '閒聊', '開箱', '心得']],
  ['creditcard', ['情報', '閒聊', '心得', '問題']],
  ['SportLottery', ['推薦', 'LIVE', '官方', '發錢', '閒聊']],
  ['Japandrama', ['情報', '新聞', 'LIVE', '閒聊']],
  ['japanavgirls', ['閒聊', '神人', '情報', '問題', '心得']],
  ['Beauty', ['正妹', '神人']],
  ['MobileComm', ['討論', '問題', '新聞', '心得', '情報', '閒聊']],
  ['Steam', ['心得', '閒聊', '限免', '新聞', '問題', '抽獎']],
  ['home-sale', ['新聞', '閒聊', '請益', '情報']],
  ['Marginalman', ['姆咪', '閒聊', '取暖', '瓦特', 'POE']],
  ['Bank_Service', ['情報', '新聞', '閒聊', '問題', '心得']],
  ['sex', ['新聞', '心得', '討論', '閒聊', '認真']],
  ['basketballTW', ['新聞', '討論', '情報']],
  ['Japan_Travel', ['問題', '遊記', '資訊', '食記', '徵人', '讓售']],
  ['Tainan', ['交易', '新聞', '贈送', '問題', '徵求', '情報']],
  ['PlayStation', ['心得', '情報', '閒聊', '問題']],
  ['AC_In', ['請神', '洽特', '推薦']],
  ['KoreaDrama', ['LIVE', '新聞', '心得', '情報', '閒聊', '問題']],
  ['Tech_Job', ['請益', '討論', '新聞', '心得', '問卷']],
  ['iOS', ['iAPP', '問題', '討論', '情報']],
  ['AI', ['閒聊', '分享', '討論', '情報']],
  ['miHoYo', ['絕區', '原神', '內鬼', '崩壞']],
  ['Elephants', ['新聞', '分享', '情報', '閒聊']],
  ['CFantasy', ['討論', '閒聊', '推薦', '求書', '實況', '原創']],
  ['NSwitch', ['情報', '閒聊', '心得', '問題', '法米通']],
  ['Palmar_Drama', ['金光', '霹靂', '情報', '新聞']],
  ['Aviation', ['新聞', '分享', '情報', '問題', '閒聊']],
  ['PuzzleDragon', ['情報', '閒聊', '統計', '板友']],
  ['China-Drama', ['LIVE', '心得', '閒聊', '問題']],
  ['TypeMoon', ['日GO', '閒聊', '問題', '情報', '翻譯', 'FGO']],
  ['biker', ['問題', '閒聊', '選購', '心得', '情報']],
  ['Kaohsiung', ['交換', '贈送', '新聞']],
  ['SakaTalk', ['乃木', '坂道', '活動', 'Live', '日向']],
  ['H-GAME', ['心得', '哈拉', '快報', '請神']],
  ['Lakers', ['外電', 'BOX', 'LIVE', '閒聊']],
  ['PathofExile', ['閒聊', '問題', '心得', '情報']],
  ['Hsinchu', ['贈送', '問題', '閒聊', '徵求', '新聞', '食記']],
  ['EAseries', ['新聞', '情報', '心得', '閒聊']],
  ['watch', ['賣錶', '買錶', '已售出', '心得', '討論']],
  ['PublicServan', ['新聞', '請益', '討論', '閒談', '心得']],
  ['TaichungBun', ['交易', '贈送', '徵求', '閒聊', '商業', '揪團']],
  ['DIABLO', ['互動', '交易', '心得']],
  ['DMM_GAMES', ['情報', '閒聊', '心得']],
  ['AllTogether', ['徵女', '徵男']],
  ['BabyMother', ['寶寶', '心得', '群組']],
  ['BeautySalon', ['請益', '心得', '閒聊']],
  ['Boy-Girl', ['閒聊', '討論', '求助', '心情', '分享']],
  ['CVS', ['商品', '新聞', '問題', '討論', '情報']],
  ['e-shopping', ['問題', '閒聊', '心得', '協尋', '抱怨']],
  ['fastfood', ['情報', '討論', '商品', '食記', '新聞', '問題']],
  ['Food', ['食記', '廣宣', '請益', '轉讓']],
  ['hypermall', ['問題', '閒聊', '新聞', '情報', '心得']],
  ['joke', ['耍冷', '猜謎', '趣事', 'ＸＤ', '地獄', '趣圖']],
  ['Korea_Travel', ['徵求', '出售', '問題', '交通', '資訊', '遊記']],
  ['MAC', ['軟體', '硬體', '求救', '麥書', '周邊']],
  ['MakeUp', ['心得', '閒聊', '問題', '選擇', '情報', '妝容']],
  ['marriage', ['求助', '閒聊', '心情', '閃光']],
  ['Marvel', ['創作', '經驗', '新聞', '翻譯']],
  ['Mobile-game', ['工商', '分享', '心得', '問題', '攻略', '閒聊']],
  ['MuscleBeach', ['問題', '討論', '閒聊', '徵求', '情報', '心得']],
  ['Soft_Job', ['討論', '心得', '請益', '新聞']],
  ['StupidClown', ['無言', '眼殘', '聽錯', '童年', '健忘', '大哭']],
  ['TaiwanDrama', ['LIVE', '心得', '情報', '討論', '新聞']],
  ['WomenTalk', ['閒聊', '討論', '心情', '問題']],
];

const SEED_MAP = new Map<string, readonly string[]>(
  RAW_BOARD_CATEGORY_SEEDS.map(([board, cats]) => [board.toLowerCase(), cats]),
);

export function getBoardCategorySeed(board: string): readonly string[] {
  const key = board.trim().toLowerCase();
  if (!key) return [];
  return SEED_MAP.get(key) ?? [];
}
