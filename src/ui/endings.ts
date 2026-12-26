import type { EndingId } from '../game/finale';

export const ENDINGS: Record<EndingId, { rank: string; title: string; text: string[]; hint: string }> = {
  quiet: { rank: '无声结局', title: '最后一盏灯', hint: '拿起牵引器', text: ['楼里的灯从上往下一层一层熄掉，像有人在挨个关门。', '现在那里真的一个人也没有了。', '你手里还握着那把枪。它一直在嗡嗡响，像是在等下一个人。'] },
  normal: { rank: '普通结局', title: '对面的灯亮了', hint: '不拿牵引器，走着出去', text: ['它明明够得到你。它只是侧过头，听了一会儿别的什么，就哼着歌走了。', '雾散开以后，对面那栋楼一扇一扇亮起来，直到每扇窗都是亮的。', '缆车正朝那边开。平台上有一根灯杆，灯杆下面压着一张纸。', '「又是找保险丝的无聊把戏，对吧？」'] },
  true: { rank: '真结局', title: '这里没有别人', hint: '在标题选「我是高手」', text: ['没有牵引器，没有同伴，只有两只脚。你把它踩了下去。', '后来天亮了，亮得什么都看不见。白的地方立着一扇门。', '草是平的，云是刚洗过的，风吹过来没有味道。', '你走了很久，太阳没有动过。'] },
};
export const ORDER: EndingId[] = ['quiet', 'normal', 'true'];

const KEY = 'endless-block-endings-2';
export const seenEndings = (): EndingId[] => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((k): k is EndingId => k in ENDINGS) : []; } catch { return []; } };
export const saveEnding = (id: EndingId) => { try { localStorage.setItem(KEY, JSON.stringify([...new Set([...seenEndings(), id])])); } catch { /* private mode */ } };
