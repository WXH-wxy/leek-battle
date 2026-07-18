import type { Engine } from './engine';
import type { Drone, Human, ItemType, Vec } from './types';
import { WORLD, DRONE_FOV, DRONE_VISION, raycastWalls } from './world';

// ============ 2.5D 斜轴测投影 ============
// 屏幕x = (x - y)，屏幕y = (x + y) * 0.5 - z
const ISO = 0.5;

export function project(x: number, y: number, z: number, out: Vec) {
  out.x = x - y;
  out.y = (x + y) * ISO - z;
}

// 屏幕方向 → 世界方向（输入映射，摇杆“上”= 屏幕上方）
export function screenToWorldDir(sx: number, sy: number, out: Vec) {
  out.x = sx / 2 + sy;
  out.y = sy - sx / 2;
  const m = Math.hypot(out.x, out.y);
  if (m > 1) { out.x /= m; out.y /= m; }
}

const GREEN = '#2bff9e';
const ITEM_COLORS: Record<ItemType, string> = {
  emp: '#4fd8ff', medkit: '#4dff88', speed: '#ffe066', stealth: '#c89bff',
};
const ITEM_GLYPH: Record<ItemType, string> = {
  emp: '函', medkit: '仓', speed: '杠', stealth: '潜',
};

// 行走动画缓存（渲染侧）：位置/相位 + 叶须拖尾倾斜（lx/ly 平滑值，tx/ty 目标值）
const walkCache = new Map<number, { x: number; y: number; p: number; lx: number; ly: number; tx: number; ty: number }>();
// 死神镰刀动画缓存（渲染侧，按实体 id）：挥砍相位 + 刃尖拖尾（固定长度环形缓冲）+ 砍下冲击
export const FX_TRAIL = 28;   // 加长拖尾：60fps 下 ≈0.47s，可拖过大半个挥砍轨迹
export interface ScytheFx {
  p: number; t: number;                // 挥砍相位 / 上次采样时间（逐帧累计，避免频率切换跳变）
  pts: { x: number; y: number }[];     // 刃尖拖尾（投影坐标，环形缓冲，长度 FX_TRAIL）
  head: number;                        // 环形缓冲写指针
  lastT: number;                       // 上次写入拖尾时间（跨局/久停后重置用）
  prevCos: number;                     // 上次 cos(phase)，检测砍下瞬间
  ix: number; iy: number; it: number;  // 冲击环位置与触发时间
}
export const scytheCache = new Map<number, ScytheFx>();

function buildingHeight(b: { x: number; y: number; w: number; h: number }): number {
  // 由坐标派生的确定性高度，城市天际线有起伏
  const v = Math.abs(Math.sin(b.x * 12.9898 + b.y * 78.233) * 43758.5453) % 1;
  const area = (b.w * b.h) / (300 * 300);
  return 46 + v * 42 + area * 26;
}

export function render(ctx: CanvasRenderingContext2D, g: Engine, w: number, h: number, time: number) {
  // ---- 相机：跟随玩家（投影空间） ----
  const focus = g.mode === 'human' ? g.humans[0].pos : g.playerDrone.pos;
  const cam: Vec = { x: 0, y: 0 };
  project(g.cam.x, g.cam.y, 0, cam);
  const shx = (Math.random() - 0.5) * g.shake * 2;
  const shy = (Math.random() - 0.5) * g.shake * 2;

  // 纯黑虚空
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2 - cam.x + shx, h / 2 - cam.y + shy);

  drawGround(ctx, g, focus, time);

  // ---- 无人机视野锥（地面层，被建筑裁剪） ----
  for (const d of g.drones) {
    if (d.alive) drawVisionCone(ctx, g, d, cam, w, h, time);
  }

  // ---- 深度排序绘制（painter：x+y 越大越靠前） ----
  type Drawable = { depth: number; draw: () => void };
  const drawables: Drawable[] = [];

  for (const b of g.buildings) {
    drawables.push({ depth: b.x + b.y + b.w + b.h, draw: () => drawBuilding(ctx, b, cam, w, h) });
  }
  for (const pk of g.pickups) {
    drawables.push({ depth: pk.pos.x + pk.pos.y, draw: () => drawPickup(ctx, pk, time) });
  }
  for (const c of g.corpses) {
    drawables.push({ depth: c.pos.x + c.pos.y - 0.5, draw: () => drawCorpse(ctx, c) });
  }
  for (const hm of g.humans) {
    if (!hm.alive) continue;
    drawables.push({ depth: hm.pos.x + hm.pos.y, draw: () => drawHuman(ctx, hm, time) });
  }
  for (const d of g.drones) {
    if (!d.alive) continue;
    drawables.push({ depth: d.pos.x + d.pos.y, draw: () => drawDroneHol(ctx, d.pos.x, d.pos.y, d.heading, d.rotor, d.stunT > 0, '#ff4d5e', time, false, d.state === 'chase', d.id) });
  }
  if (g.mode === 'drone') {
    const pd = g.playerDrone;
    drawables.push({
      depth: pd.pos.x + pd.pos.y + 0.5,
      draw: () => drawDroneHol(ctx, pd.pos.x, pd.pos.y, pd.heading, pd.rotor, g.playerDroneStun > 0, '#7dffce', time, true, false, -1),
    });
  }
  if (g.door) {
    const dp = g.door.pos;
    drawables.push({ depth: dp.x + dp.y, draw: () => drawDoor(ctx, dp, time) });
  }
  drawables.sort((a, b) => a.depth - b.depth);
  for (const d of drawables) d.draw();

  // 毒圈幕墙（前后两段包围实体）
  drawZoneWall(ctx, g, time);

  // 粒子（数据火花）
  drawParticles(ctx, g);

  ctx.restore();

  // ---- 远处雾化（屏幕径向渐变 ≈ 离玩家距离） ----
  const R = Math.max(w, h) * 0.72;
  const grad = ctx.createRadialGradient(w / 2, h / 2, R * 0.42, w / 2, h / 2, R);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 扫描线
  ctx.fillStyle = 'rgba(0,0,0,0.14)';
  for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1);

  drawDoorIndicator(ctx, g, w, h, cam, time);
  drawRadar(ctx, g, w, time);
}

