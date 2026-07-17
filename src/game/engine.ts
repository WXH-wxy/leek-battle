import type {
  Corpse, Drone, GameEvents, GameInput, GameResult, HudState, Human, ItemType,
  Mode, Particle, Pickup, Vec, Zone,
} from './types';
import {
  WORLD, ZONE_PHASES, DRONE_COUNTS, DRONE_SPEED, DRONE_VISION, DRONE_FOV, DRONE_SENSE_RADIUS, BUBBLE_LINES,
  HUMAN_SPEED, PLAYER_HUMAN_SPEED, PLAYER_DRONE_SPEED,
  DRONE_MODE_HUMANS, HUMAN_MODE_AI, DRONE_MODE_TIME,
  mulberry32, rand, dist, generateBuildings, freePoint, collideCircle, hasLOS, angDiff,
} from './world';
import type { Rect } from './types';

const ITEM_WEIGHTS: [ItemType, number][] = [
  ['emp', 0.30], ['medkit', 0.28], ['speed', 0.24], ['stealth', 0.18],
];

export class Engine {
  mode: Mode;
  rng: () => number;
  buildings: Rect[];
  humans: Human[] = [];
  drones: Drone[] = [];
  pickups: Pickup[] = [];
  particles: Particle[] = [];
  corpses: Corpse[] = [];
  zone: Zone;
  input: GameInput = { mx: 0, my: 0, dashPressed: false, itemPressed: false };
  cam: Vec = { x: 0, y: 0 };
  shake = 0;
  time = 0;
  over = false;
  result: GameResult | null = null;
  playerItem: ItemType | null = null;
  kills = 0;
  matchT = DRONE_MODE_TIME;
  playerDroneStun = 0;
  playerDroneDashT = 0;
  playerDroneDashCd = 0;
  playerDroneAttackCd = 0;
  droneSpeedNow = DRONE_SPEED(0);
  door: { pos: Vec } | null = null;
  private doorSpawned = false;
  private doorFxT = 0;
  private events: GameEvents;
  private zdmgSoundT = 0;
  private nextId = 1;

  static readonly DOOR_TIME = 60; // 安全门开启时间（秒）

  constructor(mode: Mode, seed: number, events: GameEvents, demo = false) {
    this.mode = mode;
    this.events = events;
    this.rng = mulberry32(seed);
    this.buildings = generateBuildings(seed);
    const c = WORLD / 2;
    this.zone = {
      center: { x: c + rand(this.rng, -120, 120), y: c + rand(this.rng, -120, 120) },
      radius: ZONE_PHASES[0].radius,
      from: { center: { x: c, y: c }, radius: ZONE_PHASES[0].radius },
      to: { center: { x: c, y: c }, radius: ZONE_PHASES[0].radius },
      phase: 0, state: 'wait', t: ZONE_PHASES[0].wait,
    };
    this.zone.from.center = { ...this.zone.center };
    this.zone.to.center = { ...this.zone.center };

    // 生成人类
    const aiCount = mode === 'human' ? HUMAN_MODE_AI : DRONE_MODE_HUMANS;
    const total = mode === 'human' ? aiCount + 1 : aiCount;
    for (let i = 0; i < total; i++) {
      const isPlayer = mode === 'human' && i === 0;
      const p = this.spawnPoint(1250);
      this.humans.push({
        id: this.nextId++, pos: p, vel: { x: 0, y: 0 },
        hp: 100, maxHp: 100, alive: true, isPlayer,
        heading: rand(this.rng, 0, Math.PI * 2), radius: 10,
        speedT: 0, stealthT: 0, dashT: 0, dashCd: 0, hurtT: 0,
        target: { ...p }, repathT: 0,
        hasEmp: this.rng() < (mode === 'drone' ? 0.45 : 0.3), empCd: 0,
        seed: this.rng(),
        bubbleText: '', bubbleT: 0, bubbleCd: 0,
      });
    }

    if (mode === 'human') {
      for (let i = 0; i < DRONE_COUNTS[0]; i++) this.spawnDrone(true);
    } else {
      this.playerDrone.pos = this.spawnPoint(900);
    }

    // 道具（大逃杀减少30%，猎杀模式再减半）
    const pickupCount = mode === 'human' ? 42 : 30;
    for (let i = 0; i < pickupCount; i++) this.spawnPickup();

    this.cam = mode === 'human' ? { ...this.humans[0].pos } : { ...this.playerDrone.pos };

    // 演示模式：把无人机摆到玩家附近便于查看视野锥，并预置安全门
    if (demo && mode === 'human') {
      const p = this.humans[0].pos;
      this.time = Engine.DOOR_TIME;
      this.doorSpawned = true;
      for (const [ox, oy] of [[280, 150], [-280, 150], [280, -150], [-280, -150], [0, 300]]) {
        const dp = { x: p.x + ox, y: p.y + oy };
        if (!this.buildings.some(b => dp.x > b.x - 20 && dp.x < b.x + b.w + 20 && dp.y > b.y - 20 && dp.y < b.y + b.h + 20)) {
          this.door = { pos: dp };
          break;
        }
      }
      if (!this.door) this.door = { pos: this.spawnPoint(this.zone.radius * 0.5) };
      for (let i = 0; i < Math.min(4, this.drones.length); i++) {
        const d = this.drones[i];
        const a = (i / 4) * Math.PI * 2 + 0.6;
        d.pos = { x: p.x + Math.cos(a) * 320, y: p.y + Math.sin(a) * 320 };
        d.pos = collideCircle(d.pos, d.radius, this.buildings);
        d.heading = Math.atan2(p.y - d.pos.y, p.x - d.pos.x);
      }
    }
    // 演示模式（猎杀）：预置两具尸体查看死亡特效
    if (demo && mode === 'drone') {
      const pp = this.playerDrone.pos;
      for (let i = 0; i < 2 && i < this.humans.length; i++) {
        const h = this.humans[i];
        h.pos = collideCircle({ x: pp.x + 90 + i * 70, y: pp.y + 40 - i * 80 }, h.radius, this.buildings);
        this.killHuman(h, true);
      }
    }
  }

