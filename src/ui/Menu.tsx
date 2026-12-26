import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { Settings } from '../App';
import type { QualityName } from '../game/game';
import type { Diff } from '../game/plan';
import type { Mode } from '../game/story';
import { cn } from '../utils/cn';
import { ENDINGS, ORDER, seenEndings } from './endings';

const QUALITIES: [QualityName, string][] = [['low', '低'], ['medium', '中'], ['high', '高'], ['ultra', '极致']];
const KEYS: [string, string][] = [
  ['WASD', '行走'], ['Shift', '奔跑'], ['空格', '跳'], ['C', '蹲 / 潜行'],
  ['E', '互动，躲衣柜，踹门'], ['左/右键', '徒手搬掷 / 牵引'], ['F', '手电'], ['Q', '蜂鸣报警器'],
  ['J', '读过的纸'], ['B', '第一/第三人称'], ['R', '重生确认'], ['~', '控制台'],
];
const GUN_KEYS = '拿到牵引器以后：右键吸住，左键弹飞，连按两下空格起飞';
const primary = 'min-h-12 bg-[#cfe6d2] px-5 py-3 text-left text-[15px] font-medium text-[#0b120d] transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cfe6d2]';
const secondary = 'min-h-12 border border-[#5d6a60] bg-black/35 px-5 py-3 text-left text-[15px] text-[#dbe5db] transition-colors hover:border-[#cfe6d2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cfe6d2]';

function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-3 py-1.5 text-[13px]">
      <span className="text-[#b3beb4]">{label}</span>
      {children}
      <span className="text-right tabular-nums text-[#b3beb4]">{value}</span>
    </label>
  );
}

