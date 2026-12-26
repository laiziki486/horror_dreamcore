import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Game, GameState } from '../game/game';
import { cn } from '../utils/cn';

const btn = 'pointer-events-auto h-10 bg-black/45 px-3.5 text-[13px] text-[#cfd8cf] transition-colors hover:bg-black/75 hover:text-white focus-visible:outline-2 focus-visible:outline-[#cfe6d2]';

export function Hud({ state, touch, game, caption }: { state: GameState; touch: boolean; game: RefObject<Game | null>; caption: boolean }) {
  const story = state.mode === 'story', cineOnly = state.cine && !state.walk;
  const [msg, setMsg] = useState<{ t: string; id: number } | null>(null);
  const [hint, setHint] = useState(true);
  const [cap, setCap] = useState('');
  const cine = state.cine;
  useEffect(() => { const g = game.current; if (!g || !caption) return; let t = 0; g.onCaption = (s) => { setCap(s); clearTimeout(t); t = window.setTimeout(() => setCap(''), 2600); }; return () => { clearTimeout(t); g.onCaption = () => {}; setCap(''); }; }, [game, caption]);
  const root = useRef<HTMLDivElement>(null);
  const el = (k: string) => root.current?.querySelector<HTMLElement>(`[data-k="${k}"]`) ?? null;

  useEffect(() => { const t = setTimeout(() => setHint(false), 9000); return () => clearTimeout(t); }, []);
  useEffect(() => {
    const g = game.current; if (!g) return;
    let timer = 0, id = 0;
    g.onMessage = (t, long) => { setMsg({ t, id: ++id }); clearTimeout(timer); timer = window.setTimeout(() => setMsg(null), long ? 6500 : 3400); };
    g.onFrame = (f) => {
      const st = el('stamina'); if (st) { st.style.transform = `scaleX(${f.stamina.toFixed(3)})`; st.style.background = f.exhausted ? '#c98a6a' : '#cfe6d2'; st.parentElement!.style.opacity = f.stamina > 0.995 ? '0' : '1'; }
      const no = el('noise'); if (no) { const t = f.noise <= 0 ? '没有声音' : `声音传到 ${f.noise % 1 ? f.noise.toFixed(1) : f.noise} 米`; if (no.textContent !== t) no.textContent = t; }
      const pr = el('prompt'); if (pr) { pr.style.opacity = f.prompt ? '1' : '0'; const s = pr.lastElementChild as HTMLElement; if (f.prompt && s.textContent !== f.prompt) s.textContent = f.prompt; }
      const cr = el('cross'); if (cr) { const on = f.gun === 'ready' || f.gun === 'held'; cr.style.width = cr.style.height = on ? '18px' : '4px'; cr.style.borderWidth = on ? '1.5px' : '0'; cr.style.background = on ? 'transparent' : 'rgba(223,233,223,.6)'; }
    };
    return () => { clearTimeout(timer); g.onFrame = () => {}; g.onMessage = () => {}; };
  }, [game]);

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 text-[13px]">
      <div className={cn('absolute inset-0 flex justify-center transition-opacity duration-700', state.photo ? 'opacity-100' : 'opacity-0')} aria-hidden>
        <div className="h-full flex-1 bg-black/85" /><div className="h-full" style={{ aspectRatio: '768 / 1376', maxWidth: '100%' }} /><div className="h-full flex-1 bg-black/85" />
      </div>

      {/* the last ride: letterbox, nothing else */}
      <div className={cn('absolute inset-x-0 top-0 h-[9%] origin-top bg-black transition-transform duration-1000', cineOnly ? 'scale-y-100' : 'scale-y-0')} /><div className={cn('absolute inset-x-0 bottom-0 h-[9%] origin-bottom bg-black transition-transform duration-1000', cineOnly ? 'scale-y-100' : 'scale-y-0')} />
      {cine && <button className="pointer-events-auto absolute bottom-[1.6%] right-5 h-10 px-3 text-[#93a096] hover:text-white" onClick={() => game.current?.finale.skip()}>{touch ? '跳过' : '跳过（Enter）'}</button>}
      {cap && <p className={cn('absolute left-1/2 -translate-x-1/2 bg-black/60 px-3 py-1.5 text-[14px] text-[#dbe5db]', cine ? 'bottom-[11%]' : 'bottom-[15%]')}>{cap}</p>}

      {!state.photo && !cineOnly && (
        <>
          <div data-k="cross" className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[#cfe6d2] transition-[width,height] duration-100" />
          <div data-k="prompt" className="absolute left-1/2 top-[56%] flex -translate-x-1/2 items-center gap-2.5 whitespace-nowrap bg-black/60 px-3 py-1.5 text-[14px] text-[#e4ece3] opacity-0 transition-opacity duration-100">
            <kbd className="grid h-6 min-w-6 place-items-center border border-[#cfe6d2]/60 px-1 font-sans text-[13px]">{touch ? '点' : 'E'}</kbd><span />
          </div>
        </>
      )}

      {!cine && <div className="absolute left-4 top-4  sm:left-6 sm:top-6">
        {state.floor > 0 && <p className="px-1 font-display text-[17px] text-[#cfd8cf]/85">{state.floor > 22 ? '楼顶' : `${state.floor} 楼`}</p>}
        {state.flying && <p className="mt-1 px-1 text-[#cfe6d2]">飞行中</p>}
      </div>}

      {(!state.locked || touch) && !cine && (
        <div className="absolute right-3 top-3 flex flex-col items-end gap-1.5 sm:flex-row">
          {!touch && <button className={btn} onClick={() => game.current?.toggleLock()}>锁定鼠标</button>}
          <button className={btn} onClick={() => game.current?.toggleFlash()} aria-pressed={state.flash}>{state.flash ? '关手电' : '手电'}</button>
          {!story && <button className={btn} onClick={() => game.current?.togglePhoto()} aria-pressed={state.photo}>{state.photo ? '退出取景' : '原照机位'}</button>}
          <button className={btn} onClick={() => game.current?.toggleView()} aria-pressed={state.view === 'tp'}>视角</button>
          <button className={btn} onClick={() => game.current?.toMenu()}>菜单</button>
        </div>
      )}

      {/* body */}
      {story && !state.photo && !cine && (
        <div className={cn('absolute left-4 flex w-40 flex-col gap-2.5 sm:left-6', touch ? 'bottom-[10.2rem]' : 'bottom-6')}>
          <div className="transition-opacity duration-500"><div className="h-[3px] w-full overflow-hidden bg-white/15" data-bar><div data-k="stamina" className="h-full origin-left" /></div></div>
          <p data-k="noise" className="text-[#b3beb4]" />
          {state.buzzers > 0 && <p className="flex items-center gap-2 text-[#dbe5db]"><span className="h-2 w-2 rounded-full bg-[#ff5a45]" />蜂鸣器 {state.buzzers} 只{touch ? '' : '（Q）'}</p>}
        </div>
      )}

      <div className={cn('absolute left-1/2 w-max max-w-[88vw] -translate-x-1/2 text-center', touch ? 'top-[26%]' : 'bottom-[21%]')} role="status" aria-live="polite">
        {msg && !cine && <p key={msg.id} className="bg-black/60 px-4 py-2 font-display text-[17px] leading-relaxed text-[#eef4ed]">{msg.t}</p>}
      </div>
      {!touch && (
        <p className={cn('absolute bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap bg-black/55 px-3.5 py-2 text-[#dbe5db] transition-opacity duration-1000', hint && !state.photo && !msg && !cine ? 'opacity-100' : 'opacity-0')}>
          {state.locked ? story ? 'WASD 行走，Shift 奔跑，E 互动，F 手电。L 松开鼠标，Esc 暂停' : 'WASD 行走，连按两下空格飞行，右键吸住，左键弹飞。L 松开鼠标，Esc 暂停' : '按住左键拖拽转头，E 互动。L 或双击锁定鼠标，Esc 暂停'}
        </p>
      )}
    </div>
  );
}
