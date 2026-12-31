/**
 * Initial curated category seeds for major high-traffic PTT boards (Option 3).
 *
 * IMPORTANT: These entries are used strictly as initial low-weight seeds when a board has no
 * persisted entry in `boardCategoryMemory.ts` yet. They are NOT hardcoded permanently — once a
 * user visits a board, real observed articles plus visit/time decay and stale-search eviction
 * take over so renamed or retired board categories fade out automatically without an app update.
 *
 * Boards whose `[category]` token encodes dynamic metadata (e.g. `HardwareSale`'s `[賣/台北/皆可]`)
 * are intentionally omitted so they rely on observed categories.
 *
 * Refreshed before releases via `npm run categories:sync` (stateless www.ptt.cc HTTPS, 0 BBS logins).
 */
export const BOARD_CATEGORY_SEEDS_UPDATED_AT = '2026-12-31';

const RAW_BOARD_CATEGORY_SEEDS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Gossiping', ['問卦', '新聞', '爆卦', '協尋']],
  ['C_Chat', ['閒聊', '討論', '情報', '心得', '新聞', '問題']],
  ['Stock', ['新聞', '標的', '請益', '心得', '情報', '閒聊']],
  ['NBA', ['情報', '花邊', '討論', '新聞', 'BOX', 'Live']],
  ['Baseball', ['新聞', '情報', '分享', '討論', '炸裂', 'Live']],
  ['Lifeismoney', ['情報', '省錢', '討論', '新聞', '心得']],
  ['HatePolitics', ['討論', '新聞', '黑特', '轉錄', 'Live']],
  ['Tech_Job', ['請益', '討論', '心得', '新聞', '面試', '徵才']],
  ['Soft_Job', ['請益', '討論', '心得', '徵才', '情報', '新聞']],
  ['iOS', ['討論', '問題', '情報', '心得', '新聞', '教學']],
  ['MobileComm', ['討論', '購機', '問題', '心得', '情報', '新聞']],
  ['PC_Shopping', ['情報', '請益', '菜單', '心得', '開箱', '閒聊']],
  ['MAC', ['討論', '求救', '情報', '心得', '採購', '教學']],
  ['nb-shopping', ['請益', '挑機', '情報', '開箱', '心得']],
  ['car', ['新聞', '問題', '討論', '心得', '分享', '菜單']],
  ['biker', ['問題', '選購', '心得', '討論', '情報', '新聞']],
  ['home-sale', ['新聞', '請益', '閒聊', '心得', '情報']],
  ['creditcard', ['情報', '心得', '問題', '討論', '新聞', '核卡']],
  ['Bank_Service', ['情報', '問題', '心得', '討論', '新聞']],
  ['Japan_Travel', ['遊記', '問題', '資訊', '食記', '心得', '討論']],
  ['Korea_Travel', ['遊記', '問題', '資訊', '食記', '心得', '討論']],
  ['Food', ['食記', '請益', '討論']],
  ['WomenTalk', ['閒聊', '討論', '問題', '心情', '難過', '灑花']],
  ['Boy-Girl', ['求助', '討論', '心情', '分享', '閒聊']],
  ['marriage', ['求助', '心情', '討論', '閒聊', '閃光']],
  ['BabyMother', ['寶寶', '心得', '懷孕', '好康', '問題', '分享']],
  ['Beauty', ['正妹', '帥哥', '神人', '挑戰']],
  ['movie', ['好雷', '負雷', '普雷', '情報', '新聞', '討論']],
  ['KoreaDrama', ['心得', '情報', 'LIVE', '新聞', '閒聊', '求薦']],
  ['Japandrama', ['心得', '情報', 'LIVE', '新聞', '閒聊', '地雷']],
  ['TaiwanDrama', ['心得', '情報', 'LIVE', '新聞', '閒聊']],
  ['EAseries', ['心得', '情報', '新聞', '討論', '閒聊', '請益']],
  ['LoL', ['閒聊', '情報', '電競', '問題', '心得', '外絮']],
  ['Steam', ['閒聊', '問題', '心得', '情報', '新聞', '特價']],
  ['PlayStation', ['情報', '心得', '問題', '閒聊', '新聞', '開箱']],
  ['NSwitch', ['情報', '問題', '心得', '閒聊', '新聞', '開箱']],
  ['Mobile-game', ['情報', '閒聊', '問題', '心得', '討論']],
  ['Military', ['新聞', '分享', '討論', '提問', '情報']],
  ['e-shopping', ['心得', '挑選', '問題', '情報', '閒聊']],
  ['BeautySalon', ['心得', '請益', '情報', '挑選', '閒聊']],
  ['MakeUp', ['心得', '問題', '情報', '挑選', '閒聊']],
  ['MuscleBeach', ['問題', '心得', '討論', '情報', '閒聊']],
  ['joke', ['趣事', '耍冷', '猜謎', '影音', '圖片']],
  ['Marvel', ['經驗', '創作', '翻譯', '問題', '找文', '閒聊']],
  ['StupidClown', ['無言', '大哭', '笨事', '眼殘', '健忘', '聽錯']],
  ['AllTogether', ['徵男', '徵女', '聯誼', '閒聊']],
  ['CVS', ['商品', '情報', '問題', '討論', '心得']],
  ['fastfood', ['情報', '心得', '問題', '討論', '新聞']],
  ['hypermall', ['情報', '心得', '問題', '討論', '新聞']],
  ['Coffee', ['器材', '心得', '請益', '情報', '閒聊']],
  ['Watch', ['心得', '問題', '情報', '討論', '買錶']],
  ['DSLR', ['問題', '作品', '心得', '情報', '閒聊']],
  ['Headphone', ['心得', '請益', '情報', '開箱', '閒聊']],
  ['Key_Mou_Pad', ['鍵盤', '滑鼠', '情報', '開箱', '選購', '心得']],
  ['Aviation', ['分享', '情報', '問題', '新聞', '討論']],
  ['Railway', ['新聞', '情報', '分享', '問題', '討論']],
  ['MRT', ['新聞', '情報', '問題', '討論', '分享']],
];

const SEED_MAP = new Map<string, readonly string[]>(
  RAW_BOARD_CATEGORY_SEEDS.map(([board, cats]) => [board.toLowerCase(), cats]),
);

export function getBoardCategorySeed(board: string): readonly string[] {
  const key = board.trim().toLowerCase();
  if (!key) return [];
  return SEED_MAP.get(key) ?? [];
}
