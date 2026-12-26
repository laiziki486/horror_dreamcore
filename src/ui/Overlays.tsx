import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import type { DebugAction, DebugInfo, Game, Overlay } from '../game/game';
import { COLOR_NAME } from '../game/plan';
import type { Note } from '../game/story';

const INK = ['', '#a3231a', '#a87400', '#1f479e'], LAMP = ['', '#ff6a55', '#ffc93d', '#6ea0ff'];

function Paper({ note }: { note: Note }) {
  return (
    <article className="w-full max-w-[27rem] bg-[#cdc8ae] px-7 py-8 text-[#23241d] shadow-[0_24px_80px_rgba(0,0,0,.7)]">
      <h2 className="font-display text-[22px] leading-tight">{note.title}</h2>
      <div className="mt-5 space-y-3 font-display text-[16px] leading-[1.8]">{note.body.map((l) => <p key={l}>{l}</p>)}</div>
      {note.coords && (
        <ul className="my-5 space-y-1.5 border-y border-[#8d8868] py-4">
          {note.coords.map((c, i) => (
            <li key={i} className="flex items-baseline gap-4" style={{ color: INK[c.color] }}>
              <span className="w-6 font-display text-[17px]">{COLOR_NAME[c.color]}</span>
              <span className="text-[27px] font-semibold leading-none tabular-nums">（{c.x}，{c.y}）</span>
            </li>
          ))}
        </ul>
      )}
      {note.tail && <div className="space-y-2.5 font-display text-[16px] leading-[1.75]">{note.tail.map((l) => <p key={l}>{l}</p>)}</div>}
    </article>
  );
}