  playerDrone = { pos: { x: 0, y: 0 } as Vec, vel: { x: 0, y: 0 } as Vec, heading: 0, radius: 13, rotor: 0 };
  playerDroneActive = true;
  private droneRespawnT = 0;
  private droneDeathPos: Vec = { x: 0, y: 0 };

  private spawnPoint(maxR: number): Vec {
    for (let i = 0; i < 100; i++) {
      const a = rand(this.rng, 0, Math.PI * 2);
      const r = Math.sqrt(this.rng()) * maxR;
      const p = { x: this.zone.center.x + Math.cos(a) * r, y: this.zone.center.y + Math.sin(a) * r };
      p.x = Math.max(50, Math.min(WORLD - 50, p.x));
      p.y = Math.max(50, Math.min(WORLD - 50, p.y));
      if (!this.buildings.some(b => p.x > b.x - 24 && p.x < b.x + b.w + 24 && p.y > b.y - 24 && p.y < b.y + b.h + 24)) return p;
    }
    return freePoint(this.rng, this.buildings);
  }

  private spawnDrone(edge = false) {
    let p: Vec = { x: WORLD / 2, y: 80 };
    if (edge) {
      for (let i = 0; i < 60; i++) {
        const side = Math.floor(this.rng() * 4);
        const t = rand(this.rng, 100, WORLD - 100);
        p = side === 0 ? { x: t, y: 80 } : side === 1 ? { x: t, y: WORLD - 80 } : side === 2 ? { x: 80, y: t } : { x: WORLD - 80, y: t };
        if (!this.buildings.some(b => p!.x > b.x - 20 && p!.x < b.x + b.w + 20 && p!.y > b.y - 20 && p!.y < b.y + b.h + 20)) break;
      }
      p = p!;
    } else {
      p = this.spawnPoint(this.zone.radius * 0.9);
    }
    const a = rand(this.rng, 0, Math.PI * 2);
    const r = this.zone.radius * rand(this.rng, 0.2, 0.7);
    this.drones.push({
      id: this.nextId++, pos: p, vel: { x: 0, y: 0 }, alive: true,
      heading: rand(this.rng, 0, Math.PI * 2), radius: 12, state: 'patrol', targetId: null,
      lastSeen: { ...p }, loseT: 0,
      patrol: { x: this.zone.center.x + Math.cos(a) * r, y: this.zone.center.y + Math.sin(a) * r },
      stunT: 0, attackCd: 0, rotor: this.rng() * 10, speed: this.droneSpeedNow,
    });
    this.burst(p, '#ff5a5a', 10, 120);
  }

