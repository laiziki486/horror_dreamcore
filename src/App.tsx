import { useCallback, useEffect, useRef, useState } from 'react';
import { Game, type GameState, type QualityName } from './game/game';
import type { Mode } from './game/story';
import { Ending } from './ui/Ending';
import { Hud } from './ui/Hud';
import { Menu } from './ui/Menu';
import { Overlays } from './ui/Overlays';
import { TouchControls } from './ui/TouchControls';

export interface Settings { quality: QualityName; sensitivity: number; fov: number; volume: number; bob: boolean; dynamicRes: boolean; lock: boolean; gentle: boolean; caption: boolean }
const DEFAULTS: Settings = { quality: 'high', sensitivity: 1, fov: 74, volume: 0.8, bob: true, dynamicRes: true, lock: true, gentle: false, caption: false };

const isTouch = typeof window !== 'undefined' && matchMedia('(pointer: coarse)').matches;

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const game = useRef<Game | null>(null);
  const [progress, setProgress] = useState({ p: 0, label: '' });
  const [error, setError] = useState('');
  const [state, setState] = useState<GameState | null>(null);
  const [settings, setSettings] = useState<Settings>(() => {
    const base = { ...DEFAULTS, quality: (isTouch ? 'medium' : 'high') as QualityName };
    try { return { ...base, ...JSON.parse(localStorage.getItem('endless-block') ?? '{}') }; } catch { return base; }
  });
  const phase = state?.phase ?? 'loading';

  useEffect(() => {
    if (!canvas.current || game.current) return;
    let g: Game;
    try { g = new Game(canvas.current); } catch { setError('这台设备没有可用的 WebGL2，无法进入。'); return; }
    game.current = g;
    (window as unknown as { __game: Game }).__game = g;
    g.onState = setState;
    g.init((p, label) => setProgress({ p, label })).then(() => g.start()).catch((e: unknown) => { console.error(e); setError('加载场景时出错：' + (e instanceof Error ? e.message : String(e))); });
  }, []);

  useEffect(() => {
    const g = game.current;
    if (!g || phase === 'loading') return;
    g.setQuality(settings.quality);
    g.dynamicRes = settings.dynamicRes;
  }, [settings.quality, settings.dynamicRes, phase === 'loading']); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const g = game.current;
    if (g?.player) { g.player.sensitivity = settings.sensitivity; g.player.bob = settings.bob; g.fov = settings.fov; g.gentle = settings.gentle; g.audio.setVolume(settings.volume); }
    try { localStorage.setItem('endless-block', JSON.stringify(settings)); } catch { /* private mode */ }
  }, [settings, phase]);

  const lock = settings.lock && !isTouch;
  const begin = useCallback((m: Mode, expert = false) => game.current?.begin(m, lock, expert), [lock]);

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-black text-[#cfd8cf]">
      <canvas ref={canvas} className="block h-full w-full touch-none outline-none" style={{ cursor: phase === 'play' && !state?.locked ? 'grab' : 'default' }} />
      {(phase === 'loading' || phase === 'menu') && (
        <Menu progress={progress} ready={phase === 'menu'} running={!!state?.running} mode={state?.mode ?? 'story'} diff={state?.diff ?? 'normal'} error={error} settings={settings} onSettings={setSettings} touch={isTouch}
          onBegin={begin} onResume={() => game.current?.resume(lock)} onQuit={() => game.current?.quit()} />
      )}
      {phase === 'menu' && (state?.overlay?.kind === 'console' || state?.overlay?.kind === 'debug') && (
        <Overlays overlay={state.overlay} game={game} touch={isTouch} />
      )}
      {phase === 'play' && state && (
        <>
          <Hud state={state} touch={isTouch} game={game} caption={settings.caption} />
          {isTouch && !state.overlay && (!state.cine || state.walk) && <TouchControls game={game} gun={state.gun} buzzers={state.buzzers} />}
          {state.overlay && <Overlays overlay={state.overlay} game={game} touch={isTouch} />}
        </>
      )}
      {phase === 'ended' && state?.result && <Ending result={state.result} onAgain={() => begin('story', state.result?.ending === 'true')} onQuit={() => game.current?.quit()} />}
    </div>
  );
}
