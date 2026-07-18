import type { Rect, Vec, ZonePhase } from './types';

export const WORLD = 2600;

export const ZONE_PHASES: ZonePhase[] = [
  { radius: 1500, wait: 14, shrink: 16, dps: 4 },
  { radius: 1080, wait: 13, shrink: 14, dps: 6 },
  { radius: 740,  wait: 12, shrink: 12, dps: 9 },
  { radius: 480,  wait: 11, shrink: 11, dps: 13 },
  { radius: 280,  wait: 10, shrink: 10, dps: 18 },
  { radius: 130,  wait: 9,  shrink: 9,  dps: 26 },
];

// 人类模式各阶段无人机数量 / 速度
export const DRONE_COUNTS = [5, 7, 9, 12, 15, 18];
// 0 阶段 168（追击 ×1.02 ≈ 171.4，低于玩家 176，给新手窗口）；终局 233（×1.02 ≈ 237.7，与原终局压迫感一致）
export const DRONE_SPEED = (phase: number) => 168 + phase * 13;
export const DRONE_VISION = 310;
export const DRONE_FOV = 1.75;           // 视野锥总角（弧度，约100°）
export const DRONE_SENSE_RADIUS = 70;    // 近身感知半径（无视视野角）

// 恐慌气泡台词
export const BUBBLE_LINES = [
  '创业板杀人啦', '科创板杀人啦', '芯片股杀人啦', '白酒杀人啦', '医药杀人啦',
  '机器人杀人啦', '恒科杀人啦', '美光杀人啦', 'NVDA杀人啦', '光伏杀人啦',
  '半导体杀人啦', 'PCB杀人啦', '光模块杀人啦', '存储杀人啦',
];

export const HUMAN_SPEED = 172;
export const PLAYER_HUMAN_SPEED = 176;
export const PLAYER_DRONE_SPEED = 283; // 236 * 1.2（提速20%）
export const DRONE_MODE_HUMANS = 14;
export const HUMAN_MODE_AI = 13;
export const DRONE_MODE_TIME = 240;

// ---------- 随机数 ----------
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rand = (rng: () => number, min: number, max: number) => min + rng() * (max - min);
export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

// ---------- 地图生成 ----------
export function generateBuildings(seed: number): Rect[] {
  const rng = mulberry32(seed);
  const buildings: Rect[] = [];
  const block = 330, road = 92, pitch = block + road;
  const margin = (WORLD - (6 * block + 5 * road)) / 2;

  for (let bx = 0; bx < 6; bx++) {
    for (let by = 0; by < 6; by++) {
      const x0 = margin + bx * pitch;
      const y0 = margin + by * pitch;
      const r = rng();
      if (r < 0.22) continue; // 空地（停车场/广场）
      if (r < 0.55) {
        // 单栋大楼
        const pad = rand(rng, 10, 40);
        buildings.push({ x: x0 + pad, y: y0 + pad, w: block - pad * 2, h: block - pad * 2 });
      } else if (r < 0.8) {
        // 左右两栋
        const gap = rand(rng, 44, 70);
        const w = (block - gap) / 2;
        const pad = rand(rng, 8, 26);
        buildings.push({ x: x0 + pad, y: y0 + pad, w: w - pad, h: block - pad * 2 });
        buildings.push({ x: x0 + w + gap, y: y0 + pad, w: w - pad, h: block - pad * 2 });
      } else {
        // 上下两栋
        const gap = rand(rng, 44, 70);
        const h = (block - gap) / 2;
        const pad = rand(rng, 8, 26);
        buildings.push({ x: x0 + pad, y: y0 + pad, w: block - pad * 2, h: h - pad });
        buildings.push({ x: x0 + pad, y: y0 + h + gap, w: block - pad * 2, h: h - pad });
      }
    }
  }
  // 整体缩小 10%（保持中心不变）
  for (const b of buildings) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    b.w *= 0.9;
    b.h *= 0.9;
    b.x = cx - b.w / 2;
    b.y = cy - b.h / 2;
  }
  return buildings;
}