function Keypad({ game }: { game: RefObject<Game | null> }) {
  const slots = game.current?.story.plan?.slots ?? [1, 2, 3];
  const [d, setD] = useState<(number | null)[]>([null, null, null]);
  const [at, setAt] = useState(0);
  const [bad, setBad] = useState(false);
  const press = (n: number) => { setBad(false); game.current?.audio.cue('key'); setD((v) => v.map((q, i) => (i === at ? n : q))); setAt((v) => Math.min(2, v + 1)); };
  const full = d.every((v) => v !== null);
  const send = () => { if (!full) return; if (!game.current?.dial(d as number[])) { setBad(true); setD([null, null, null]); setAt(0); setTimeout(() => game.current?.closeOverlay(), 1300); } };
  useEffect(() => {
    const f = (e: KeyboardEvent) => { const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code); if (m) press(+m[1]); else if (e.code === 'Backspace') { setD((v) => v.map((q, i) => (i === at ? null : q))); setAt((v) => Math.max(0, v - 1)); } else if (e.code === 'ArrowLeft') setAt((v) => Math.max(0, v - 1)); else if (e.code === 'ArrowRight') setAt((v) => Math.min(2, v + 1)); else if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); send(); } };
    window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f);
  });
  return (
    <div className="w-[18.5rem] bg-[#1b231e] p-5 text-[#cfe6d2] shadow-[0_24px_80px_rgba(0,0,0,.7)]">
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="呼叫码">
        {slots.map((c, i) => (
          <button key={i} onClick={() => setAt(i)} aria-label={`第 ${i + 1} 格，${COLOR_NAME[c]}`} aria-pressed={at === i} className="flex h-20 flex-col items-center justify-center bg-[#07120b] focus-visible:outline-2 focus-visible:outline-[#cfe6d2]" style={{ color: LAMP[c], boxShadow: `inset 0 ${at === i ? -5 : -2}px 0 ${LAMP[c]}` }}>
            <span className="text-[30px] leading-none tabular-nums">{d[i] ?? '·'}</span><span className="mt-1.5 text-[13px] leading-none">{COLOR_NAME[c]}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 min-h-5 text-[13px] text-[#e6b9a4]" aria-live="polite">{bad ? '号码不对。铃响了。' : ''}</p>
      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <button key={n} onClick={() => press(n)} className="h-12 bg-white/8 text-[18px] tabular-nums hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-[#cfe6d2]">{n}</button>)}
      </div>
      <button onClick={send} disabled={!full} className="mt-1.5 h-12 w-full bg-[#cfe6d2] text-[15px] font-medium text-[#0b120d] transition-opacity hover:bg-white disabled:opacity-35">呼叫</button>
      <button onClick={() => game.current?.closeOverlay()} className="mt-1.5 h-11 w-full text-[14px] text-[#b3beb4] hover:text-white">离开</button>
    </div>
  );
}

function TakeGun({ game, touch }: { game: RefObject<Game | null>; touch: boolean }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const b = 'min-h-12 flex-1 px-4 text-[15px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cfe6d2]';
  return (
    <div role="dialog" aria-labelledby="gun-q" className="w-full max-w-[27rem] bg-[#1b231e] p-7 text-[#cfd8cf] shadow-[0_24px_80px_rgba(0,0,0,.7)]">
      <h2 id="gun-q" className="font-display text-[24px] leading-snug text-[#eef4ed]">你确定要拿这个吗？</h2>
      <div className="mt-4 space-y-2.5 text-[15px] leading-[1.8] text-[#b3beb4]">
        <p>有了它，什么都能拎起来扔掉，包括走廊里那位。你还会飞。</p>
        <p>老实说，这就是作弊。所以拿起来以后，原来的谜题作废，会换一张新的卷子。不一定更容易。</p>
      </div>
      <div className="mt-6 flex gap-2">
        <button ref={first} onClick={() => game.current?.answerGun(false)} className={`${b} bg-[#cfe6d2] font-medium text-[#0b120d] hover:bg-white`}>放回去{touch ? '' : '（Q）'}</button>
        <button onClick={() => game.current?.answerGun(true)} className={`${b} border border-[#5d6a60] text-[#dbe5db] hover:border-[#cfe6d2]`}>还是拿上{touch ? '' : '（E）'}</button>
      </div>
      <p className="mt-4 text-[13px] text-[#93a096]">它会一直在这里亮着，改主意了随时可以回来拿。拿了就不能再放下。</p>
    </div>
  );
}

function RespawnDialog({ game }: { game: RefObject<Game | null> }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const b = 'min-h-11 flex-1 px-4 text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cfe6d2]';
  return (
    <div role="dialog" aria-labelledby="respawn-q" className="w-full max-w-[25rem] bg-[#1b231e] p-6 text-[#cfd8cf] shadow-[0_24px_80px_rgba(0,0,0,.75)]">
      <h2 id="respawn-q" className="font-display text-[22px] text-[#eef4ed]">确定要重生吗？</h2>
      <p className="mt-3 text-[14px] leading-relaxed text-[#b3beb4]">重生会把怪物送远，避免原地连续被抓。</p>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row">
        <button ref={first} onClick={() => game.current?.confirmRespawn('checkpoint')} className={`${b} bg-[#cfe6d2] font-medium text-[#0b120d] hover:bg-white`}>回到检查点</button>
        <button onClick={() => game.current?.confirmRespawn('start')} className={`${b} border border-[#5d6a60] text-[#dbe5db] hover:border-[#cfe6d2]`}>回到起点</button>
        <button onClick={() => game.current?.closeOverlay()} className={`${b} border border-transparent text-[#93a096] hover:text-white`}>取消</button>
      </div>
    </div>
  );
}

function ConsoleDialog({ game }: { game: RefObject<Game | null> }) {
  const [val, setVal] = useState('');
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!game.current?.unlockDebug(val)) {
      setErr('密码错误');
      setVal('');
      ref.current?.focus();
    }
  };
  return (
    <div role="dialog" aria-label="管理员控制台" className="w-full max-w-[28rem] border border-[#3a4a3e] bg-[#0c120e]/95 p-5 font-mono text-[#cfd8cf] shadow-[0_24px_80px_rgba(0,0,0,.9)]">
      <div className="flex items-center justify-between border-b border-white/10 pb-2">
        <span className="text-[13px] tracking-wider text-[#90b897]">&gt;_ 控制台</span>
        <button onClick={() => game.current?.closeOverlay()} className="text-[12px] text-[#7c897f] hover:text-white">关闭</button>
      </div>
      <form onSubmit={submit} className="mt-3.5 flex flex-col gap-2.5">
        <label className="text-[12px] text-[#9eb0a1]">请输入管理员密码以解锁调试模式：</label>
        <div className="flex items-center gap-2 border border-white/15 bg-black/60 px-3 py-2 focus-within:border-[#8cd497]">
          <span className="text-[#7ec989]">&gt;</span>
          <input
            ref={ref}
            type="password"
            value={val}
            onChange={(e) => { setVal(e.target.value); if (err) setErr(''); }}
            autoComplete="off"
            spellCheck={false}
            placeholder="admin password..."
            className="w-full bg-transparent text-[13px] text-[#eef4ed] outline-none placeholder:text-white/25"
          />
        </div>
        <div className="flex items-center justify-between">
          <span className="min-h-4 text-[12px] text-[#f07665]">{err}</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => game.current?.closeOverlay()} className="px-3 py-1.5 text-[12px] text-[#93a096] hover:text-white">取消</button>
            <button type="submit" className="bg-[#cfe6d2] px-3.5 py-1.5 text-[12px] font-medium text-[#0b120d] hover:bg-white">确认</button>
          </div>
        </div>
      </form>
      <p className="mt-2.5 text-[11px] text-[#5e6b60]">按 ~ 或 Esc 关闭</p>
    </div>
  );
}

