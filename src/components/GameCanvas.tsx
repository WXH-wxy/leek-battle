import { useEffect, useRef, useState } from 'react';
import { Engine } from '@/game/engine';
import { render, screenToWorldDir } from '@/game/render';
import { sfx } from '@/game/audio';
import type { GameResult, HudState, ItemType, Mode } from '@/game/types';

const ITEM_COLORS: Record<ItemType, string> = {
  emp: '#59e3ff', medkit: '#7dff9a', speed: '#ffe066', stealth: '#c8a2ff',
};
const ITEM_GLYPH: Record<ItemType, string> = {
  emp: '函', medkit: '仓', speed: '杠', stealth: '潜',
};
const ITEM_NAMES: Record<ItemType, string> = {
  emp: '监管函', medkit: '补仓', speed: '杠杆', stealth: '潜水',
};

interface Props {
  mode: Mode;
  onExit: () => void;
  onResult: (r: GameResult) => void;
}

export default function GameCanvas({ mode, onExit, onResult }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const inputRef = useRef({ mx: 0, my: 0, dashPressed: false, itemPressed: false });
  const keysRef = useRef<Set<string>>(new Set());
  const joyRef = useRef<{ active: boolean; id: number; ox: number; oy: number; dx: number; dy: number }>(
    { active: false, id: -1, ox: 0, oy: 0, dx: 0, dy: 0 },
  );
  const [hud, setHud] = useState<HudState | null>(null);
  const [flash, setFlash] = useState(0);
  const [muted, setMuted] = useState(false);
  const [, forceRender] = useState(0);

  useEffect(() => {
    sfx.init();
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let resultSent = false;
    let resultTimer: ReturnType<typeof setTimeout> | undefined;

    const demo = new URLSearchParams(window.location.search).has('demo');
    const engine = new Engine(mode, (Math.random() * 1e9) | 0, {
      onPickup: () => sfx.pickup(),
      onHit: () => { sfx.hit(); setFlash(f => f + 1); },
      onExplosion: () => sfx.explosion(),
      onEmp: () => sfx.emp(),
      onDash: () => sfx.dash(),
      onAlarm: () => sfx.alarm(),
      onKill: () => sfx.kill(),
      onDoor: () => sfx.door(),
      onWin: (r) => { sfx.win(); if (!resultSent) { resultSent = true; resultTimer = setTimeout(() => onResult(r), 900); } },
      onLose: (r) => { sfx.lose(); if (!resultSent) { resultSent = true; resultTimer = setTimeout(() => onResult(r), 900); } },
    }, demo);
    engine.input = inputRef.current;
    engineRef.current = engine;

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      canvas.style.width = `${window.innerWidth}px`;
      canvas.style.height = `${window.innerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const kd = (e: KeyboardEvent) => {
      keysRef.current.add(e.key.toLowerCase());
      if (e.key === ' ') { inputRef.current.dashPressed = true; e.preventDefault(); }
      if (e.key.toLowerCase() === 'e') inputRef.current.itemPressed = true;
    };
    const ku = (e: KeyboardEvent) => keysRef.current.delete(e.key.toLowerCase());
    // 失焦时清空按键，避免 keyup 丢失导致角色自走
    const onBlur = () => keysRef.current.clear();
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', onBlur);

    let raf = 0;
    let last = performance.now();
    let hudAcc = 0;
    const loop = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      // 输入（屏幕方向 → 等距世界方向）
      const k = keysRef.current;
      const j = joyRef.current;
      let sx = 0, sy = 0;
      if (j.active) {
        sx = j.dx; sy = j.dy;
      } else {
        if (k.has('w') || k.has('arrowup')) sy -= 1;
        if (k.has('s') || k.has('arrowdown')) sy += 1;
        if (k.has('a') || k.has('arrowleft')) sx -= 1;
        if (k.has('d') || k.has('arrowright')) sx += 1;
      }
      const wr = { x: 0, y: 0 };
      screenToWorldDir(sx, sy, wr);
      inputRef.current.mx = wr.x;
      inputRef.current.my = wr.y;
      engine.update(dt);
      render(ctx, engine, window.innerWidth, window.innerHeight, now / 1000);
      hudAcc += dt;
      if (hudAcc > 0.05 || engine.over) { hudAcc = 0; setHud(engine.hud()); }
      // 对局结束后渲染最后一帧即停帧，避免结算弹窗背后 60fps 空转
      if (!engine.over) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      if (resultTimer !== undefined) clearTimeout(resultTimer);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 虚拟摇杆
  const joyBase = useRef<HTMLDivElement>(null);
  const onJoyDown = (e: React.PointerEvent) => {
    sfx.init();
    const j = joyRef.current;
    if (j.active) return;
    j.active = true;
    j.id = e.pointerId;
    j.ox = e.clientX;
    j.oy = e.clientY;
    j.dx = 0; j.dy = 0;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    forceRender(v => v + 1);
  };
  const onJoyMove = (e: React.PointerEvent) => {
    const j = joyRef.current;
    if (!j.active || e.pointerId !== j.id) return;
    const R = 56;
    let dx = e.clientX - j.ox, dy = e.clientY - j.oy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx = dx / d * R; dy = dy / d * R; }
    j.dx = dx / R; j.dy = dy / R;
    forceRender(v => v + 1);
  };
  const onJoyUp = (e: React.PointerEvent) => {
    const j = joyRef.current;
    if (e.pointerId !== j.id) return;
    j.active = false; j.dx = 0; j.dy = 0;
    forceRender(v => v + 1);
  };

  const pressDash = () => { sfx.init(); inputRef.current.dashPressed = true; };
  const pressItem = () => { sfx.init(); inputRef.current.itemPressed = true; };
  const toggleMute = () => {
    sfx.init();
    const m = !muted;
    setMuted(m);
    sfx.setMuted(m);
  };

  const j = joyRef.current;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  return (
    <div className="fixed inset-0 overflow-hidden bg-black select-none" style={{ touchAction: 'none' }}>
      <canvas ref={canvasRef} className="absolute inset-0" />

      {/* 受击红闪 */}
      {flash > 0 && (
        <div
          key={flash}
          className="pointer-events-none absolute inset-0 animate-ping-once"
          style={{ background: 'radial-gradient(ellipse at center, transparent 45%, rgba(255,30,30,0.4) 100%)' }}
        />
      )}

      {/* 右侧信息栏（紧凑版，对齐雷达右缘） */}
      <div className="absolute top-[152px] right-[12px] w-[68px] rounded bg-black/60 border border-emerald-400/25 backdrop-blur-sm text-[10px] leading-none font-mono flex flex-col">
        {mode === 'human' ? (
          <div className="px-1.5 py-1 text-emerald-300 font-semibold border-b border-emerald-400/10 flex justify-between">
            <span>存</span><span>{hud?.alive ?? '-'}</span>
          </div>
        ) : (
          <>
            <div className="px-1.5 py-1 text-amber-300 font-semibold border-b border-emerald-400/10 flex justify-between">
              <span>剩</span><span>{hud?.alive ?? '-'}</span>
            </div>
            <div className="px-1.5 py-1 text-red-300 font-semibold border-b border-emerald-400/10 flex justify-between">
              <span>杀</span><span>{hud?.kills ?? 0}</span>
            </div>
          </>
        )}
        <div className="px-1.5 py-1 text-emerald-200/80 border-b border-emerald-400/10 flex justify-between">
          <span>阶</span><span>{hud?.phase ?? 1}/{hud?.phaseCount ?? 6}</span>
        </div>
        {mode === 'drone' ? (
          <div className={`px-1.5 py-1 flex justify-between ${(hud?.matchT ?? 999) < 60 ? 'text-red-400' : 'text-white/85'}`}>
            <span>时</span><span>{fmt(hud?.matchT ?? 0)}</span>
          </div>
        ) : hud?.zoneState === 'done' ? (
          <div className="px-1.5 py-1 text-amber-300/85 font-semibold flex justify-between">
            <span>圈</span><span>终圈</span>
          </div>
        ) : hud?.zoneState === 'shrink' ? (
          <div className="px-1.5 py-1 text-red-400 font-semibold animate-pulse flex justify-between">
            <span>圈</span><span>收缩!</span>
          </div>
        ) : (
          <div className="px-1.5 py-1 text-white/85 flex justify-between">
            <span>圈</span><span>{Math.ceil(hud?.zoneT ?? 0)}s</span>
          </div>
        )}
        {mode === 'human' && !hud?.doorActive && (hud?.doorIn ?? 0) > 0 && (
          <div className="px-1.5 py-1 text-teal-200/80 border-t border-emerald-400/10 flex justify-between">
            <span>门</span><span>{Math.ceil(hud?.doorIn ?? 0)}s</span>
          </div>
        )}
        {mode === 'human' && hud?.doorActive && (
          <div className="px-1.5 py-1 text-teal-100 font-bold animate-pulse border-t border-emerald-400/10 flex justify-between">
            <span>门</span><span>开!</span>
          </div>
        )}
      </div>

      {/* 安全门开启公告 */}
      {mode === 'human' && hud?.doorActive && (
        <div className="absolute left-1/2 -translate-x-1/2 top-12 pointer-events-none">
          <span
            className="rounded-md border border-teal-300/70 bg-teal-400/15 text-teal-100 px-4 py-1 text-sm font-mono font-bold animate-pulse"
            style={{ textShadow: '0 0 12px rgba(138,255,208,0.8)' }}
          >
            ◈ 安全门已开启 · 前往撤离！
          </span>
        </div>
      )}

      {/* 左上：退出 / 静音 */}
      <div className="absolute top-2 left-2 flex gap-2">
        <button
          onClick={onExit}
          className="rounded-lg bg-black/55 border border-white/15 text-white/80 px-3 py-1.5 text-sm backdrop-blur-sm active:bg-white/20"
        >
          ✕ 退出
        </button>
        <button
          onClick={toggleMute}
          className="rounded-lg bg-black/55 border border-white/15 text-white/80 px-3 py-1.5 text-sm backdrop-blur-sm active:bg-white/20"
        >
          {muted ? '🔇' : '🔊'}
        </button>
      </div>

      {/* 状态徽标 */}
      <div className="absolute left-1/2 -translate-x-1/2 top-[4.6rem] flex gap-2 pointer-events-none">
        {(hud?.stunT ?? 0) > 0 && (
          <span className="rounded-full bg-cyan-500/25 border border-cyan-400/60 text-cyan-200 px-3 py-0.5 text-xs animate-pulse">
            ⚡ 瘫痪中 {hud!.stunT.toFixed(1)}s
          </span>
        )}
        {(hud?.stealthT ?? 0) > 0 && (
          <span className="rounded-full bg-purple-500/25 border border-purple-400/60 text-purple-200 px-3 py-0.5 text-xs">
            隐身 {hud!.stealthT.toFixed(1)}s
          </span>
        )}
        {(hud?.speedT ?? 0) > 0 && (
          <span className="rounded-full bg-yellow-500/25 border border-yellow-400/60 text-yellow-200 px-3 py-0.5 text-xs">
            加速 {hud!.speedT.toFixed(1)}s
          </span>
        )}
      </div>

      {/* 人类模式血条 */}
      {mode === 'human' && (
        <div className="absolute bottom-28 left-1/2 -translate-x-1/2 w-60 pointer-events-none">
          <div className="h-3.5 rounded-full bg-black/60 border border-white/20 overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-150"
              style={{
                width: `${((hud?.hp ?? 100) / (hud?.maxHp ?? 100)) * 100}%`,
                background: (hud?.hp ?? 100) > 40 ? 'linear-gradient(90deg,#34d399,#4ade80)' : 'linear-gradient(90deg,#f87171,#ef4444)',
              }}
            />
          </div>
          <div className="text-center text-[11px] text-white/70 mt-0.5 font-mono">{Math.ceil(hud?.hp ?? 100)} / 100</div>
        </div>
      )}

      {/* 虚拟摇杆区 */}
      <div
        className="absolute left-0 bottom-0 w-[55%] h-[62%]"
        onPointerDown={onJoyDown}
        onPointerMove={onJoyMove}
        onPointerUp={onJoyUp}
        onPointerCancel={onJoyUp}
      >
        {j.active && (
          <>
            <div
              className="absolute rounded-full border-2 border-emerald-200/60 bg-emerald-300/10"
              style={{ width: 112, height: 112, left: j.ox - 56, top: j.oy - 56, boxShadow: '0 0 18px rgba(110,255,200,0.25), inset 0 0 14px rgba(110,255,200,0.12)' }}
            />
            <div
              className="absolute rounded-full bg-emerald-200/75 border border-emerald-100/90"
              style={{ width: 48, height: 48, left: j.ox - 24 + j.dx * 44, top: j.oy - 24 + j.dy * 44, boxShadow: '0 0 14px rgba(110,255,200,0.55)' }}
            />
          </>
        )}
        <div ref={joyBase} className="absolute left-10 bottom-24 w-28 h-28 rounded-full border border-emerald-300/25 bg-emerald-300/[0.05] pointer-events-none" />
      </div>

      {/* 右侧按钮 */}
      <div className="absolute right-4 bottom-8 flex flex-col items-center gap-4">
        {mode === 'human' && (
          <button
            onPointerDown={pressItem}
            className="w-16 h-16 rounded-full border-2 flex flex-col items-center justify-center backdrop-blur-sm active:scale-95 transition-transform"
            style={{
              borderColor: hud?.item ? ITEM_COLORS[hud.item] : 'rgba(255,255,255,0.2)',
              background: hud?.item ? `${ITEM_COLORS[hud.item]}22` : 'rgba(0,0,0,0.4)',
              boxShadow: hud?.item ? `0 0 16px ${ITEM_COLORS[hud.item]}66` : 'none',
            }}
          >
            {hud?.item ? (
              <>
                <span className="text-xl font-bold" style={{ color: ITEM_COLORS[hud.item] }}>{ITEM_GLYPH[hud.item]}</span>
                <span className="text-[9px] text-white/70 leading-none">{ITEM_NAMES[hud.item]}</span>
              </>
            ) : (
              <span className="text-white/30 text-xs">道具</span>
            )}
          </button>
        )}
        <button
          onPointerDown={pressDash}
          className="w-20 h-20 rounded-full border-2 border-sky-300/60 bg-sky-400/15 backdrop-blur-sm active:scale-95 transition-transform flex flex-col items-center justify-center relative overflow-hidden"
        >
          <div
            className="absolute inset-0"
            style={{ background: `conic-gradient(rgba(125,211,252,0.35) ${(hud?.dashFrac ?? 1) * 360}deg, transparent 0deg)` }}
          />
          <span className="text-2xl relative">💨</span>
          <span className="text-[10px] text-sky-200 relative">{mode === 'human' ? '冲刺' : '突进'}</span>
        </button>
      </div>

      {/* 桌面端提示 */}
      <div className="absolute bottom-2 left-1/2 -translate-x-1/2 text-white/35 text-xs pointer-events-none [@media(pointer:coarse)]:hidden">
        WASD/方向键 移动 · 空格 冲刺 · E 使用道具
      </div>
    </div>
  );
}
