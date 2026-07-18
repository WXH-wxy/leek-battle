# 韭菜大逃杀 (Leek Hunt)

全息线框风格的 2D 大逃杀小游戏：旋转的镰刀无人机在网格城市上空盘旋，黄色毒圈幕墙步步紧逼——是做活到最后的铁韭菜，还是做收割一切的镰刀？

纯前端实现：React 19 + TypeScript + Vite + Tailwind，Canvas 2D 斜轴测渲染，WebAudio 合成音效，零素材零后端。

## 游戏模式

### MODE 01 · 韭菜求生（大逃杀）
扮演一棵韭菜，与 13 棵 AI 韭菜同场竞技。
- 躲避巡逻收割的镰刀无人机（红色扇形 = 视野锥，躲进盲区或建筑后可摆脱追踪）
- 利用建筑卡视线、拾取道具求生；毒圈缩到最后前活下來
- **60 秒后安全门开启，抵达即成功撤离（跑路）**；或成为最后存活的韭菜

### MODE 02 · 镰刀收割（限时清场）
扮演一把镰刀，**4 分钟内割完 14 棵韭菜**。
- 撞上即连根拔起、崩刃自爆，1.6 秒后原地换把新刀继续割
- 小心带「监管函」的硬茬韭菜，会把你当场瘫痪

## 操作

| 操作 | 键盘 | 触屏 |
|---|---|---|
| 移动 | WASD / 方向键 | 左半屏虚拟摇杆 |
| 冲刺 / 突进 | 空格 | 右下 💨 按钮 |
| 使用道具 | E | 右下道具按钮 |

道具：`[函] 监管函` 瘫痪周围镰刀 · `[仓] 补仓` 回血 · `[杠] 杠杆` 加速 · `[潜] 潜水` 隐身

## 开发

```bash
npm install
npm run dev      # 开发服务器（端口 3000）
npm run build    # 类型检查 + 生产构建（输出 dist/）
npm run lint     # ESLint
npm run preview  # 预览生产构建
```

URL 加 `?demo` 可进入演示模式（预置安全门与视野锥展示）。

## 代码结构

```
src/game/types.ts   类型定义
src/game/world.ts   世界生成 / 碰撞 / 视线 / 数值常量
src/game/engine.ts  游戏引擎（纯逻辑，无 DOM 依赖，可无头仿真）
src/game/render.ts  Canvas 2.5D 线框全息渲染
src/game/audio.ts   WebAudio 合成音效
src/components/GameCanvas.tsx  React 与引擎桥接（输入 / HUD / 虚拟摇杆）
src/App.tsx         菜单与结算界面
```
