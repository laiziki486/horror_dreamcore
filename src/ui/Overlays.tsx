import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Game, Overlay } from '../game/game';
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

export function Overlays({ overlay, game, touch }: { overlay: NonNullable<Overlay>; game: RefObject<Game | null>; touch: boolean }) {
  const close = () => game.current?.closeOverlay();
  return (
    <div className="absolute inset-0 overflow-y-auto bg-black/60" onClick={overlay.kind === 'keypad' || overlay.kind === 'gun' ? undefined : close}>
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-6">
        {overlay.kind === 'note' && <Paper note={overlay.note} />}
        {overlay.kind === 'log' && game.current?.story.notes.map((n) => <Paper key={n.title} note={n} />)}
        {overlay.kind === 'gun' && <TakeGun game={game} touch={touch} />}
        {overlay.kind === 'keypad' && <Keypad game={game} />}
        <p className="text-[13px] text-[#b3beb4]">{overlay.kind === 'gun' ? '' : overlay.kind === 'keypad' ? (touch ? '' : '数字键输入，左右键换格，回车呼叫，E 离开') : touch ? '点一下放下' : '按 E 或点击放下'}</p>
      </div>
    </div>
  );
}