export function pointInRect(p: Vec, r: Rect, pad = 0): boolean {
  return p.x > r.x - pad && p.x < r.x + r.w + pad && p.y > r.y - pad && p.y < r.y + r.h + pad;
}

export function freePoint(rng: () => number, buildings: Rect[], pad = 26): Vec {
  for (let i = 0; i < 200; i++) {
    const p = { x: rand(rng, 60, WORLD - 60), y: rand(rng, 60, WORLD - 60) };
    if (!buildings.some(b => pointInRect(p, b, pad))) return p;
  }
  return { x: WORLD / 2, y: WORLD / 2 };
}

// ---------- 碰撞：圆 vs AABB 列表，返回修正后位置 ----------
export function collideCircle(p: Vec, radius: number, buildings: Rect[]): Vec {
  let x = p.x, y = p.y;
  for (const b of buildings) {
    const cx = Math.max(b.x, Math.min(x, b.x + b.w));
    const cy = Math.max(b.y, Math.min(y, b.y + b.h));
    const dx = x - cx, dy = y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < radius * radius) {
      if (d2 > 1e-6) {
        const d = Math.sqrt(d2);
        x = cx + (dx / d) * radius;
        y = cy + (dy / d) * radius;
      } else {
        // 圆心在矩形内：沿最小穿透轴推出
        const left = x - b.x, right = b.x + b.w - x;
        const top = y - b.y, bottom = b.y + b.h - y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) x = b.x - radius;
        else if (m === right) x = b.x + b.w + radius;
        else if (m === top) y = b.y - radius;
        else y = b.y + b.h + radius;
      }
    }
  }
  x = Math.max(radius, Math.min(WORLD - radius, x));
  y = Math.max(radius, Math.min(WORLD - radius, y));
  return { x, y };
}

// ---------- 视线：线段是否被建筑遮挡 ----------
function segIntersectsRect(a: Vec, b: Vec, r: Rect): boolean {
  // 快速排斥
  const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
  if (maxX < r.x || minX > r.x + r.w || maxY < r.y || minY > r.y + r.h) return false;
  // slab 法
  const dx = b.x - a.x, dy = b.y - a.y;
  let tmin = 0, tmax = 1;
  if (Math.abs(dx) < 1e-9) {
    if (a.x < r.x || a.x > r.x + r.w) return false;
  } else {
    let t1 = (r.x - a.x) / dx, t2 = (r.x + r.w - a.x) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  if (Math.abs(dy) < 1e-9) {
    if (a.y < r.y || a.y > r.y + r.h) return false;
  } else {
    let t1 = (r.y - a.y) / dy, t2 = (r.y + r.h - a.y) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

export function hasLOS(a: Vec, b: Vec, buildings: Rect[]): boolean {
  for (const r of buildings) {
    if (segIntersectsRect(a, b, r)) return false;
  }
  return true;
}

// 角度差（-π..π）
export function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// 射线检测：从 origin 沿 dir 到最近建筑的距离（不超过 maxDist）
export function raycastWalls(origin: Vec, dir: Vec, maxDist: number, buildings: Rect[]): number {
  let best = maxDist;
  for (const r of buildings) {
    let t0 = 0, t1 = best;
    if (Math.abs(dir.x) < 1e-9) {
      if (origin.x < r.x || origin.x > r.x + r.w) continue;
    } else {
      let ta = (r.x - origin.x) / dir.x;
      let tb = (r.x + r.w - origin.x) / dir.x;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) continue;
    }
    if (Math.abs(dir.y) < 1e-9) {
      if (origin.y < r.y || origin.y > r.y + r.h) continue;
    } else {
      let ta = (r.y - origin.y) / dir.y;
      let tb = (r.y + r.h - origin.y) / dir.y;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      if (t0 > t1) continue;
    }
    if (t0 > 0.5 && t0 < best) best = t0;
  }
  return best;
}
