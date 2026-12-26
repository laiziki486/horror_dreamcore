import { useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { Game } from '../game/game';

const R = 54;

const round = 'absolute grid touch-none place-items-center rounded-full border border-[#cfe6d2]/30 bg-black/40 text-[14px] text-[#dbe5db] active:bg-[#cfe6d2]/30';

export function TouchControls({ game, gun, buzzers }: { game: RefObject<Game | null>; gun: boolean; buzzers: number }) {
  const stick = useRef<{ id: number; x: number; y: number } | null>(null);
  const look = useRef<{ id: number; x: number; y: number } | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  const down = (e: PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (e.clientX < innerWidth * 0.42 && e.clientY > innerHeight * 0.45 && !stick.current) stick.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    else if (!look.current) look.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const move = (e: PointerEvent) => {
    const g = game.current;
    if (!g?.player) return;
    if (stick.current?.id === e.pointerId) {
      let x = (e.clientX - stick.current.x) / R, y = (e.clientY - stick.current.y) / R;
      const l = Math.hypot(x, y);
      g.player.touch.run = l > 1.45;
      if (l > 1) { x /= l; y /= l; }
      g.player.touch.x = x; g.player.touch.y = -y;
      setKnob({ x: x * R, y: y * R });
      if (g.state.photo) g.leavePhoto();
    } else if (look.current?.id === e.pointerId) {
      g.player.look((e.clientX - look.current.x) * 2.1, (e.clientY - look.current.y) * 2.1);
      look.current.x = e.clientX; look.current.y = e.clientY;
    }
  };
  const up = (e: PointerEvent) => {
    const g = game.current;
    if (stick.current?.id === e.pointerId) { stick.current = null; setKnob({ x: 0, y: 0 }); if (g?.player) { g.player.touch.x = g.player.touch.y = 0; g.player.touch.run = false; } }
    if (look.current?.id === e.pointerId) look.current = null;
  };
  return (
    <>
      <div className="absolute inset-0 top-16 touch-none" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      <div className="pointer-events-none absolute bottom-8 left-8 h-[108px] w-[108px] rounded-full border border-[#cfe6d2]/25 bg-black/20">
        <div className="absolute left-1/2 top-1/2 h-11 w-11 rounded-full bg-[#cfe6d2]/35" style={{ transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))` }} />
      </div>
      <button className={`${round} bottom-10 right-6 h-[68px] w-[68px]`} onPointerDown={(e) => { e.stopPropagation(); game.current?.player.requestJump(); game.current?.player.keys.add('Space'); }} onPointerUp={() => game.current?.player.keys.delete('Space')} onPointerCancel={() => game.current?.player.keys.delete('Space')}>跳</button>
      <button className={`${round} bottom-[7.6rem] right-5 h-14 w-14`} onPointerDown={(e) => { e.stopPropagation(); game.current?.interact(); }}>互动</button>
      <button className={`${round} bottom-6 right-[6.6rem] h-12 w-12`} onPointerDown={(e) => { e.stopPropagation(); game.current?.player.keys.add('KeyC'); }} onPointerUp={() => game.current?.player.keys.delete('KeyC')} onPointerCancel={() => game.current?.player.keys.delete('KeyC')}>蹲</button>
      {buzzers > 0 && <button className={`${round} bottom-[12.2rem] right-6 h-12 w-12`} onPointerDown={(e) => { e.stopPropagation(); game.current?.buzz(); }}>鸣{buzzers}</button>}
      {gun && <>
        <button className={`${round} bottom-[5.4rem] right-[6.4rem] h-14 w-14`} onPointerDown={(e) => { e.stopPropagation(); game.current?.pull(true); }} onPointerUp={() => game.current?.pull(false)} onPointerCancel={() => game.current?.pull(false)}>吸</button>
        <button className={`${round} bottom-[9.6rem] right-[5.6rem] h-14 w-14`} onPointerDown={(e) => { e.stopPropagation(); game.current?.fire(); }}>弹</button>
      </>}
    </>
  );
}
