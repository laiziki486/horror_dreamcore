import { useEffect } from 'react';
import type { GameState } from '../game/game';
import { cn } from '../utils/cn';
import { ENDINGS, ORDER, saveEnding, seenEndings } from './endings';

export function Ending({ result, onAgain, onQuit }: { result: NonNullable<GameState['result']>; onAgain: () => void; onQuit: () => void }) {
  const e = ENDINGS[result.ending], day = result.ending === 'true', m = Math.floor(result.time / 60), s = Math.floor(result.time % 60);
  const seen = new Set([...seenEndings(), ...(result.preview ? [] : [result.ending])]);
  useEffect(() => { if (!result.preview) saveEnding(result.ending); }, [result.ending, result.preview]);
  const b = 'min-h-12 px-6 text-[15px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2';
  return (
    <div className={cn('absolute inset-0 overflow-y-auto', day ? 'bg-[#f7f6f1] text-[#2b2c26]' : 'bg-black text-[#cfd8cf]')}>
      <div className="mx-auto flex min-h-full max-w-[34rem] flex-col justify-center p-8">
        <p className={cn('text-[15px]', day ? 'text-[#7a5a26]' : 'text-[#e8b872]')}>{e.rank}{result.preview ? ' · 预览（未存档）' : ''}</p>
        <h1 className={cn('mt-2 font-display text-[2.6rem] leading-tight', day ? 'text-[#1d1e19]' : 'text-[#e4ece3]')}>{e.title}</h1>
        <div className={cn('mt-6 space-y-3 font-display text-[17px] leading-[1.9]', day ? 'text-[#45463d]' : 'text-[#b3beb4]')}>{e.text.map((t) => <p key={t}>{t}</p>)}</div>
        <dl className="mt-8 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[15px]">
          <dt className="opacity-65">用时</dt><dd className="tabular-nums">{m} 分 {String(s).padStart(2, '0')} 秒</dd>
          <dt className="opacity-65">被抓住</dt><dd className="tabular-nums">{result.deaths} 次</dd>
          <dt className="opacity-65">结局</dt><dd>{ORDER.map((k) => <span key={k} className={cn('mr-4 inline-block', seen.has(k) ? '' : 'opacity-40')}>{seen.has(k) ? ENDINGS[k].rank : '未发现'}</span>)}</dd>
        </dl>
        <div className="mt-10 flex flex-wrap gap-2">
          <button onClick={onAgain} className={cn(b, day ? 'bg-[#2b2c26] text-[#f3f0e8] hover:bg-black focus-visible:outline-[#2b2c26]' : 'bg-[#cfe6d2] font-medium text-[#0b120d] hover:bg-white focus-visible:outline-[#cfe6d2]')}>再来一次</button>
          <button onClick={onQuit} className={cn(b, 'border', day ? 'border-[#8b897c] hover:border-[#2b2c26] focus-visible:outline-[#2b2c26]' : 'border-[#5d6a60] text-[#dbe5db] hover:border-[#cfe6d2] focus-visible:outline-[#cfe6d2]')}>回到标题</button>
        </div>
      </div>
    </div>
  );
}