function DebugPanel({ game }: { game: RefObject<Game | null> }) {
  const [info, setInfo] = useState<DebugInfo | null>(null);
  useEffect(() => {
    const upd = () => { const g = game.current; if (g) setInfo(g.debugInfo()); };
    upd();
    const id = window.setInterval(upd, 200);
    return () => clearInterval(id);
  }, [game]);
  const run = (a: DebugAction) => game.current?.debugAction(a);
  const btn = 'h-9 bg-white/10 px-2.5 text-[13px] text-[#e4ece3] transition-colors hover:bg-white/22 focus-visible:outline-1 focus-visible:outline-[#cfe6d2]';
  const hi = 'h-9 bg-[#cfe6d2]/20 border border-[#cfe6d2]/40 px-2.5 text-[13px] text-[#eef4ed] transition-colors hover:bg-[#cfe6d2]/35';
  return (
    <div role="dialog" aria-label="调试面板" className="w-full max-w-[34rem] bg-[#121815]/95 p-5 text-[#cfd8cf] shadow-[0_24px_80px_rgba(0,0,0,.85)]">
      <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
        <h2 className="font-display text-[19px] text-[#eef4ed]">调试模式（~ / F9）</h2>
        <button onClick={() => game.current?.closeOverlay()} className="px-2 py-1 text-[13px] text-[#93a096] hover:text-white">关闭</button>
      </div>
      {info && (
        <div className="mt-3 grid grid-cols-1 gap-2 bg-black/40 p-3 font-mono text-[12px] text-[#b8c6ba] sm:grid-cols-2">
          <div>
            <p className="text-[#cfe6d2]">玩家 · {info.player.floor > 22 ? '楼顶' : info.player.floor > 0 ? `${info.player.floor}F` : '平台'} (r={info.player.row} b={info.player.bay})</p>
            <p>xyz: {info.player.x.toFixed(1)}, {info.player.y.toFixed(1)}, {info.player.z.toFixed(1)}</p>
            <p>隐藏:{info.player.hidden ? '是' : '否'} · 潜行:{info.player.sneaking ? '是' : '否'} · 难度:{info.diff}</p>
          </div>
          <div>
            <p className="text-[#e8a090]">怪物 · {info.monster.alive ? `${info.monster.state} (${info.monster.floor}F)` : '无'}</p>
            <p>xyz: {info.monster.x.toFixed(1)}, {info.monster.y.toFixed(1)}, {info.monster.z.toFixed(1)}</p>
            <p>距离: {info.monster.dist.toFixed(1)}m · 爬墙:{info.monster.wall} · 闸:{Math.round(info.gateOpen * 100)}%</p>
          </div>
        </div>
      )}
      <div className="mt-3 space-y-2.5">
        <div>
          <p className="mb-1 text-[12px] text-[#93a096]">结局预览（不计入存档）</p>
          <div className="grid grid-cols-3 gap-1.5">
            <button className={hi} onClick={() => run('end-quiet')}>简单 · 熄灯</button>
            <button className={hi} onClick={() => run('end-normal')}>普通 · 对楼</button>
            <button className={hi} onClick={() => run('end-true')}>高手 · 门外</button>
          </div>
        </div>
        <div>
          <p className="mb-1 text-[12px] text-[#93a096]">直接跳至片段</p>
          <div className="grid grid-cols-3 gap-1.5">
            <button className={btn} onClick={() => run('jump-rock')}>摇晃缆车 (rock)</button>
            <button className={btn} onClick={() => run('jump-void')}>虚空之门 (void)</button>
            <button className={btn} onClick={() => run('jump-field')}>草地终幕 (field)</button>
          </div>
        </div>
        <div>
          <p className="mb-1 text-[12px] text-[#93a096]">传送与道具</p>
          <div className="grid grid-cols-3 gap-1.5">
            <button className={btn} onClick={() => run('warp-entry')}>起点平台</button>
            <button className={btn} onClick={() => run('warp-gate')}>8F 铁闸前</button>
            <button className={btn} onClick={() => run('warp-roof')}>楼顶缆车站</button>
            <button className={btn} onClick={() => run('give-fuses')}>装齐保险丝/开闸</button>
            <button className={btn} onClick={() => run('give-gun')}>给重力枪</button>
            <button className={btn} onClick={() => run('summon-monster')}>召唤怪物</button>
            <button className={btn} onClick={() => run('relocate-monster')}>送走怪物</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Overlays({ overlay, game, touch }: { overlay: NonNullable<Overlay>; game: RefObject<Game | null>; touch: boolean }) {
  const close = () => game.current?.closeOverlay();
  const modal = overlay.kind === 'keypad' || overlay.kind === 'gun' || overlay.kind === 'respawn' || overlay.kind === 'console' || overlay.kind === 'debug';
  return (
    <div className="absolute inset-0 z-20 overflow-y-auto bg-black/60" onClick={modal ? undefined : close}>
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-6">
        {overlay.kind === 'note' && <Paper note={overlay.note} />}
        {overlay.kind === 'log' && game.current?.story.notes.map((n) => <Paper key={n.title} note={n} />)}
        {overlay.kind === 'gun' && <TakeGun game={game} touch={touch} />}
        {overlay.kind === 'respawn' && <RespawnDialog game={game} />}
        {overlay.kind === 'console' && <ConsoleDialog game={game} />}
        {overlay.kind === 'debug' && <DebugPanel game={game} />}
        {overlay.kind === 'keypad' && <Keypad game={game} />}
        <p className="text-[13px] text-[#b3beb4]">{modal ? (overlay.kind === 'keypad' ? (touch ? '' : '数字键输入，左右键换格，回车呼叫，E 离开') : '') : touch ? '点一下放下' : '按 E 或点击放下'}</p>
      </div>
    </div>
  );
}
