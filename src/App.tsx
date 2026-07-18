import { useState } from 'react';
import GameCanvas from '@/components/GameCanvas';
import { sfx } from '@/game/audio';
import { DRONE_MODE_HUMANS } from '@/game/world';
import type { GameResult, Mode } from '@/game/types';

export default function App() {
  const [screen, setScreen] = useState<'menu' | 'game'>('menu');
  const [mode, setMode] = useState<Mode>('human');
  const [result, setResult] = useState<GameResult | null>(null);
  const [gameKey, setGameKey] = useState(0);

  const start = (m: Mode) => {
    sfx.init();
    setMode(m);
    setResult(null);
    setGameKey(k => k + 1);
    setScreen('game');
  };

  const fmt = (s: number) => `${Math.floor(s / 60)}分${String(Math.floor(s % 60)).padStart(2, '0')}秒`;

  return (
    <div className="min-h-screen bg-black text-white">
      {screen === 'menu' && (
        <div className="min-h-screen flex flex-col items-center justify-center px-5 py-10 relative overflow-hidden">
          {/* VR 透视网格地板 */}
          <div className="vr-floor pointer-events-none" />
          {/* 扫描线 */}
          <div className="scanlines pointer-events-none" />
          {/* 顶部光晕 */}
          <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[36rem] h-72 rounded-full bg-emerald-500/10 blur-3xl pointer-events-none" />
          {/* 版本号 */}
          <div className="absolute top-3 right-4 font-mono text-[10px] tracking-[0.25em] text-emerald-500/60 pointer-events-none">
            VER 1.0.0
          </div>
          <div className="absolute bottom-3 right-4 font-mono text-[10px] tracking-[0.25em] text-emerald-500/40 pointer-events-none">
            LEEK HUNT // BUILD 20260717
          </div>

          <div className="relative z-10 flex flex-col items-center w-full max-w-2xl">
            <div className="font-mono text-[10px] tracking-[0.5em] text-emerald-500/70 mb-3">
              TACTICAL HARVEST SIMULATION
            </div>
            <h1
              className="text-4xl sm:text-5xl font-black tracking-widest text-emerald-300 font-mono"
              style={{ textShadow: '0 0 18px rgba(43,255,158,0.55), 0 0 60px rgba(43,255,158,0.25)' }}
            >
              韭菜大逃杀
            </h1>
            <div className="mt-2 font-mono text-[11px] text-red-400/80 tracking-[0.3em]">
              // LEEK HUNT // VR TRAINING
            </div>
            <p className="mt-4 text-emerald-100/50 text-sm text-center max-w-md leading-relaxed">
              全息收割模拟已加载。旋转的镰刀在网格城市上空盘旋，
              黄色幕墙步步紧逼——是做活到最后的铁韭菜，还是做收割一切的镰刀？
            </p>

            <div className="mt-8 grid gap-4 w-full sm:grid-cols-2">
              <button
                onClick={() => start('human')}
                className="group text-left rounded-md border border-emerald-400/40 bg-emerald-400/[0.04] p-5 hover:bg-emerald-400/[0.1] hover:border-emerald-300 active:scale-[0.98] transition-all font-mono"
                style={{ boxShadow: 'inset 0 0 24px rgba(43,255,158,0.06)' }}
              >
                <div className="text-emerald-300/80 text-xs tracking-widest">MODE 01</div>
                <div className="text-lg font-bold text-emerald-300 mt-1">韭菜求生</div>
                <div className="mt-1.5 text-xs text-emerald-100/45 leading-relaxed">
                  扮演一棵韭菜，与 13 棵 AI 韭菜同场竞技。躲避巡逻收割的镰刀，
                  利用建筑卡视线、拾取监管函 / 潜水 / 补仓，活到最后；
                  60 秒后安全门开启，抵达即成功跑路。
                </div>
                <div className="mt-3 text-[11px] text-emerald-400/70">▶ 大逃杀 · 活到最后或成功撤离</div>
              </button>

              <button
                onClick={() => start('drone')}
                className="group text-left rounded-md border border-red-400/40 bg-red-400/[0.04] p-5 hover:bg-red-400/[0.1] hover:border-red-300 active:scale-[0.98] transition-all font-mono"
                style={{ boxShadow: 'inset 0 0 24px rgba(255,77,94,0.06)' }}
              >
                <div className="text-red-300/80 text-xs tracking-widest">MODE 02</div>
                <div className="text-lg font-bold text-red-400 mt-1">镰刀收割</div>
                <div className="mt-1.5 text-xs text-red-100/45 leading-relaxed">
                  扮演一把镰刀，4 分钟内割完 14 棵韭菜。撞上即连根拔起、刀刀不卷刃，
                  小心带监管函的硬茬，会把你当场瘫痪。
                </div>
                <div className="mt-3 text-[11px] text-red-400/70">▶ 收割 · 限时清场</div>
              </button>
            </div>

            <div className="mt-8 flex flex-wrap justify-center gap-x-5 gap-y-1.5 text-[11px] text-emerald-100/35 font-mono">
              <span>左半屏 虚拟摇杆移动</span>
              <span>右侧 冲刺 / 道具</span>
              <span>键盘 WASD + 空格 + E</span>
            </div>
            <div className="mt-2 text-[11px] text-red-300/60 font-mono">
              红色扇形 = 镰刀视野锥 · 躲进盲区或建筑后即可摆脱追踪
            </div>
            <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] font-mono">
              <span className="text-cyan-300/70">[函] 监管函·瘫痪镰刀</span>
              <span className="text-emerald-300/70">[仓] 补仓·回血</span>
              <span className="text-yellow-300/70">[杠] 杠杆·加速</span>
              <span className="text-purple-300/70">[潜] 潜水·隐身</span>
            </div>
          </div>
        </div>
      )}

      {screen === 'game' && (
        <>
          <GameCanvas
            key={gameKey}
            mode={mode}
            onExit={() => setScreen('menu')}
            onResult={(r) => setResult(r)}
          />
          {result && (
            <div className="fixed inset-0 z-10 flex items-center justify-center bg-black/75 backdrop-blur-sm px-5">
              <div
                className="w-full max-w-sm rounded-md border border-emerald-400/30 bg-black p-7 text-center font-mono relative overflow-hidden"
                style={{ boxShadow: '0 0 40px rgba(43,255,158,0.12), inset 0 0 30px rgba(43,255,158,0.04)' }}
              >
                <div className="scanlines pointer-events-none" />
                <div className="text-[10px] tracking-[0.4em] text-emerald-500/60 mb-2">SIMULATION RESULT</div>
                <h2
                  className={`text-2xl font-black ${result.win ? 'text-emerald-300' : 'text-red-400'}`}
                  style={{ textShadow: result.win ? '0 0 16px rgba(43,255,158,0.6)' : '0 0 16px rgba(255,77,94,0.6)' }}
                >
                  {result.win
                    ? (result.escaped ? '★ 成功跑路 ★' : result.mode === 'human' ? '★ 铁韭菜存活 ★' : '★ 韭菜割完了 ★')
                    : (result.mode === 'human' ? '被收割了' : '收割失败 · 韭菜成精')}
                </h2>
                <div className="mt-4 space-y-1.5 text-sm text-emerald-100/55">
                  {result.mode === 'human' && (
                    <div>最终名次 <span className="text-white font-bold">#{result.placement}</span></div>
                  )}
                  {result.mode === 'drone' && (
                    <div>收割数 <span className="text-white font-bold">{result.kills}</span> / {DRONE_MODE_HUMANS}</div>
                  )}
                  <div>{result.win ? '用时' : '存活时间'} <span className="text-white font-bold">{fmt(result.time)}</span></div>
                </div>
                <div className="mt-6 flex gap-3">
                  <button
                    onClick={() => start(result.mode)}
                    className="flex-1 rounded-sm border border-emerald-300/60 bg-emerald-400/15 py-2.5 font-bold text-emerald-200 active:scale-95 transition-transform"
                  >
                    再来一局
                  </button>
                  <button
                    onClick={() => setScreen('menu')}
                    className="flex-1 rounded-sm border border-white/20 bg-white/5 py-2.5 font-bold text-white/70 active:scale-95 transition-transform"
                  >
                    返回菜单
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
