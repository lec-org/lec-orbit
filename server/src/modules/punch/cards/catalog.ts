import type { CardDefinition } from './types.js';
import { NON_COPYABLE_CARDS } from './constants.js';

export function isCardCopyable(internalCardId: string): boolean {
  return !NON_COPYABLE_CARDS.has(internalCardId);
}

export const CARD_CATALOG: CardDefinition[] = [
  { id: 'n-acceleration', name: '加速', rarity: 'N', type: '个人增益', stat: '+15%', summary: '让下一次认真，跑得更快一点。', effect: '下次有效签退获得该次有效时长 15% 的娱乐加成，最多 30 分钟。', detail: '作废打卡不触发、不消耗加速。' },
  { id: 'n-reduce', name: '减时长', rarity: 'N', type: '随机扣时', stat: '−30 MIN', summary: '偷偷拨动指针，时间就溜走了。', effect: '随机选择一名同年级其他玩家，扣除 30 分钟娱乐时长。', detail: '不改变真实考勤记录。' },
  { id: 'n-gamble', name: '我赌你的枪里没有子弹', rarity: 'R', type: '自身判定', stat: '30% · ±1H', summary: '这次，运气站在哪一边？', effect: '30% 概率自己获得 1 小时加成；70% 概率扣除 1 小时（每日净增上限 2 小时，满额后必扣）。', detail: '先判定再处理防御；当日净增满 2 小时后 100% 触发扣时。' },
  { id: 'n-shield', name: '仁王盾', rarity: 'N', type: '被动防御', stat: 'BLOCK · N', summary: '小小盾牌，也要认真守护。', effect: '自动抵挡一次 N 级卡牌造成的扣时或不利判定结果。', detail: '触发后消耗。' },
  { id: 'r-add', name: '加时卡', rarity: 'R', type: '指定增益', stat: '+30M / +2 CAP', summary: '把多一点时间，送给你。', effect: '给自己或指定一名同年级玩家增加 30 分钟娱乐时长；若目标本周真实打卡已达目标，改为增加目标 2 次本周抽卡上限。', detail: '可对自己或他人使用；抽卡上限加成仅当周有效。' },
  { id: 'r-steal', name: '顺手牵羊', rarity: 'R', type: '指定偷取', stat: 'STEAL 30', summary: '这三十分钟，我就收下啦。', effect: '指定一名同年级其他玩家娱乐时长 −30 分钟，自己 +30 分钟。', detail: '同步影响双方综合时长。' },
  { id: 'r-mystery', name: '?', rarity: 'R', type: '随机换卡', stat: 'MYSTERY', summary: '下一张，会是什么呢？', effect: '按基础概率获得另一张卡，不能获得 ? 自身。', detail: '不消耗普通抽卡机会。' },
  { id: 'r-blade', name: '名刀司命', rarity: 'R', type: '被动防御', stat: 'BLOCK · N–R', summary: '在坏运气落下前，轻轻截住。', effect: '自动抵挡一次 N～R 级对自己不利的卡牌效果。', detail: '触发后消耗。' },
  { id: 'r-charity', name: '慈善家', rarity: 'R', type: '应考成员赠送', stat: 'SHARE 10%', summary: '把拥有的一点光，分给大家。', effect: '将自己正综合时长的 10% 平均转移给当前应考名单中的其他启用成员。', detail: '无正综合时长不能使用。' },
  { id: 'r-skip', name: '乐不思蜀', rarity: 'N', type: '限时禁用', stat: 'PAUSE 30M', summary: '先坐下来，喝一杯再说。', effect: '指定一名成员 30 分钟不能主动使用卡牌。', detail: '不影响打卡与抽卡。' },
  { id: 'r-thief', name: '神偷奶爸', rarity: 'R', type: '转移赠送', stat: 'GIFT 30', summary: '拿来的时间，是给你的礼物。', effect: '从随机其他成员处转移 30 分钟送给指定成员。', detail: '供给方与接收方不能相同。' },
  { id: 'sr-angel', name: '天使卡', rarity: 'SR', type: '同年级增益', stat: 'ALL +30', summary: '今天的好运，每个人都有份。', effect: '同年级正式玩家各获得 30 分钟娱乐加成。', detail: '含使用者自身。' },
  { id: 'sr-chain', name: '铁索连环', rarity: 'SR', type: '关联状态', stat: 'LINK ×2', summary: '这一刻，你与我的时间相连。', effect: '绑定两名不同的同年级玩家，下一次娱乐时长变化同步。', detail: '同步后解除。' },
  { id: 'sr-lightning', name: '雷电', rarity: 'SR', type: '顺序判定', stat: '50% · −60', summary: '沿着名单，等待第一道闪电。', effect: '随机打乱同年级其他玩家顺序后依次 50% 判定，首个命中者扣 60 分钟。', detail: '首个命中即结束。' },
  { id: 'sr-reflect', name: '反弹', rarity: 'SR', type: '被动反击', stat: 'RETURN ×1', summary: '这份坏心思，原路奉还。', effect: '将一次针对个人的负面效果反弹给原使用者。', detail: '触发后消耗。' },
  { id: 'sr-famine', name: '兵粮寸断', rarity: 'SR', type: '获取限制', stat: 'LOCK 3H', summary: '补给暂停，先用好手里的牌。', effect: '指定一名成员 3 小时不能获得新卡。', detail: '不影响打卡与使用已有卡牌。' },
  { id: 'sr-invasion', name: '南蛮入侵', rarity: 'SR', type: '群体攻击', stat: 'N / −15', summary: '小小远征，带走一点好运。', effect: '同年级其他玩家各随机失去一张 N 卡，否则扣 15 分钟。', detail: '允许扣为负数。' },
  { id: 'sr-redking', name: '红桃 K', rarity: 'SR', type: '指定扣时', stat: '−30 MIN', summary: '锁定目标，亮出红桃王牌。', effect: '指定一名成员扣除 30 分钟娱乐时长。', detail: '可被反弹或无懈可击抵御。' },
  { id: 'ssr-harvest', name: '五谷丰登', rarity: 'SSR', type: '同年级赠卡', stat: 'ALL +2 DRAWS', summary: '丰收的喜悦，要一起分享。', effect: '同年级正式玩家各获得 2 次额外抽卡机会。', detail: '当周有效。' },
  { id: 'ssr-invincible', name: '无懈可击', rarity: 'SSR', type: '主动保护', stat: 'WARD 24H', summary: '此刻，光芒为你筑起结界。', effect: '保护自己 24 小时免疫负面卡牌效果。', detail: '跨周仍保留至到期。' },
  { id: 'ssr-arrows', name: '万箭穿心', rarity: 'SSR', type: '群体与指定攻击', stat: '10% + STRIKE', summary: '万千星芒，汇于决定的一击。', effect: '其他同年级玩家各扣 10%（上限 15 分钟），指定一人额外扣损失总额一半。', detail: '不修改真实考勤记录。' },
  { id: 'r-capsule', name: '时间胶囊', rarity: 'R', type: '跨周储蓄', stat: '−1H → +1.5H', summary: '把今天的一小时，封存成下周的惊喜。', effect: '本周扣除 1 小时娱乐时长封存至下周，下周自动返还 1.5 小时娱乐时长。', detail: '需本周当前综合时长 ≥ 1 小时；每人每周限存 1 次，跨周自动返还。' },
  { id: 'r-aura', name: '团队光环', rarity: 'R', type: '同年级协作', stat: '80% · ALL +30', summary: '一个人走得快，一群人走得远。', effect: '激活本年级团队光环：本周同年级纯真实打卡总时长达到目标的 80% 后，全年级每人 +30 分钟娱乐时长。', detail: '同年级每周限激活 1 次；达标时立即或随后续打卡自动全员发放。' },
  { id: 'sr-again', name: '再来亿次', rarity: 'SR', type: '幸运加抽', stat: '1~10 DRAWS', summary: '再来亿次，下一发一定出金！', effect: '消耗本卡随机获得本周额外抽卡机会：40% 得 1 抽、30% 得 2 抽、20% 得 3 抽、9% 得 5 抽、1% 得 10 抽。', detail: '计入当周赠礼抽卡额度；兵粮寸断期间不可使用。' },
  { id: 'sr-copy', name: '复制卡', rarity: 'SR', type: '效果复刻', stat: 'COPY ×50%', summary: '你刚才那一手，我也学会了。', effect: '复制本周任意一张已结算主动卡的效果，但效果减半（正向增益上限 +1 小时）。', detail: '仅可复制本周已发动的主动卡；不可复制被动防御卡、复制卡、?、时间胶囊、团队光环与铁索连环。' },
  { id: 'ssr-explode', name: '跟你爆了', rarity: 'SSR', type: '破防自爆', stat: '−3% / −10%', summary: '别跑了，今天一起爆了！', effect: '指定一名同年级其他同学：自己扣综合时长 3%（保底 30 分钟、上限 60 分钟），对方扣 10%（上限 90 分钟）。', detail: '需自身当前综合时长 ≥ 2 小时；无视仁王盾、名刀司命与反弹，仅可被「无懈可击」免疫。' },
  { id: 'ssr-snowcoal', name: '雪中送炭', rarity: 'SSR', type: '达标救急', stat: 'FILL → GOAL', summary: '差一点就达标了？这一把算我的。', effect: '指定一名同年级其他同学（当前综合时长距周目标差 3 小时以内），直接补齐娱乐时长至本年级周目标。', detail: '按年级目标自适应（25 级 25–28h、其余 35–38h）；不可对自己使用，同一成员每周限受助 1 次。' },
];

export const getCard = (id: string): CardDefinition => {
  const card = CARD_CATALOG.find((item) => item.id === id);
  if (!card) throw new Error('卡片不存在');
  return card;
};