  private spawnPickup() {
    const roll = this.rng();
    let acc = 0, type: ItemType = 'emp';
    for (const [t, w] of ITEM_WEIGHTS) { acc += w; if (roll <= acc) { type = t; break; } }
    if (this.mode === 'drone' && this.rng() < 0.25) type = 'emp';
    const p = this.spawnPoint(this.zone.radius * 0.95);
    this.pickups.push({ id: this.nextId++, pos: p, type, bob: this.rng() * 10 });
  }

  // 恐慌气泡：快要被撞上时喊话
  private panic(h: Human) {
    if (h.bubbleCd > 0 || !h.alive) return;
    h.bubbleText = BUBBLE_LINES[Math.floor(this.rng() * BUBBLE_LINES.length)];
    h.bubbleT = 1.4;
    h.bubbleCd = 3.2;
  }

  burst(pos: Vec, color: string, n: number, speed: number, life = 0.6) {
    for (let i = 0; i < n; i++) {
      const a = rand(this.rng, 0, Math.PI * 2);
      const s = rand(this.rng, speed * 0.3, speed);
      this.particles.push({
        pos: { ...pos }, vel: { x: Math.cos(a) * s, y: Math.sin(a) * s },
        life: rand(this.rng, life * 0.4, life), maxLife: life,
        size: rand(this.rng, 2, 5), color, drag: 3,
      });
    }
  }

  // ================= 主更新 =================
  update(dt: number) {
    if (this.over) return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    this.updateZone(dt);
    this.droneSpeedNow = DRONE_SPEED(this.zone.phase);

    // 安全门开启
    if (this.mode === 'human' && !this.doorSpawned && this.time >= Engine.DOOR_TIME) {
      this.doorSpawned = true;
      this.door = { pos: this.spawnPoint(this.zone.radius * 0.65) };
      this.events.onDoor?.();
      this.burst(this.door.pos, '#7dffce', 40, 320, 1.1);
    }
    // 安全门持续喷吐光点
    if (this.door) {
      this.doorFxT -= dt;
      if (this.doorFxT <= 0) {
        this.doorFxT = 0.9;
        this.burst(this.door.pos, '#8affd0', 6, 90, 0.7);
      }
    }

    if (this.mode === 'human') this.updatePlayerHuman(dt);
    else this.updatePlayerDrone(dt);

    for (const h of this.humans) if (h.alive && !h.isPlayer) this.updateAIHuman(h, dt);
    if (this.mode === 'human') for (const d of this.drones) if (d.alive) this.updateDrone(d, dt);

    // 毒圈伤害
    for (const h of this.humans) {
      if (!h.alive) continue;
      if (dist(h.pos, this.zone.center) > this.zone.radius) {
        h.hp -= ZONE_PHASES[this.zone.phase].dps * dt;
        h.hurtT = Math.max(h.hurtT, 0.15);
        if (h.isPlayer) {
          this.zdmgSoundT -= dt;
          if (this.zdmgSoundT <= 0) { this.events.onHit(); this.zdmgSoundT = 0.6; }
          this.shake = Math.max(this.shake, 2);
        }
        if (h.hp <= 0) this.killHuman(h, false);
      }
    }

    // 道具吸附
    for (const h of this.humans) {
      if (!h.alive) continue;
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const pk = this.pickups[i];
        if (dist(h.pos, pk.pos) > 20) continue;
        if (h.isPlayer) {
          if (this.playerItem) continue; // 栏位满
          this.playerItem = pk.type;
          this.pickups.splice(i, 1);
          this.events.onPickup(pk.type);
          this.burst(pk.pos, '#9df0ff', 8, 90, 0.4);
        } else {
          this.aiTakePickup(h, pk);
          this.pickups.splice(i, 1);
        }
      }
    }