// ============ 地面网格 ============
function drawGround(ctx: CanvasRenderingContext2D, g: Engine, focus: Vec, time: number) {
  const p: Vec = { x: 0, y: 0 };
  // 地板基色（极淡绿）
  const c1 = { x: 0, y: 0 }, c2 = { x: 0, y: 0 }, c3 = { x: 0, y: 0 }, c4 = { x: 0, y: 0 };
  project(0, 0, 0, c1); project(WORLD, 0, 0, c2); project(WORLD, WORLD, 0, c3); project(0, WORLD, 0, c4);
  ctx.beginPath();
  ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y); ctx.lineTo(c3.x, c3.y); ctx.lineTo(c4.x, c4.y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,255,150,0.028)';
  ctx.fill();

  // 细网格（按离玩家距离衰减亮度 → 全息雾化）
  const step = 65;
  for (let x = 0; x <= WORLD; x += step) {
    const a = Math.max(0.04, Math.min(0.34, 0.42 - Math.abs(x - focus.x) / 2400));
    line2(ctx, x, 0, x, WORLD, `rgba(43,255,158,${a})`, 1);
  }
  for (let y = 0; y <= WORLD; y += step) {
    const a = Math.max(0.04, Math.min(0.34, 0.42 - Math.abs(y - focus.y) / 2400));
    line2(ctx, 0, y, WORLD, y, `rgba(43,255,158,${a})`, 1);
  }
  // 主坐标线（更亮）
  for (let x = 0; x <= WORLD; x += step * 4) {
    line2(ctx, x, 0, x, WORLD, 'rgba(43,255,158,0.35)', 1.5);
  }
  for (let y = 0; y <= WORLD; y += step * 4) {
    line2(ctx, 0, y, WORLD, y, 'rgba(43,255,158,0.35)', 1.5);
  }
  // 世界边界
  ctx.save();
  ctx.shadowColor = GREEN;
  ctx.shadowBlur = 10;
  ctx.strokeStyle = 'rgba(43,255,158,0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y); ctx.lineTo(c3.x, c3.y); ctx.lineTo(c4.x, c4.y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();

  // 边界外 = 虚空：世界菱形外压暗
  ctx.beginPath();
  ctx.rect(-4000, -4000, 8000, 8000);
  ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y); ctx.lineTo(c3.x, c3.y); ctx.lineTo(c4.x, c4.y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fill('evenodd');

  // 毒圈外区域压暗（投影椭圆）
  const z = g.zone;
  const zc: Vec = { x: 0, y: 0 };
  project(z.center.x, z.center.y, 0, zc);
  const rx = z.radius * Math.SQRT2, ry = z.radius / Math.SQRT2;
  ctx.beginPath();
  ctx.rect(-4000, -4000, 8000, 8000);
  ctx.ellipse(zc.x, zc.y, rx, ry, 0, 0, Math.PI * 2, true);
  ctx.fillStyle = 'rgba(20,14,0,0.55)';
  ctx.fill('evenodd');

  // 玩家脚下光环
  const pp: Vec = { x: 0, y: 0 };
  project(focus.x, focus.y, 0, pp);
  ctx.save();
  ctx.strokeStyle = `rgba(125,255,206,${0.35 + Math.sin(time * 4) * 0.12})`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(pp.x, pp.y, 16, 8, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  void p;
}

// ============ 视野锥（MGS 雷达扇形，射线裁剪遮挡） ============
function drawVisionCone(ctx: CanvasRenderingContext2D, g: Engine, d: Drone, cam: Vec, w: number, h: number, time: number) {
  if (d.stunT > 0) return; // 瘫痪时传感系统离线
  const o: Vec = { x: 0, y: 0 };
  project(d.pos.x, d.pos.y, 2, o);
  // 视锥剔除
  if (o.x < cam.x - w / 2 - 500 || o.x > cam.x + w / 2 + 500 || o.y < cam.y - h / 2 - 500 || o.y > cam.y + h / 2 + 500) return;

  const half = DRONE_FOV / 2;
  const RAYS = 26;
  const chasing = d.state === 'chase';
  const pts: Vec[] = [];
  for (let i = 0; i <= RAYS; i++) {
    const a = d.heading - half + (i / RAYS) * DRONE_FOV;
    const dir = { x: Math.cos(a), y: Math.sin(a) };
    const len = raycastWalls(d.pos, dir, DRONE_VISION, g.buildings);
    const p: Vec = { x: 0, y: 0 };
    project(d.pos.x + dir.x * len, d.pos.y + dir.y * len, 2, p);
    pts.push(p);
  }

  const alert = 0.5 + 0.5 * Math.sin(time * 6);
  const fillA = chasing ? 0.10 + alert * 0.05 : 0.055;
  const edgeA = chasing ? 0.75 : 0.38;

  // 扇形填充
  ctx.beginPath();
  ctx.moveTo(o.x, o.y);
  for (const p of pts) ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.fillStyle = `rgba(255,77,94,${fillA})`;
  ctx.fill();

  // 弧缘 + 两条边界射线（更亮）
  ctx.save();
  ctx.strokeStyle = `rgba(255,90,120,${edgeA})`;
  ctx.lineWidth = chasing ? 1.8 : 1.2;
  if (chasing) { ctx.shadowColor = '#ff4d5e'; ctx.shadowBlur = 8; }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  line(ctx, o.x, o.y, pts[0].x, pts[0].y, `rgba(255,90,120,${edgeA})`, 1.2);
  line(ctx, o.x, o.y, pts[pts.length - 1].x, pts[pts.length - 1].y, `rgba(255,90,120,${edgeA})`, 1.2);
  // 中心视线（虚线）
  ctx.setLineDash([4, 5]);
  const mid = pts[Math.floor(pts.length / 2)];
  line(ctx, o.x, o.y, mid.x, mid.y, `rgba(255,150,165,${chasing ? 0.5 : 0.25})`, 1);
  ctx.setLineDash([]);
  ctx.restore();
}

// ============ 建筑：线框盒子 ============
function drawBuilding(ctx: CanvasRenderingContext2D, b: { x: number; y: number; w: number; h: number }, cam: Vec, w: number, h: number) {
  const bh = buildingHeight(b);
  const base: Vec[] = [];
  const top: Vec[] = [];
  const corners: [number, number][] = [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];
  for (const [cx, cy] of corners) {
    const p1: Vec = { x: 0, y: 0 }, p2: Vec = { x: 0, y: 0 };
    project(cx, cy, 0, p1); project(cx, cy, bh, p2);
    base.push(p1); top.push(p2);
  }
  // 视锥剔除（近似）
  const cx = (base[0].x + base[2].x) / 2, cy = (top[0].y + base[2].y) / 2;
  if (cx < cam.x - w / 2 - 500 || cx > cam.x + w / 2 + 500 || cy < cam.y - h / 2 - 500 || cy > cam.y + h / 2 + 500) return;

  // 顶面微填充（半透明全息玻璃感）
  ctx.beginPath();
  ctx.moveTo(top[0].x, top[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(top[i].x, top[i].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(43,255,158,0.09)';
  ctx.fill();

  // 垂直棱线
  for (let i = 0; i < 4; i++) {
    line(ctx, base[i].x, base[i].y, top[i].x, top[i].y, 'rgba(60,255,170,0.62)', 1.4);
  }
  // 底面轮廓
  path(ctx, base, 'rgba(43,255,158,0.5)', 1.2);
  // 顶面轮廓（最亮，带辉光）
  ctx.save();
  ctx.shadowColor = GREEN;
  ctx.shadowBlur = 10;
  path(ctx, top, 'rgba(150,255,205,1)', 2);
  ctx.restore();
  // 屋顶对角线（全息细节）
  line(ctx, top[0].x, top[0].y, top[2].x, top[2].y, 'rgba(43,255,158,0.38)', 1);
  line(ctx, top[1].x, top[1].y, top[3].x, top[3].y, 'rgba(43,255,158,0.38)', 1);
}

// ============ 倒地尸体（绿色液体 + 躺平小人） ============
function drawCorpse(ctx: CanvasRenderingContext2D, c: { pos: Vec; heading: number; life: number; maxLife: number; seed: number }) {
  const p: Vec = { x: 0, y: 0 };
  project(c.pos.x, c.pos.y, 1, p);
  const age = c.maxLife - c.life;
  const fade = Math.min(1, c.life / 2.5);      // 末尾淡出
  const grow = Math.min(1, age / 1.1);          // 液体扩散
  if (fade <= 0) return;

  ctx.save();
  // 绿色液体池（多块椭圆）
  const pools: [number, number, number, number][] = [
    [0, 0, 26, 12], [11, 4, 16, 8], [-12, -3, 15, 7], [6, -7, 11, 5], [-6, 6, 12, 6],
  ];
  for (let i = 0; i < pools.length; i++) {
    const [ox, oy, rx, ry] = pools[i];
    const wobble = 1 + Math.sin(c.seed * 10 + i * 2.1) * 0.12;
    ctx.fillStyle = `rgba(24,220,110,${(0.34 - i * 0.03) * fade})`;
    ctx.beginPath();
    ctx.ellipse(p.x + ox * grow, p.y + oy * grow, rx * grow * wobble, ry * grow * wobble, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 液体高光边缘
  ctx.strokeStyle = `rgba(120,255,180,${0.35 * fade})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(p.x, p.y, 26 * grow, 12 * grow, 0, 0, Math.PI * 2);
  ctx.stroke();

  // 被割倒的韭菜（沿朝向躺平）
  const hx = Math.cos(c.heading), hy = Math.sin(c.heading);
  const ang = Math.atan2((hx + hy) * 0.5, hx - hy);
  ctx.translate(p.x, p.y);
  ctx.rotate(ang);
  ctx.globalAlpha = 0.8 * fade;
  const color = '#6ee87e';
  ctx.lineCap = 'round';
  // 茎秆（躺平，断口处更亮）
  line(ctx, -13, 0, 6, 0, color, 2.4);
  line(ctx, 6, 0, 9, 0, '#d8ffe8', 2.4);
  // 叶片（散开的 4 片）
  line(ctx, -13, 0, -20, -4.5, color, 1.7);
  line(ctx, -13, 0, -21, 1.5, color, 1.7);
  line(ctx, -13, 0, -19, 5.5, color, 1.7);
  line(ctx, -13, 0, -16, -7, color, 1.4);
  // 球茎（白色根部）
  ctx.fillStyle = '#e8f5e9';
  ctx.beginPath();
  ctx.ellipse(11, 0, 3, 2.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ============ 小人（线框全息士兵） ============
function drawHuman(ctx: CanvasRenderingContext2D, hm: Human, time: number) {
  const feet: Vec = { x: 0, y: 0 };
  project(hm.pos.x, hm.pos.y, 0, feet);

  // 行走相位 + 叶须拖尾倾斜
  let wc = walkCache.get(hm.id);
  if (!wc) { wc = { x: hm.pos.x, y: hm.pos.y, p: 0, lx: 0, ly: 0, tx: 0, ty: 0 }; walkCache.set(hm.id, wc); }
  const mvx = hm.pos.x - wc.x, mvy = hm.pos.y - wc.y;
  const moved = Math.hypot(mvx, mvy);
  wc.p += moved * 0.16;
  const moving = moved > 0.25;
  wc.x = hm.pos.x; wc.y = hm.pos.y;
  // 移动方向（屏幕空间）→ 叶须朝反方向拖尾，幅度随速度增大；停步后目标快速回零
  if (moved > 0.05) {
    const sx = mvx - mvy, sy = (mvx + mvy) * 0.5;
    const sl = Math.hypot(sx, sy) || 1;
    const k = Math.min(1, moved / 3.2);
    wc.tx = (-sx / sl) * k * 7;
    wc.ty = (-sy / sl) * k * 2.5;
  } else {
    wc.tx *= 0.82; wc.ty *= 0.82;
  }
  wc.lx += (wc.tx - wc.lx) * 0.15;
  wc.ly += (wc.ty - wc.ly) * 0.15;

  const color = hm.hurtT > 0 ? '#ffffff' : (hm.isPlayer ? '#a8ffd8' : '#6ee87e');
  const alpha = hm.stealthT > 0 ? 0.28 : 1;

  // 地面投影
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.ellipse(feet.x, feet.y, 9, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // ---- 韭菜形象 ----
  const hx = Math.cos(hm.heading), hy = Math.sin(hm.heading);
  const face = hx - hy >= 0 ? 1 : -1;
  const bob = moving ? Math.abs(Math.sin(wc.p)) * 1.1 : Math.sin(time * 2 + hm.id) * 0.5;
  const speedK = Math.min(1, moved / 3.2);
  const idle = Math.sin(time * 2.6 + hm.id * 1.7) * 1.2;              // 静止自然微摆
  const osc = moving ? Math.sin(wc.p * 2) * (1.2 + speedK * 2.8) : 0; // 行走晃动，随速度加大
  const topX = feet.x + face * 2 + (wc.lx + idle) * 0.4;
  // 身体（茎干）高度 ×0.7：茎顶锚点 -20 → -14
  const topY = feet.y - 14 + bob * 0.5;

  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = hm.isPlayer ? 8 : 5;

  // 球茎（白色根部）
  ctx.fillStyle = hm.hurtT > 0 ? '#ffffff' : '#e8f5e9';
  ctx.beginPath();
  ctx.ellipse(feet.x, feet.y - 2, 3.2, 2.3, 0, 0, Math.PI * 2);
  ctx.fill();
  // 茎（渐细双线）
  line(ctx, feet.x - 1.6, feet.y - 3, topX - 1.1, topY, color, 1.8);
  line(ctx, feet.x + 1.6, feet.y - 3, topX + 1.1, topY, color, 1.8);
  // 叶片（5 片，再加长 ~24%，弯曲外展 + 拖尾摇摆，外侧叶片摆幅更大）
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  for (let i = -2; i <= 2; i++) {
    const len = 21 - Math.abs(i) * 2.7;
    const wgt = 1 + Math.abs(i) * 0.3;
    const sw = (wc.lx + idle + osc) * wgt;
    const tipX = topX + i * 3.4 + sw;
    const tipY = topY - len + wc.ly * wgt * 0.6 + Math.abs(sw) * 0.12;
    const ctrlX = topX + i * 1.6 + sw * 0.35;
    const ctrlY = topY - len * 0.45;
    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    ctx.stroke();
  }
  ctx.shadowBlur = 0;

  // 血条（身体缩短+叶须加长后，叶尖最高约 feet.y-35，血条保持在其上方）
  if (hm.hp < hm.maxHp && hm.stealthT <= 0) {
    ctx.globalAlpha = 1;
    const bw = 24;
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(feet.x - bw / 2, feet.y - 44, bw, 3.5);
    ctx.fillStyle = hm.isPlayer ? '#4dff88' : '#ff8a5c';
    ctx.fillRect(feet.x - bw / 2, feet.y - 44, bw * Math.max(0, hm.hp / hm.maxHp), 3.5);
  }

  // 恐慌气泡
  if (hm.bubbleT > 0) {
    const a = Math.min(1, hm.bubbleT / 0.25);
    ctx.globalAlpha = a;
    ctx.font = 'bold 11px sans-serif';
    const tw = ctx.measureText(hm.bubbleText).width;
    const bw2 = tw + 16, bh = 19;
    const bx = feet.x, by = feet.y - 54;
    // 尾巴
    ctx.fillStyle = 'rgba(255,255,255,0.93)';
    ctx.beginPath();
    ctx.moveTo(bx - 4, by - 1);
    ctx.lineTo(bx + 4, by - 1);
    ctx.lineTo(bx, by + 7);
    ctx.closePath();
    ctx.fill();
    // 泡泡
    roundRect(ctx, bx - bw2 / 2, by - bh, bw2, bh, 7);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 1;
    roundRect(ctx, bx - bw2 / 2, by - bh, bw2, bh, 7);
    ctx.stroke();
    // 文字
    ctx.fillStyle = '#111';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(hm.bubbleText, bx, by - bh / 2 + 0.5);
  }
  ctx.restore();
}

// ============ 悬浮赛博战镰（长杆双矛头 + 深色刃座 + 大弯月主刃 + 角状副刃 + 挥砍特效，无机体） ============
// 导出供离线预览/冒烟测试直接使用；游戏内仅由 render() 调用
export function drawDroneHol(
  ctx: CanvasRenderingContext2D, x: number, y: number, heading: number,
  rotor: number, stunned: boolean, color: string, time: number, isPlayer: boolean,
  chasing: boolean, uid: number,
) {
  const hover = 30 + Math.sin(time * 2.4 + x * 0.01) * 3;
  const feet: Vec = { x: 0, y: 0 };
  project(x, y, 0, feet);

  const c = stunned ? '#4fd8ff' : color;
  ctx.save();

  // 地面投影（帮助判断位置）
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.ellipse(feet.x, feet.y, 10, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // ---- 挥砍运动学：航向竖直面内 举起(后拉)→劈下(刃尖扫地)→回拉 ----
  let sc = scytheCache.get(uid);
  if (!sc) {
    sc = { p: rotor, t: time, pts: [], head: 0, lastT: time, prevCos: 1, ix: 0, iy: 0, it: -10 };
    for (let i = 0; i < FX_TRAIL; i++) sc.pts.push({ x: 0, y: 0 });
    scytheCache.set(uid, sc);
  }
  const dtF = Math.min(0.1, Math.max(0, time - sc.t));
  sc.t = time;
  // 巡逻一轮 ≈0.55s；追击 ≈0.38s 且摆幅更激进；瘫痪时停挥低垂
  const om = chasing ? 16.5 : 11.4;
  if (!stunned) sc.p += om * dtF;
  const amp = chasing ? 1.2 : 1.05;
  const hx = Math.cos(heading), hy = Math.sin(heading);
  // 挥角（自水平前向，向下为正）：-0.75 扬起后拉 ↔ +1.35 劈下至地面
  const th = stunned ? 1.5 + Math.sin(time * 16 + uid) * 0.04 : 0.3 + amp * Math.sin(sc.p);
  const cosT = Math.cos(th), sinT = Math.sin(th);
  // 劈砍半程握把整体前冲，增强发力感
  const lurch = stunned ? 0 : 3.5 * Math.max(0, Math.sin(sc.p));
  const gx = x + hx * lurch, gy = y + hy * lurch, gz = hover;
  const LEN = 46, GRIP = 0.38;   // 全长 / 握把位置（自柄尾起）
  // 柄尾 / 刃端世界坐标（挥砍平面 = 航向竖直面）
  const bx = gx - hx * cosT * LEN * GRIP, by = gy - hy * cosT * LEN * GRIP;
  const bz = gz + sinT * LEN * GRIP;
  const ex = gx + hx * cosT * LEN * (1 - GRIP), ey = gy + hy * cosT * LEN * (1 - GRIP);
  const ez = Math.max(1.5, gz - sinT * LEN * (1 - GRIP));
  const bScr: Vec = { x: 0, y: 0 }, gScr: Vec = { x: 0, y: 0 }, eScr: Vec = { x: 0, y: 0 };
  project(bx, by, bz, bScr);
  project(gx, gy, gz, gScr);
  project(ex, ey, ez, eScr);

  // 柄轴屏幕向量：刃旋转角 / 镜像 / 主刃刃腹（局部 -8.1,-19.8m，挥砍半径最大处）屏幕位置（拖尾采样点）
  const dx = eScr.x - bScr.x, dy = eScr.y - bScr.y;
  const pl = Math.hypot(dx, dy) || 1;
  const nx = -dy / pl, ny = dx / pl;                 // 柄的法线方向
  const ang = Math.atan2(dy, dx);
  const m = Math.cos(ang) >= 0 ? 1 : -1;             // 镜像：保证刃组件始终处于柄的上侧
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const tipLX = -9, tipLY = -22.5 * m;
  const tipX = eScr.x + tipLX * ca - tipLY * sa;
  const tipY = eScr.y + tipLX * sa + tipLY * ca;

  // 垂直光束（握把 → 地面）
  ctx.setLineDash([3, 4]);
  line(ctx, feet.x, feet.y, gScr.x, gScr.y, stunned ? 'rgba(79,216,255,0.4)' : 'rgba(120,255,190,0.18)', 1);
  ctx.setLineDash([]);

  // ---- 刀光残影：刃尖拖尾（环形缓冲存投影坐标，加长渐隐弧，砍下瞬间最亮） ----
  const chopGlow = stunned ? 0 : Math.max(0, Math.sin(sc.p));
  if (time - sc.lastT > 0.3) {
    for (const q of sc.pts) { q.x = tipX; q.y = tipY; }
    sc.head = 0;
  } else {
    sc.pts[sc.head].x = tipX; sc.pts[sc.head].y = tipY;
    sc.head = (sc.head + 1) % FX_TRAIL;
  }
  sc.lastT = time;
  const boost = (chasing ? 1.3 : 1) * (0.3 + 0.7 * chopGlow);
  for (let k = 1; k < FX_TRAIL; k++) {
    const a0 = sc.pts[(sc.head + k - 1) % FX_TRAIL], a1 = sc.pts[(sc.head + k) % FX_TRAIL];
    if (a0.x === a1.x && a0.y === a1.y) continue;
    const f = k / (FX_TRAIL - 1);
    ctx.globalAlpha = Math.pow(f, 1.5) * 0.55 * boost;
    line(ctx, a0.x, a0.y, a1.x, a1.y, c, 0.7 + f * 2.4);
  }
  ctx.globalAlpha = 1;

  // ---- 砍下命中感：相位越过 π/2（劈到最低点）触发地面冲击环 + 火花 ----
  const cosNow = Math.cos(sc.p);
  if (!stunned && sc.prevCos > 0 && cosNow <= 0) {
    sc.ix = ex + hx * 12; sc.iy = ey + hy * 12; sc.it = time;
  }
  sc.prevCos = cosNow;
  const ia = time - sc.it;
  if (ia < 0.5) {
    const ip: Vec = { x: 0, y: 0 };
    project(sc.ix, sc.iy, 1, ip);
    const rr = 5 + ia * 130;
    const al = (1 - ia / 0.5) * (chasing ? 0.9 : 0.65);
    ctx.globalAlpha = al;
    ctx.strokeStyle = c;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(ip.x, ip.y, rr, rr * 0.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = al * 0.6;
    ctx.beginPath();
    ctx.ellipse(ip.x, ip.y, rr * 0.55, rr * 0.55 * 0.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    const sf = 1 - ia / 0.5;
    line(ctx, ip.x, ip.y, ip.x, ip.y - 18 * sf, '#ffffff', 1.6);
    line(ctx, ip.x, ip.y, ip.x - 8 * sf, ip.y - 10 * sf, c, 1.2);
    line(ctx, ip.x, ip.y, ip.x + 8 * sf, ip.y - 10 * sf, c, 1.2);
    ctx.globalAlpha = 1;
  }

  // ---- 黑钢长柄（近黑实体 + 暗描边 + 刻线 + 分节装甲环 + 螺丝） ----
  ctx.lineCap = 'round';
  ctx.shadowBlur = 0;
  line(ctx, bScr.x, bScr.y, eScr.x, eScr.y, '#030508', 5.4);            // 暗描边
  line(ctx, bScr.x, bScr.y, eScr.x, eScr.y, '#10151d', 3.4);            // 深色实体柄
  line(ctx, bScr.x, bScr.y, eScr.x, eScr.y, 'rgba(66,80,100,0.95)', 1.1); // 顶部结构高光
  // 刻线（沿柄两条细线）
  line(ctx, bScr.x + nx * 0.9, bScr.y + ny * 0.9, eScr.x + nx * 0.9, eScr.y + ny * 0.9, 'rgba(70,82,100,0.55)', 0.6);
  line(ctx, bScr.x - nx * 0.9, bScr.y - ny * 0.9, eScr.x - nx * 0.9, eScr.y - ny * 0.9, 'rgba(70,82,100,0.55)', 0.6);
  // 分节装甲环
  for (const t of [0.18, 0.4, 0.62, 0.84]) {
    const px = bScr.x + dx * t, py = bScr.y + dy * t;
    line(ctx, px - nx * 2.7, py - ny * 2.7, px + nx * 2.7, py + ny * 2.7, '#37434f', 1.8);
  }
  // 装甲节上的螺丝钉
  ctx.fillStyle = '#4a5665';
  for (const t of [0.29, 0.51, 0.73]) {
    ctx.beginPath();
    ctx.arc(bScr.x + dx * t, bScr.y + dy * t, 0.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- 握把悬浮能量环 + 核心 ----
  ctx.strokeStyle = c;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(gScr.x, gScr.y, 5.5, 3, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.55 + 0.45 * Math.sin(time * 6 + uid);
  ctx.fillStyle = c;
  ctx.beginPath();
  ctx.arc(gScr.x, gScr.y, 1.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  // ---- 长杆双刃组件（屏幕杆系绘制，剪影全程可读：长矛尖 + 短矛头 + 深色刃座 + 大弯月主刃 + 角状副刃） ----
  ctx.save();
  ctx.translate(eScr.x, eScr.y);
  ctx.rotate(ang);
  ctx.lineJoin = 'miter';
  // 设计坐标：u 沿杆向柄尾、v 垂直杆向主刃侧；局部映射 lx=X(u)、ly=Y(v)，刃组件随杆刚体旋转
  const BS = 0.9;                     // 刃组件整体缩放（控制游戏内剪影占比）
  const X = (u: number) => -u * BS;
  const Y = (v: number) => -m * v * BS;

  // 能量矛尖（暗芯 + 霓虹描边 + 白热中线）：x0 根部、dir 方向、len 长度、hw 半宽
  const spike = (x0: number, dir: number, len: number, hw: number) => {
    ctx.beginPath();
    ctx.moveTo(x0, -hw * 0.25 * m);
    ctx.lineTo(x0 + dir * len * 0.55, -hw * m);
    ctx.lineTo(x0 + dir * len, 0);
    ctx.lineTo(x0 + dir * len * 0.55, hw * m);
    ctx.lineTo(x0, hw * 0.25 * m);
    ctx.closePath();
    ctx.fillStyle = 'rgba(8,10,22,0.85)';
    ctx.fill();
    ctx.strokeStyle = c;
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.18;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.globalAlpha = 0.5;
    line(ctx, x0 + dir, 0, x0 + dir * (len - 2.5), 0, '#ffffff', 0.9);
    ctx.globalAlpha = 1;
  };
  spike(-pl + 1, -1, 14, 2.6);   // 顶端长矛尖（柄尾端，修长）
  spike(5, 1, 8, 1.7);           // 底端短矛头（刃座下方）

  // 深色刃座（近黑深蓝板 + 霓虹包边 + 发光铆钉）
  ctx.beginPath();
  ctx.moveTo(-12, -2.2 * m);
  ctx.lineTo(-5, -6.2 * m);
  ctx.lineTo(3.5, -5.6 * m);
  ctx.lineTo(7.5, 0);
  ctx.lineTo(3.5, 5.6 * m);
  ctx.lineTo(-5, 6.2 * m);
  ctx.lineTo(-12, 2.2 * m);
  ctx.closePath();
  ctx.fillStyle = 'rgba(10,8,22,0.85)';
  ctx.fill();
  ctx.strokeStyle = c;
  ctx.lineWidth = 4;
  ctx.globalAlpha = 0.18;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // 大弯月主刃（自刃座大幅横扫，弧度修长优雅，刃尖在外缘收细上翘，尖端正对杆高一半以上）
  ctx.beginPath();
  ctx.moveTo(X(-3), Y(5));
  ctx.quadraticCurveTo(X(2), Y(20), X(10), Y(25));       // 外凸脊线：横扫而出
  ctx.quadraticCurveTo(X(18), Y(26), X(23), Y(20));      // 外缘收细上翘至刃尖（保持外半径，不内折）
  ctx.quadraticCurveTo(X(17), Y(18), X(9), Y(17));       // 内凹刃口弧线收回
  ctx.quadraticCurveTo(X(1), Y(12), X(-1), Y(1));
  ctx.closePath();
  ctx.fillStyle = 'rgba(8,10,22,0.62)';                  // 深色半透明刃体
  ctx.fill();
  ctx.strokeStyle = c;
  ctx.lineWidth = 7;
  ctx.globalAlpha = 0.15;                                // 外层淡光晕
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 2.2;                                   // 主亮霓虹描边
  ctx.stroke();
  // 白热刃口（外凸脊线上的亮线）
  ctx.beginPath();
  ctx.moveTo(X(-3), Y(5));
  ctx.quadraticCurveTo(X(2), Y(20), X(10), Y(25));
  ctx.quadraticCurveTo(X(18), Y(26), X(23), Y(20));
  ctx.globalAlpha = 0.6;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  // 能量纹路（刃座 → 刃尖的细亮线）
  ctx.beginPath();
  ctx.moveTo(X(0), Y(4));
  ctx.quadraticCurveTo(X(8), Y(18), X(19), Y(19));
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = c;
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(X(1), Y(7));
  ctx.quadraticCurveTo(X(6), Y(14), X(12), Y(16));
  ctx.globalAlpha = 0.3;
  ctx.stroke();
  ctx.globalAlpha = 1;
  // 刃尖高光
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(X(23), Y(20), 1.6, 0, Math.PI * 2);
  ctx.fill();

  // 角状副刃（刃座另一侧向上弯的角刃，不对称双刃剪影）
  ctx.beginPath();
  ctx.moveTo(X(0), Y(-3));
  ctx.quadraticCurveTo(X(4), Y(-13), X(13), Y(-14));     // 外弯角尖
  ctx.quadraticCurveTo(X(9), Y(-7), X(2), Y(-1));
  ctx.closePath();
  ctx.fillStyle = 'rgba(8,10,22,0.62)';
  ctx.fill();
  ctx.strokeStyle = c;
  ctx.lineWidth = 5;
  ctx.globalAlpha = 0.15;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(X(0), Y(-3));
  ctx.quadraticCurveTo(X(4), Y(-13), X(13), Y(-14));
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.9;
  ctx.stroke();
  ctx.globalAlpha = 1;

  // 刃座发光铆钉（能量节点）
  ctx.fillStyle = c;
  for (const [rx, ry] of [[-9, 0], [-3.5, -3], [-3.5, 3]] as const) {
    ctx.beginPath();
    ctx.arc(rx, ry * m, 1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 玩家标记
  if (isPlayer) {
    ctx.globalAlpha = 0.6 + Math.sin(time * 5) * 0.2;
    ctx.strokeStyle = c;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(gScr.x, gScr.y, 20, 11, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  // 瘫痪电弧
  if (stunned) {
    ctx.save();
    ctx.globalAlpha = 0.5 + Math.sin(time * 16) * 0.3;
    ctx.strokeStyle = '#4fd8ff';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(gScr.x, gScr.y, 20, 12, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

// ============ 道具：悬浮全息菱形 ============
function drawPickup(ctx: CanvasRenderingContext2D, pk: { pos: Vec; type: ItemType; bob: number }, time: number) {
  const base: Vec = { x: 0, y: 0 };
  const fl: Vec = { x: 0, y: 0 };
  const float = 12 + Math.sin(time * 2.6 + pk.bob) * 4;
  project(pk.pos.x, pk.pos.y, 0, base);
  project(pk.pos.x, pk.pos.y, float, fl);
  const c = ITEM_COLORS[pk.type];

  ctx.save();
  // 地面光圈
  ctx.strokeStyle = c;
  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.ellipse(base.x, base.y, 9, 4.5, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  // 旋转菱形
  ctx.translate(fl.x, fl.y);
  ctx.rotate(time * 1.8 + pk.bob);
  ctx.shadowColor = c;
  ctx.shadowBlur = 10;
  ctx.strokeStyle = c;
  ctx.lineWidth = 1.6;
  ctx.strokeRect(-6.5, -6.5, 13, 13);
  ctx.rotate(-(time * 1.8 + pk.bob));
  ctx.shadowBlur = 0;
  ctx.fillStyle = c;
  ctx.font = 'bold 10px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ITEM_GLYPH[pk.type], 0, 0.5);
  ctx.restore();
}

// ============ 安全门（高亮闪光撤离点） ============
const DOOR_COLOR = '#8affd0';

function drawDoor(ctx: CanvasRenderingContext2D, pos: Vec, time: number) {
  const base: Vec = { x: 0, y: 0 };
  project(pos.x, pos.y, 0, base);
  const pulse = 0.55 + 0.45 * Math.sin(time * 5.5);

  ctx.save();
  // 三层地面光环（脉动扩散）
  for (let i = 0; i < 3; i++) {
    const rr = 40 + i * 22 + Math.sin(time * 3.2 - i * 1.2) * 8;
    ctx.globalAlpha = (0.6 - i * 0.18) * pulse;
    ctx.strokeStyle = DOOR_COLOR;
    ctx.lineWidth = 2.6 - i * 0.6;
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rr, rr * 0.5, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 门柱（世界 x 方向偏移 ±26，尺寸翻倍）
  const pl: Vec = { x: 0, y: 0 }, pr: Vec = { x: 0, y: 0 };
  const plTop: Vec = { x: 0, y: 0 }, prTop: Vec = { x: 0, y: 0 };
  const H = 108;
  project(pos.x - 26, pos.y, 0, pl); project(pos.x + 26, pos.y, 0, pr);
  project(pos.x - 26, pos.y, H, plTop); project(pos.x + 26, pos.y, H, prTop);
  ctx.shadowColor = DOOR_COLOR;
  ctx.shadowBlur = 20 * pulse;
  ctx.strokeStyle = DOOR_COLOR;
  line(ctx, pl.x, pl.y, plTop.x, plTop.y, DOOR_COLOR, 4);
  line(ctx, pr.x, pr.y, prTop.x, prTop.y, DOOR_COLOR, 4);
  // 门楣
  line(ctx, plTop.x, plTop.y, prTop.x, prTop.y, DOOR_COLOR, 4);
  // 门楣顶部装饰线（双层）
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.5 * pulse;
  line(ctx, plTop.x, plTop.y - 7, prTop.x, prTop.y - 7, DOOR_COLOR, 1.6);
  ctx.globalAlpha = 1;
  // 门内光幕（5 条半透明竖线闪烁）
  for (let i = 1; i <= 5; i++) {
    const k = i / 6;
    ctx.globalAlpha = 0.3 + 0.4 * (0.5 + 0.5 * Math.sin(time * 7 + i * 1.7));
    line(ctx, pl.x + (pr.x - pl.x) * k, pl.y + (pr.y - pl.y) * k,
      plTop.x + (prTop.x - plTop.x) * k, plTop.y + (prTop.y - plTop.y) * k, DOOR_COLOR, 1.8);
  }
  ctx.globalAlpha = 1;

  // 环绕火星（4 颗绕行光点）
  for (let i = 0; i < 4; i++) {
    const a = time * 1.6 + (i * Math.PI) / 2;
    const ox = Math.cos(a) * 38;
    const oy = Math.sin(a) * 19;
    const oz = 20 + Math.sin(time * 2.2 + i * 1.3) * 26 + 40;
    ctx.globalAlpha = 0.5 + 0.5 * Math.sin(time * 5 + i);
    ctx.fillStyle = i % 2 === 0 ? DOOR_COLOR : '#eafff5';
    ctx.beginPath();
    ctx.arc(base.x + ox, base.y + oy - oz, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 中部旋转虚线环（全息扫描）
  ctx.save();
  ctx.setLineDash([6, 6]);
  ctx.lineDashOffset = -time * 18;
  ctx.globalAlpha = 0.4 * pulse;
  ctx.strokeStyle = DOOR_COLOR;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(base.x, base.y - H * 0.55, 34, 12, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 冲天光柱（更粗更高）
  const beamH = 280;
  ctx.globalAlpha = 0.14 * pulse;
  line(ctx, base.x, base.y, base.x, base.y - beamH, DOOR_COLOR, 14);
  ctx.globalAlpha = 0.2 * pulse;
  line(ctx, base.x, base.y, base.x, base.y - beamH, DOOR_COLOR, 6);
  ctx.globalAlpha = 0.65 * pulse;
  line(ctx, base.x, base.y, base.x, base.y - beamH, '#eafff5', 2.2);
  ctx.globalAlpha = 1;

  // 顶部闪光星芒（旋转）
  const fy = base.y - beamH;
  const fr = 14 + pulse * 7;
  ctx.strokeStyle = '#eafff5';
  ctx.lineWidth = 2;
  ctx.shadowColor = '#eafff5';
  ctx.shadowBlur = 16 * pulse;
  const ra = time * 2.4;
  line(ctx, base.x + Math.cos(ra) * fr, fy + Math.sin(ra) * fr * 0.35,
    base.x - Math.cos(ra) * fr, fy - Math.sin(ra) * fr * 0.35, '#eafff5', 2);
  line(ctx, base.x + Math.cos(ra + Math.PI / 2) * fr, fy + Math.sin(ra + Math.PI / 2) * fr * 0.35,
    base.x - Math.cos(ra + Math.PI / 2) * fr, fy - Math.sin(ra + Math.PI / 2) * fr * 0.35, '#eafff5', 2);
  ctx.restore();
}

// 屏幕边缘指引箭头（安全门在屏外时）
function drawDoorIndicator(ctx: CanvasRenderingContext2D, g: Engine, w: number, h: number, cam: Vec, time: number) {
  if (!g.door) return;
  const sp: Vec = { x: 0, y: 0 };
  project(g.door.pos.x, g.door.pos.y, 0, sp);
  sp.x = sp.x - cam.x + w / 2;
  sp.y = sp.y - cam.y + h / 2;
  const m = 76;
  if (sp.x > m && sp.x < w - m && sp.y > m && sp.y < h - m) return; // 屏内不显示

  const cx = Math.max(m, Math.min(w - m, sp.x));
  const cy = Math.max(m + 40, Math.min(h - m - 40, sp.y));
  const ang = Math.atan2(sp.y - cy, sp.x - cx);
  const pulse = 0.65 + 0.35 * Math.sin(time * 6);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(ang);
  ctx.globalAlpha = pulse;
  ctx.fillStyle = DOOR_COLOR;
  ctx.shadowColor = DOOR_COLOR;
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.moveTo(16, 0);
  ctx.lineTo(-8, -9);
  ctx.lineTo(-3, 0);
  ctx.lineTo(-8, 9);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 距离与标签
  const distM = Math.round(Math.hypot(g.door.pos.x - (g.mode === 'human' ? g.humans[0].pos.x : g.playerDrone.pos.x),
    g.door.pos.y - (g.mode === 'human' ? g.humans[0].pos.y : g.playerDrone.pos.y)) / 10);
  ctx.save();
  ctx.globalAlpha = pulse;
  ctx.fillStyle = DOOR_COLOR;
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`安全门 ${distM}m`, cx, cy + 24);
  ctx.restore();
}

// ============ 毒圈幕墙 ============
function drawZoneWall(ctx: CanvasRenderingContext2D, g: Engine, time: number) {
  const z = g.zone;
  const zc: Vec = { x: 0, y: 0 };
  project(z.center.x, z.center.y, 0, zc);
  const rx = z.radius * Math.SQRT2, ry = z.radius / Math.SQRT2;
  const WALL_H = 74;

  // 垂直扫描柱（圆周三等分亮度流动）
  const N = 72;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    const bx = zc.x + Math.cos(t) * rx;
    const by = zc.y + Math.sin(t) * ry;
    const flow = 0.5 + 0.5 * Math.sin(t * 3 - time * 2.2);
    const a = 0.08 + flow * 0.3;
    line(ctx, bx, by, bx, by - WALL_H, `rgba(255,205,70,${a})`, 1.4);
  }
  // 地面基线 + 顶部轮廓（亮红）
  ctx.save();
  ctx.shadowColor = '#ff4d6d';
  ctx.shadowBlur = 10;
  ctx.strokeStyle = 'rgba(255,214,90,0.95)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(zc.x, zc.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.3;
  ctx.beginPath();
  ctx.ellipse(zc.x, zc.y - WALL_H, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 下一阶段目标圈（白色虚线）
  if (z.state === 'shrink') {
    const nc: Vec = { x: 0, y: 0 };
    project(z.to.center.x, z.to.center.y, 0, nc);
    ctx.save();
    ctx.setLineDash([8, 7]);
    ctx.strokeStyle = 'rgba(220,255,240,0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(nc.x, nc.y, z.to.radius * Math.SQRT2, z.to.radius / Math.SQRT2, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

// ============ 粒子 ============
function drawParticles(ctx: CanvasRenderingContext2D, g: Engine) {
  for (const pt of g.particles) {
    const p: Vec = { x: 0, y: 0 };
    project(pt.pos.x, pt.pos.y, 0, p);
    const a = Math.max(0, pt.life / pt.maxLife);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.strokeStyle = pt.color;
    ctx.lineWidth = 1.6;
    // 沿速度方向的短划线（数据流碎片感）
    const vl = Math.min(8, Math.hypot(pt.vel.x, pt.vel.y) * 0.03);
    const m = Math.hypot(pt.vel.x, pt.vel.y) || 1;
    const dx = (pt.vel.x - pt.vel.y) / m, dy = (pt.vel.x + pt.vel.y) * 0.5 / m;
    line(ctx, p.x - dx * vl, p.y - dy * vl, p.x + dx * vl, p.y + dy * vl, pt.color, 1.6);
    ctx.restore();
  }
}

// ============ 雷达（MGS 索利通风格） ============
function drawRadar(ctx: CanvasRenderingContext2D, g: Engine, w: number, time: number) {
  const size = 118;
  const mx = w - size - 12, my = 12;
  const k = size / WORLD;
  ctx.save();
  ctx.fillStyle = 'rgba(0,14,8,0.85)';
  ctx.strokeStyle = 'rgba(43,255,158,0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.rect(mx - 3, my - 3, size + 6, size + 6);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(mx - 3, my - 3, size + 6, size + 6);
  ctx.clip();

  // 建筑轮廓
  ctx.strokeStyle = 'rgba(43,255,158,0.22)';
  for (const b of g.buildings) ctx.strokeRect(mx + b.x * k, my + b.y * k, Math.max(1, b.w * k), Math.max(1, b.h * k));
  // 毒圈
  ctx.strokeStyle = 'rgba(255,205,70,0.9)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(mx + g.zone.center.x * k, my + g.zone.center.y * k, g.zone.radius * k, 0, Math.PI * 2);
  ctx.stroke();
  // 实体
  const px = g.mode === 'human' ? g.humans[0].pos : g.playerDrone.pos;
  if (g.mode === 'human') {
    for (const d of g.drones) {
      if (!d.alive || Math.hypot(d.pos.x - px.x, d.pos.y - px.y) > 520) continue;
      const dx = mx + d.pos.x * k, dy = my + d.pos.y * k;
      // 雷达视野扇形（MGS 风格）
      ctx.fillStyle = d.state === 'chase' ? 'rgba(255,77,94,0.38)' : 'rgba(255,77,94,0.16)';
      ctx.beginPath();
      ctx.moveTo(dx, dy);
      ctx.arc(dx, dy, DRONE_VISION * k, d.heading - DRONE_FOV / 2, d.heading + DRONE_FOV / 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ff4d5e';
      ctx.beginPath();
      ctx.arc(dx, dy, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.fillStyle = '#ffb54d';
    for (const hm of g.humans) {
      if (!hm.alive || Math.hypot(hm.pos.x - px.x, hm.pos.y - px.y) > 600) continue;
      ctx.beginPath();
      ctx.arc(mx + hm.pos.x * k, my + hm.pos.y * k, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // 玩家（闪烁）
  ctx.fillStyle = '#eafff5';
  ctx.beginPath();
  ctx.arc(mx + px.x * k, my + px.y * k, 2.8, 0, Math.PI * 2);
  ctx.fill();
  // 安全门（闪烁菱形）
  if (g.door) {
    const dx = mx + g.door.pos.x * k, dy = my + g.door.pos.y * k;
    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(Math.PI / 4);
    ctx.globalAlpha = 0.5 + 0.5 * Math.sin(time * 6);
    ctx.fillStyle = '#8affd0';
    const s = 4;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
  ctx.restore();

  ctx.fillStyle = 'rgba(43,255,158,0.6)';
  ctx.font = '9px monospace';
  ctx.textAlign = 'left';
  ctx.fillText('RADAR', mx - 1, my + size + 12);
}

// ============ 基础画线工具 ============
function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, lw: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function line2(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, lw: number) {
  const a: Vec = { x: 0, y: 0 }, b: Vec = { x: 0, y: 0 };
  project(x1, y1, 0, a); project(x2, y2, 0, b);
  line(ctx, a.x, a.y, b.x, b.y, color, lw);
}

function path(ctx: CanvasRenderingContext2D, pts: Vec[], color: string, lw: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.stroke();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
