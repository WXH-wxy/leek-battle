export type Mode = 'human' | 'drone';
export type ItemType = 'emp' | 'medkit' | 'speed' | 'stealth';

export interface Vec { x: number; y: number; }

export interface Rect { x: number; y: number; w: number; h: number; }

export interface Human {
  id: number;
  pos: Vec;
  vel: Vec;
  hp: number;
  maxHp: number;
  alive: boolean;
  isPlayer: boolean;
  heading: number;
  radius: number;
  speedT: number;      // 加速剩余时间
  stealthT: number;    // 隐身剩余时间
  dashT: number;       // 冲刺剩余时间
  dashCd: number;      // 冲刺冷却
  hurtT: number;       // 受击闪白
  // AI 专用
  target: Vec;         // 当前移动目标点
  repathT: number;     // 重新寻路计时
  hasEmp: boolean;     // 是否携带 EMP
  empCd: number;
  seed: number;        // 个体随机种子
  // 恐慌气泡
  bubbleText: string;
  bubbleT: number;     // 剩余显示时间
  bubbleCd: number;    // 冷却
}

export interface Drone {
  id: number;
  pos: Vec;
  vel: Vec;
  alive: boolean;
  heading: number;
  radius: number;
  state: 'patrol' | 'chase';
  targetId: number | null;
  lastSeen: Vec;
  loseT: number;
  patrol: Vec;
  stunT: number;
  attackCd: number;
  rotor: number;
  speed: number;
}

export interface Pickup {
  id: number;
  pos: Vec;
  type: ItemType;
  bob: number;
}

export interface Corpse {
  pos: Vec;
  heading: number;
  life: number;
  maxLife: number;
  seed: number;
}

export interface Particle {
  pos: Vec;
  vel: Vec;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  drag: number;
}

export interface ZonePhase {
  radius: number;
  wait: number;
  shrink: number;
  dps: number;
}

export interface Zone {
  center: Vec;
  radius: number;
  from: { center: Vec; radius: number };
  to: { center: Vec; radius: number };
  phase: number;          // 当前阶段索引（指向目标阶段）
  state: 'wait' | 'shrink' | 'done';
  t: number;              // 当前状态剩余时间
}

export interface GameInput {
  mx: number;           // -1..1
  my: number;
  dashPressed: boolean;
  itemPressed: boolean;
}

export interface GameEvents {
  onPickup: (type: ItemType) => void;
  onHit: () => void;        // 玩家受击
  onExplosion: (x: number, y: number) => void;
  onEmp: () => void;
  onDash: () => void;
  onAlarm: () => void;      // 缩圈警报
  onKill: () => void;       // 玩家（无人机）完成击杀
  onDoor: () => void;       // 安全门开启
  onWin: (stats: GameResult) => void;
  onLose: (stats: GameResult) => void;
}

export interface GameResult {
  win: boolean;
  mode: Mode;
  placement?: number;   // 人类模式名次
  kills?: number;       // 无人机模式击杀
  time: number;         // 存活/用时秒
  escaped?: boolean;    // 通过安全门撤离获胜
}

export interface HudState {
  hp: number;
  maxHp: number;
  alive: number;
  phase: number;
  phaseCount: number;
  zoneState: 'wait' | 'shrink' | 'done';
  zoneT: number;
  item: ItemType | null;
  dashFrac: number;     // 0..1，1=可用
  matchT: number;       // 无人机模式剩余时间
  kills: number;
  stunT: number;        // 玩家无人机被瘫痪
  stealthT: number;
  speedT: number;
  doorIn: number;       // 安全门开启倒计时（秒，0=已开启）
  doorActive: boolean;  // 安全门已开启
  respawnT: number;     // 玩家无人机重新部署倒计时（0=在控）
}