export function Menu({ progress, ready, running, mode, diff, error, settings, onSettings, onBegin, onResume, onQuit, touch }: {
  progress: { p: number; label: string }; ready: boolean; running: boolean; mode: Mode; diff: Diff; error: string; settings: Settings;
  onSettings: Dispatch<SetStateAction<Settings>>; onBegin: (m: Mode, expert?: boolean) => void; onResume: () => void; onQuit: () => void; touch: boolean;
}) {
  const [panel, setPanel] = useState(false);
  const [expert, setExpert] = useState(false);
  const seen = running || !ready ? [] : seenEndings();
  const up = (p: Partial<Settings>) => onSettings((s) => ({ ...s, ...p }));
  const check = (label: string, k: 'bob' | 'dynamicRes' | 'lock' | 'gentle' | 'caption') => (
    <Row label={label}><input type="checkbox" checked={settings[k]} onChange={(e) => up({ [k]: e.target.checked })} className="h-4 w-4 accent-[#cfe6d2]" /></Row>
  );
  return (
    <div className={cn('absolute inset-0 overflow-y-auto transition-colors duration-1000', ready ? 'bg-transparent' : 'bg-[#060807]')}>
      {ready && <div className={cn('pointer-events-none fixed inset-0', running ? 'bg-black/75' : 'bg-gradient-to-t from-black/90 via-black/45 to-transparent sm:bg-gradient-to-l sm:from-black/85 sm:via-black/40')} />}
      <div className="relative flex min-h-full flex-col justify-end p-6 sm:items-end sm:justify-center sm:px-14 sm:py-6">
        <div className="w-full max-w-[28rem]">
          <h1 className="font-display text-[2.6rem] leading-[1.1] text-[#e4ece3]">{running ? '停在这里' : '住满灯光的墙'}</h1>
          {!running && <p className="mt-3 text-[15px] leading-relaxed text-[#b3beb4]">每扇窗都亮着，没有一个人。楼里只剩一个东西，它看不见你，但是听得见。</p>}

          {error ? (
            <p role="alert" className="mt-8 text-[15px] leading-relaxed text-[#e6b9a4]">{error}</p>
          ) : !ready ? (
            <div className="mt-10" role="status" aria-live="polite">
              <div className="h-px w-full bg-[#2a312c]"><div className="h-px bg-[#cfe6d2] transition-[width] duration-300" style={{ width: `${Math.round(progress.p * 100)}%` }} /></div>
              <p className="mt-3 text-[13px] text-[#93a096]">{progress.label || '醒来'}</p>
            </div>
          ) : (
            <>
              <div className="mt-5 flex flex-col gap-1.5">
                {running ? (
                  <>
                    <button onClick={onResume} className={primary}>继续</button>
                    <button onClick={() => onBegin(mode, diff === 'hard')} className={secondary}>重新开始</button>
                    <button onClick={onQuit} className={secondary}>回到标题</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => onBegin('story', expert)} className={primary}>
                      {expert ? '开始撤离，高手' : '开始撤离'}
                      <span className="mt-0.5 block text-[13px] font-normal text-[#33443a]">没有人会告诉你该往哪走。线索都写在纸上</span>
                    </button>
                    <label className={cn('flex min-h-12 cursor-pointer items-start gap-3 border px-5 py-3 text-[15px] transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#cfe6d2]', expert ? 'border-[#c4503c] bg-[#2a0f0b]/70 text-[#f4d9d2]' : 'border-[#5d6a60] bg-black/35 text-[#dbe5db] hover:border-[#cfe6d2]')}>
                      <input type="checkbox" checked={expert} onChange={(e) => setExpert(e.target.checked)} className="mt-1 h-4 w-4 accent-[#c4503c]" />
                      <span>我是高手<span className={cn('mt-0.5 block text-[13px]', expert ? 'text-[#d9a79b]' : 'text-[#a3aea5]')}>线索不再告诉你哪个是哪个，门都顶死了，它会爬墙</span></span>
                    </label>
                    <button onClick={() => onBegin('free')} className={secondary}>
                      自由探索
                      <span className="mt-0.5 block text-[13px] text-[#a3aea5]">没有怪物，也没有谜题。牵引器随便用，可以飞</span>
                    </button>
                  </>
                )}
              </div>
              {seen.length > 0 && (
                <ul className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 text-[13px]" aria-label="已发现的结局">
                  {ORDER.map((k) => <li key={k} className={seen.includes(k) ? 'text-[#e8b872]' : 'text-[#8d998f]'}>{seen.includes(k) ? `${ENDINGS[k].rank}：${ENDINGS[k].title}` : `未发现：${ENDINGS[k].hint}`}</li>)}
                </ul>
              )}
              {!touch && (
                <label className="mt-2 flex min-h-9 items-center gap-2.5 text-[13px] text-[#cfd8cf]">
                  <input type="checkbox" checked={settings.lock} onChange={(e) => up({ lock: e.target.checked })} className="h-4 w-4 accent-[#cfe6d2]" />
                  进入时锁定鼠标（不锁定就按住左键拖拽转头）
                </label>
              )}
              {!touch && (
                <dl className="mt-3 grid grid-cols-1 gap-y-1 text-[13px] sm:grid-cols-2 sm:gap-x-6">
                  {KEYS.map(([k, v]) => (
                    <div key={k} className="flex items-baseline gap-2.5">
                      <dt className="w-[4.6rem] shrink-0 text-[#dbe5db]">{k}</dt>
                      <dd className="text-[#a3aea5]">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!touch && (
                <p className="mt-2.5 text-[13px] leading-relaxed text-[#a3aea5]">{GUN_KEYS}</p>
              )}
              <div className="mt-1.5 flex items-center gap-4">
                <button onClick={() => setPanel((v) => !v)} aria-expanded={panel} className="min-h-10 text-[13px] text-[#b3beb4] underline decoration-[#5d6a60] underline-offset-4 hover:text-white">
                  {panel ? '收起设置' : '画质与操作设置'}
                </button>
              </div>
              {panel && (
                <div className="mt-2 bg-black/60 px-4 py-3">
                  <div className="flex items-center gap-3 py-1.5 text-[13px]">
                    <span className="w-[6.5rem] text-[#b3beb4]">画质</span>
                    <div className="flex flex-1 gap-1" role="group" aria-label="画质">
                      {QUALITIES.map(([q, n]) => (
                        <button key={q} onClick={() => up({ quality: q })} aria-pressed={settings.quality === q} className={cn('h-8 flex-1 text-[13px]', settings.quality === q ? 'bg-[#cfe6d2] text-[#0b120d]' : 'bg-white/5 text-[#cfd8cf] hover:bg-white/15')}>{n}</button>
                      ))}
                    </div>
                  </div>
                  <Row label="视野" value={`${settings.fov}°`}><input type="range" min={55} max={95} value={settings.fov} onChange={(e) => up({ fov: +e.target.value })} className="range" /></Row>
                  <Row label="灵敏度" value={settings.sensitivity.toFixed(1)}><input type="range" min={0.2} max={3} step={0.1} value={settings.sensitivity} onChange={(e) => up({ sensitivity: +e.target.value })} className="range" /></Row>
                  <Row label="音量" value={`${Math.round(settings.volume * 100)}`}><input type="range" min={0} max={1} step={0.05} value={settings.volume} onChange={(e) => up({ volume: +e.target.value })} className="range" /></Row>
                  {check('行走晃动', 'bob')}
                  {check('怪物声音字幕', 'caption')}
                  {check('弱化惊吓', 'gentle')}
                  {check('动态分辨率', 'dynamicRes')}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