    // 粒子
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) { this.particles.splice(i, 1); continue; }
      pt.pos.x += pt.vel.x * dt; pt.pos.y += pt.vel.y * dt;
      pt.vel.x -= pt.vel.x * pt.drag * dt; pt.vel.y -= pt.vel.y * pt.drag * dt;
    }

    // 尸体衰减
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      this.corpses[i].life -= dt;
      if (this.corpses[i].life <= 0) this.corpses.splice(i, 1);
    }

    // 镜头
    const focus = this.mode === 'human' ? this.humans[0].pos : this.playerDrone.pos;
    this.cam.x += (focus.x - this.cam.x) * Math.min(1, dt * 8);
    this.cam.y += (focus.y - this.cam.y) * Math.min(1, dt * 8);
    this.shake = Math.max(0, this.shake - dt * 14);

    // 胜负判定
    const alive = this.humans.filter(h => h.alive).length;
    if (this.mode === 'human') {
      if (!this.humans[0].alive) {
        this.finish(false, { win: false, mode: this.mode, placement: alive + 1, time: this.time });
      } else if (this.door && dist(this.humans[0].pos, this.door.pos) < 48) {
        this.finish(true, { win: true, mode: this.mode, placement: 1, time: this.time, escaped: true });
      } else if (alive === 1) {
        this.finish(true, { win: true, mode: this.mode, placement: 1, time: this.time });
      }
    } else {
      this.matchT -= dt;
      if (alive === 0) this.finish(true, { win: true, mode: this.mode, kills: this.kills, time: this.time });
      else if (this.matchT <= 0) this.finish(false, { win: false, mode: this.mode, kills: this.kills, time: this.time });
    }

    this.input.dashPressed = false;
    this.input.itemPressed = false;
  }

  private finish(win: boolean, result: GameResult) {
    if (this.over) return;
    this.over = true;
    this.result = result;
    if (win) this.events.onWin(result); else this.events.onLose(result);
  }

  private killHuman(h: Human, byPlayer: boolean) {
    if (!h.alive) return;
    h.alive = false;
    // 猎杀模式：留下倒地尸体 + 绿色液体
    if (this.mode === 'drone') {
      this.corpses.push({ pos: { ...h.pos }, heading: h.heading, life: 12, maxLife: 12, seed: this.rng() });
      this.burst(h.pos, '#1eff8c', 22, 190, 0.9);
    }
    this.burst(h.pos, '#ff8a3d', 22, 220, 0.8);
    this.burst(h.pos, '#ff4d4d', 14, 150, 0.6);
    const dp = dist(h.pos, this.mode === 'human' ? this.humans[0].pos : this.playerDrone.pos);
    if (dp < 520) this.shake = Math.max(this.shake, 10 * (1 - dp / 520));
    this.events.onExplosion(h.pos.x, h.pos.y);
    if (byPlayer) { this.kills++; this.events.onKill(); }
  }

  private updateZone(dt: number) {
    const z = this.zone;
    z.t -= dt;
    if (z.state === 'wait') {
      if (z.t <= 0) {
        const next = z.phase + 1;
        if (next < ZONE_PHASES.length) {
          const newR = ZONE_PHASES[next].radius;
          const maxOff = Math.max(0, (z.radius - newR) * 0.7);
          const a = rand(this.rng, 0, Math.PI * 2);
          const r = this.rng() * maxOff;
          z.from = { center: { ...z.center }, radius: z.radius };
          z.to = {
            center: { x: z.center.x + Math.cos(a) * r, y: z.center.y + Math.sin(a) * r },
            radius: newR,
          };
          z.state = 'shrink';
          z.t = ZONE_PHASES[next].shrink;
          this.events.onAlarm();
        } else {
          z.state = 'done';
        }
      }
    } else if (z.state === 'shrink') {
      const next = z.phase + 1;
      const dur = ZONE_PHASES[next].shrink;
      const k = 1 - Math.max(0, z.t / dur);
      z.radius = z.from.radius + (z.to.radius - z.from.radius) * k;
      z.center.x = z.from.center.x + (z.to.center.x - z.from.center.x) * k;
      z.center.y = z.from.center.y + (z.to.center.y - z.from.center.y) * k;
      if (z.t <= 0) {
        z.phase = next;
        z.radius = z.to.radius;
        z.center = { ...z.to.center };
        z.state = 'wait';
        z.t = ZONE_PHASES[z.phase].wait;
        // 阶段补给（大逃杀减少30%，猎杀模式再减半）+ 无人机增援
        const supply = this.mode === 'human' ? 8 : 6;
        for (let i = 0; i < supply; i++) this.spawnPickup();
        if (this.mode === 'human') {
          const target = DRONE_COUNTS[z.phase];
          const alive = this.drones.filter(d => d.alive).length;
          for (let i = alive; i < target; i++) this.spawnDrone(true);
        }
      }
    }
  }

  // ================= 玩家：人类 =================
  private updatePlayerHuman(dt: number) {
    const h = this.humans[0];
    if (!h.alive) return;
    let mx = this.input.mx, my = this.input.my;
    const m = Math.hypot(mx, my);
    if (m > 1) { mx /= m; my /= m; }

    if (this.input.dashPressed && h.dashCd <= 0 && h.dashT <= 0) {
      h.dashT = 0.3; h.dashCd = 2.2;
      if (m > 0.1) h.heading = Math.atan2(my, mx);
      this.events.onDash();
      this.burst(h.pos, '#9df0ff', 6, 80, 0.3);
    }
    h.dashT = Math.max(0, h.dashT - dt);
    h.dashCd = Math.max(0, h.dashCd - dt);
    h.speedT = Math.max(0, h.speedT - dt);
    h.stealthT = Math.max(0, h.stealthT - dt);
    h.hurtT = Math.max(0, h.hurtT - dt);
    h.bubbleT = Math.max(0, h.bubbleT - dt);
    h.bubbleCd = Math.max(0, h.bubbleCd - dt);

    let speed = PLAYER_HUMAN_SPEED * (h.speedT > 0 ? 1.45 : 1);
    if (h.dashT > 0) speed = 400;
    if (h.dashT > 0) {
      h.pos.x += Math.cos(h.heading) * speed * dt;
      h.pos.y += Math.sin(h.heading) * speed * dt;
    } else if (m > 0.05) {
      h.pos.x += mx * speed * dt;
      h.pos.y += my * speed * dt;
      h.heading = Math.atan2(my, mx);
    }
    h.pos = collideCircle(h.pos, h.radius, this.buildings);

    // 使用道具
    if (this.input.itemPressed && this.playerItem) {
      this.useItem(this.playerItem, h);
      this.playerItem = null;
    }
  }

  private useItem(item: ItemType, h: Human) {
    if (item === 'emp') {
      let hit = false;
      for (const d of this.drones) {
        if (d.alive && dist(d.pos, h.pos) < 250) { d.stunT = 4; hit = true; }
      }
      this.events.onEmp();
      this.burst(h.pos, '#59e3ff', 26, 260, 0.5);
      if (hit) this.shake = Math.max(this.shake, 4);
    } else if (item === 'medkit') {
      h.hp = Math.min(h.maxHp, h.hp + 45);
      this.burst(h.pos, '#7dff9a', 12, 100, 0.5);
    } else if (item === 'speed') {
      h.speedT = 6;
      this.burst(h.pos, '#ffe066', 10, 110, 0.4);
    } else {
      h.stealthT = 6;
      this.burst(h.pos, '#c8a2ff', 10, 110, 0.4);
    }
  }

  private aiTakePickup(h: Human, pk: Pickup) {
    if (pk.type === 'emp') { h.hasEmp = true; }
    else if (pk.type === 'medkit') { h.hp = Math.min(h.maxHp, h.hp + 45); }
    else if (pk.type === 'speed') { h.speedT = 6; }
    else { h.stealthT = 6; }
  }

  // ================= 玩家：无人机 =================
  private updatePlayerDrone(dt: number) {
    const pd = this.playerDrone;
    // 自爆后等待重新部署
    if (!this.playerDroneActive) {
      this.droneRespawnT -= dt;
      if (this.droneRespawnT <= 0) {
        this.playerDroneActive = true;
        pd.pos = { ...this.droneDeathPos };
        pd.vel = { x: 0, y: 0 };
        this.playerDroneStun = 0;
        this.playerDroneDashCd = 0;
        this.burst(pd.pos, '#7dffce', 20, 200, 0.6);
      }
      return;
    }
    this.playerDroneStun = Math.max(0, this.playerDroneStun - dt);
    this.playerDroneDashT = Math.max(0, this.playerDroneDashT - dt);
    this.playerDroneDashCd = Math.max(0, this.playerDroneDashCd - dt);
    this.playerDroneAttackCd = Math.max(0, this.playerDroneAttackCd - dt);
    pd.rotor += dt * 30;

    let mx = this.input.mx, my = this.input.my;
    const m = Math.hypot(mx, my);
    if (m > 1) { mx /= m; my /= m; }

    if (this.input.dashPressed && this.playerDroneDashCd <= 0 && this.playerDroneStun <= 0) {
      this.playerDroneDashT = 0.28; this.playerDroneDashCd = 1.6;
      if (m > 0.1) pd.heading = Math.atan2(my, mx);
      this.events.onDash();
    }

    if (this.playerDroneStun > 0) {
      pd.vel.x *= 0.9; pd.vel.y *= 0.9;
      pd.pos.x += pd.vel.x * dt; pd.pos.y += pd.vel.y * dt;
    } else {
      let speed = PLAYER_DRONE_SPEED;
      if (this.playerDroneDashT > 0) speed = 672;
      if (this.playerDroneDashT > 0) {
        pd.pos.x += Math.cos(pd.heading) * speed * dt;
        pd.pos.y += Math.sin(pd.heading) * speed * dt;
      } else if (m > 0.05) {
        pd.pos.x += mx * speed * dt;
        pd.pos.y += my * speed * dt;
        pd.heading = Math.atan2(my, mx);
      }
    }
    pd.pos = collideCircle(pd.pos, pd.radius, this.buildings);

    // 神风撞击：撞到即同归于尽
    if (this.playerDroneStun <= 0) {
      for (const h of this.humans) {
        if (!h.alive) continue;
        if (dist(h.pos, pd.pos) < 150) this.panic(h); // 逼近时恐慌喊话
        if (dist(h.pos, pd.pos) < h.radius + pd.radius + 4) {
          this.killHuman(h, true);
          this.selfDestruct();
          break;
        }
      }
    }
  }

  private selfDestruct() {
    const pd = this.playerDrone;
    this.droneDeathPos = { ...pd.pos };
    this.playerDroneActive = false;
    this.droneRespawnT = 1.6;
    // 无人机殉爆
    this.burst(pd.pos, '#7dffce', 26, 300, 0.8);
    this.burst(pd.pos, '#ff5a3d', 18, 240, 0.7);
    this.shake = Math.max(this.shake, 12);
  }

  // ================= AI：人类 =================
  private updateAIHuman(h: Human, dt: number) {
    h.speedT = Math.max(0, h.speedT - dt);
    h.stealthT = Math.max(0, h.stealthT - dt);
    h.hurtT = Math.max(0, h.hurtT - dt);
    h.empCd = Math.max(0, h.empCd - dt);
    h.bubbleT = Math.max(0, h.bubbleT - dt);
    h.bubbleCd = Math.max(0, h.bubbleCd - dt);
    h.repathT -= dt;

    // 威胁感知
    let tx = 0, ty = 0, threat = false, nearestD = 1e9;
    const threats = this.mode === 'human'
      ? this.drones.filter(d => d.alive && d.stunT <= 0)
      : [];
    if (this.mode === 'drone' && this.playerDroneStun <= 0 && this.playerDroneActive) {
      const d = dist(h.pos, this.playerDrone.pos);
      if (d < 340 && hasLOS(h.pos, this.playerDrone.pos, this.buildings)) {
        const w = 1 - d / 340;
        tx += (h.pos.x - this.playerDrone.pos.x) / (d + 1) * w * 2;
        ty += (h.pos.y - this.playerDrone.pos.y) / (d + 1) * w * 2;
        threat = true; nearestD = d;
        // EMP 自卫
        if (h.hasEmp && h.empCd <= 0 && d < 140) {
          h.hasEmp = false; h.empCd = 14;
          this.playerDroneStun = 1.5;
          this.events.onEmp();
          this.events.onHit();
          this.burst(h.pos, '#59e3ff', 22, 240, 0.5);
          this.shake = Math.max(this.shake, 6);
        }
      }
    }
    for (const d of threats) {
      const dd = dist(h.pos, d.pos);
      nearestD = Math.min(nearestD, dd);
      if (dd < 270 && hasLOS(h.pos, d.pos, this.buildings)) {
        const w = 1 - dd / 270;
        tx += (h.pos.x - d.pos.x) / (dd + 1) * w * 2;
        ty += (h.pos.y - d.pos.y) / (dd + 1) * w * 2;
        threat = true;
        if (h.hasEmp && h.empCd <= 0 && dd < 140) {
          h.hasEmp = false; h.empCd = 12;
          for (const dd2 of this.drones) if (dd2.alive && dist(dd2.pos, h.pos) < 250) dd2.stunT = 4;
          this.events.onEmp();
          this.burst(h.pos, '#59e3ff', 22, 240, 0.5);
        }
      }
    }

    if (h.repathT <= 0) {
      h.repathT = threat ? 0.25 : rand(this.rng, 0.8, 1.6);
      if (threat) {
        // 逃跑方向 + 偏向圈中心
        const a = Math.atan2(ty, tx) + rand(this.rng, -0.5, 0.5);
        const zx = (this.zone.center.x - h.pos.x) * 0.001;
        const zy = (this.zone.center.y - h.pos.y) * 0.001;
        h.target = {
          x: h.pos.x + (Math.cos(a) + zx) * 260,
          y: h.pos.y + (Math.sin(a) + zy) * 260,
        };
        // 避免逃进墙里：采样修正
        for (let i = 0; i < 6; i++) {
          if (!this.buildings.some(b => h.target.x > b.x - 14 && h.target.x < b.x + b.w + 14 && h.target.y > b.y - 14 && h.target.y < b.y + b.h + 14)) break;
          const aa = a + (i + 1) * 0.6 * (i % 2 === 0 ? 1 : -1);
          h.target = { x: h.pos.x + Math.cos(aa) * 260, y: h.pos.y + Math.sin(aa) * 260 };
        }
      } else if (dist(h.pos, this.zone.center) > this.zone.radius - 130) {
        // 回圈
        const a = rand(this.rng, 0, Math.PI * 2);
        const r = Math.sqrt(this.rng()) * this.zone.radius * 0.55;
        h.target = { x: this.zone.center.x + Math.cos(a) * r, y: this.zone.center.y + Math.sin(a) * r };
      } else {
        // 找道具 / 游荡
        let best: Pickup | null = null, bd = 300;
        for (const pk of this.pickups) {
          const dd = dist(h.pos, pk.pos);
          if (dd < bd) { bd = dd; best = pk; }
        }
        if (best && this.rng() < 0.7) {
          h.target = { ...best.pos };
        } else {
          const a = rand(this.rng, 0, Math.PI * 2);
          const r = rand(this.rng, 120, 420);
          h.target = { x: h.pos.x + Math.cos(a) * r, y: h.pos.y + Math.sin(a) * r };
        }
        h.target.x = Math.max(40, Math.min(WORLD - 40, h.target.x));
        h.target.y = Math.max(40, Math.min(WORLD - 40, h.target.y));
      }
    }

    // 朝目标移动
    const dx = h.target.x - h.pos.x, dy = h.target.y - h.pos.y;
    const dd = Math.hypot(dx, dy);
    if (dd > 12) {
      const base = HUMAN_SPEED * (0.92 + h.seed * 0.16) * (h.speedT > 0 ? 1.45 : 1) * (threat ? 1.06 : 1);
      h.pos.x += (dx / dd) * base * dt;
      h.pos.y += (dy / dd) * base * dt;
      h.heading = Math.atan2(dy, dx);
    }
    h.pos = collideCircle(h.pos, h.radius, this.buildings);
  }

  // ================= AI：无人机 =================
  private updateDrone(d: Drone, dt: number) {
    d.rotor += dt * 26;
    d.attackCd = Math.max(0, d.attackCd - dt);
    d.speed = this.droneSpeedNow;

    if (d.stunT > 0) {
      d.stunT -= dt;
      d.vel.x *= 0.92; d.vel.y *= 0.92;
      d.pos.x += d.vel.x * dt; d.pos.y += d.vel.y * dt;
      d.pos = collideCircle(d.pos, d.radius, this.buildings);
      return;
    }

    // 索敌（视野锥 + 视线遮挡 + 近身感知）
    const halfFov = DRONE_FOV / 2;
    let bestH: Human | null = null, bd = DRONE_VISION;
    for (const h of this.humans) {
      if (!h.alive || h.stealthT > 0) continue;
      const dd = dist(d.pos, h.pos);
      if (dd >= bd) continue;
      if (dd > DRONE_SENSE_RADIUS) {
        const ang = Math.abs(angDiff(Math.atan2(h.pos.y - d.pos.y, h.pos.x - d.pos.x), d.heading));
        if (ang > halfFov) continue;
      }
      if (hasLOS(d.pos, h.pos, this.buildings)) { bd = dd; bestH = h; }
    }
    if (bestH) {
      d.state = 'chase';
      d.targetId = bestH.id;
      d.lastSeen = { ...bestH.pos };
      d.loseT = 2.4;
    }

    let goal: Vec | null = null;
    if (d.state === 'chase') {
      const t = this.humans.find(h => h.id === d.targetId);
      let visible = !!(t && t.alive && t.stealthT <= 0 && dist(d.pos, t.pos) < DRONE_VISION * 1.2
        && hasLOS(d.pos, t.pos, this.buildings));
      if (visible && t && dist(d.pos, t.pos) > DRONE_SENSE_RADIUS) {
        const ang = Math.abs(angDiff(Math.atan2(t.pos.y - d.pos.y, t.pos.x - d.pos.x), d.heading));
        if (ang > halfFov * 1.25) visible = false;
      }
      if (visible && t) {
        d.lastSeen = { ...t.pos };
        d.loseT = 2.4;
        // 逼近目标：触发恐慌气泡
        if (dist(d.pos, t.pos) < 170) this.panic(t);
        // 预判走位
        goal = { x: t.pos.x + t.vel.x * 0.25, y: t.pos.y + t.vel.y * 0.25 };
      } else {
        d.loseT -= dt;
        goal = d.lastSeen;
        if (d.loseT <= 0 || !t || !t.alive) {
          d.state = 'patrol';
          d.targetId = null;
          d.patrol = { ...d.lastSeen };
        }
      }
    }
    if (!goal) {
      if (dist(d.pos, d.patrol) < 50) {
        const a = rand(this.rng, 0, Math.PI * 2);
        const r = Math.sqrt(this.rng()) * this.zone.radius * 0.85;
        d.patrol = { x: this.zone.center.x + Math.cos(a) * r, y: this.zone.center.y + Math.sin(a) * r };
      }
      goal = d.patrol;
    }

    // 朝目标飞行（带简单避墙）
    const dx = goal.x - d.pos.x, dy = goal.y - d.pos.y;
    const dd = Math.hypot(dx, dy);
    if (dd > 4) {
      let dirx = dx / dd, diry = dy / dd;
      const ahead = { x: d.pos.x + dirx * 46, y: d.pos.y + diry * 46 };
      if (this.buildings.some(b => ahead.x > b.x - 8 && ahead.x < b.x + b.w + 8 && ahead.y > b.y - 8 && ahead.y < b.y + b.h + 8)) {
        const base = Math.atan2(diry, dirx);
        for (let i = 1; i <= 6; i++) {
          const aa = base + i * 0.55 * (i % 2 === 1 ? 1 : -1);
          const p2 = { x: d.pos.x + Math.cos(aa) * 46, y: d.pos.y + Math.sin(aa) * 46 };
          if (!this.buildings.some(b => p2.x > b.x - 8 && p2.x < b.x + b.w + 8 && p2.y > b.y - 8 && p2.y < b.y + b.h + 8)) {
            dirx = Math.cos(aa); diry = Math.sin(aa);
            break;
          }
        }
      }
      const sp = d.speed * (d.state === 'chase' ? 1.02 : 0.85);
      d.vel.x += (dirx * sp - d.vel.x) * Math.min(1, dt * 4);
      d.vel.y += (diry * sp - d.vel.y) * Math.min(1, dt * 4);
      d.pos.x += d.vel.x * dt;
      d.pos.y += d.vel.y * dt;
      d.heading = Math.atan2(d.vel.y, d.vel.x);
    }
    d.pos = collideCircle(d.pos, d.radius, this.buildings);

    // 攻击
    for (const h of this.humans) {
      if (!h.alive) continue;
      if (dist(d.pos, h.pos) < d.radius + h.radius + 3 && d.attackCd <= 0) {
        h.hp -= 14;
        h.hurtT = 0.25;
        const a = Math.atan2(h.pos.y - d.pos.y, h.pos.x - d.pos.x);
        h.pos.x += Math.cos(a) * 20; h.pos.y += Math.sin(a) * 20;
        h.pos = collideCircle(h.pos, h.radius, this.buildings);
        d.attackCd = 0.9;
        this.burst(h.pos, '#ff6b6b', 8, 130, 0.4);
        if (h.isPlayer) {
          this.events.onHit();
          this.shake = Math.max(this.shake, 7);
        }
        if (h.hp <= 0) this.killHuman(h, false);
      }
    }
  }

  // ================= HUD =================
  hud(): HudState {
    const alive = this.humans.filter(h => h.alive).length;
    const ph = this.humans[0];
    return {
      hp: this.mode === 'human' ? Math.max(0, ph.hp) : 0,
      maxHp: 100,
      alive,
      phase: this.zone.phase + 1,
      phaseCount: ZONE_PHASES.length,
      zoneState: this.zone.state,
      zoneT: Math.max(0, this.zone.t),
      item: this.playerItem,
      dashFrac: this.mode === 'human'
        ? 1 - Math.min(1, ph.dashCd / 2.2)
        : 1 - Math.min(1, this.playerDroneDashCd / 1.6),
      matchT: Math.max(0, this.matchT),
      kills: this.kills,
      stunT: this.playerDroneStun,
      stealthT: ph?.stealthT ?? 0,
      speedT: ph?.speedT ?? 0,
      doorIn: this.mode === 'human' && !this.door ? Math.max(0, Engine.DOOR_TIME - this.time) : 0,
      doorActive: !!this.door,
      respawnT: this.playerDroneActive ? 0 : Math.max(0, this.droneRespawnT),
    };
  }
}
