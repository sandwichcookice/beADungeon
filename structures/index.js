const structures = [
  {
    id: "room",
    displayName: "房間",
    sprite: "assets/room.png",
    size: { w: 384, h: 384 }, // 16x16 cells @24 (再放大 2x)
    grid: 24,
    rotationSteps: 4,
  snapDistance: 48,
    sockets: [
  { id: "north-door", x: 0, y: -192, dir: 270, type: "room" },
  { id: "south-door", x: 0, y: 192, dir: 90, type: "room" },
  { id: "east-door", x: 192, y: 0, dir: 0, type: "room" },
  { id: "west-door", x: -192, y: 0, dir: 180, type: "room" }
    ],
    rules: {
      allowOverlap: false,
  allowedNeighbors: ["corridor_L", "corridor-twod", "corridor-cross", "corridor_real_t", "main"],
      forbiddenNeighbors: ["room"]
    },
    cost: { psy: 20, reserve: 0 },
    meta: { category: "room", order: 1, overlayZones: [
      // 中央縮小互動區域：384 -> 288 (留邊 48)
      { w: 288, h: 288, offsetX: 0, offsetY: 0 }
    ] }
  },
  // Background / root anchor - placed at origin, not in build list
  {
    id: 'background',
    displayName: '場景背景',
    sprite: 'assets/background.png',
    size: { w: 1024, h: 1024 },
    grid: 24,
    rotationSteps: 1,
    snapDistance: 0,
    sockets: [
    ],
    rules: { allowOverlap: true },
    cost: { psy: 0, reserve: 0 },
    meta: { category: 'background', autoCap: false, hidden: true, order: 0 }
  },
  // Main hall: system root. Size matches room; socket faces down; hidden from build list; internal overlays disallowed.
  {
    id: 'main',
    displayName: '主殿',
    sprite: 'assets/main.png',
    size: { w: 384, h: 384 },
    grid: 24,
    rotationSteps: 1,
    snapDistance: 0,
    sockets: [
      { id: 'south-entry', x: 0, y: 192, dir: 90, type: 'room' }
    ],
  rules: { allowOverlap: false, allowedNeighbors: ['corridor_L', 'corridor-twod', 'corridor-cross', 'corridor_real_t', 'room', 'main'] },
    cost: { psy: 0, reserve: 0 },
    meta: { category: 'main', order: 0, hidden: true }
  },
  /* 移除原直走廊，改用 corridor-twod 作為一字走廊 */
  {
    id: "corridor_L",
    displayName: "轉角走廊",
    sprite: "assets/corridor_L.png",
    size: { w: 384, h: 384 },
    grid: 24,
    rotationSteps: 4,
  snapDistance: 48,
    sockets: [
  { id: "north", x: 0, y: -192, dir: 270, type: "room" },
  { id: "east", x: 192, y: 0, dir: 0, type: "room" }
    ],
    rules: {
      allowOverlap: false,
    	allowedNeighbors: ["room", "corridor_L", "corridor-twod", "corridor-cross", "corridor_real_t", "main"],
      forbiddenNeighbors: []
    },
    cost: { psy: 12, reserve: 0 },
    meta: { category: "corridor", order: 3, collisionScale: 0.6, overlayZones: [
      // 垂直上臂 (假設向上) 與水平右臂（L 型：上 + 右）
      { w: 48, h: 192, offsetX: 0, offsetY: -96 },
      { w: 192, h: 48, offsetX: 96, offsetY: 0 }
    ,
      // 中央小區塊，允許放置在轉角中心
      { w: 48, h: 48, offsetX: 0, offsetY: 0 }
    ] }
  },
  {
    id: "corridor-twod",
    displayName: "一字走廊",
    sprite: "assets/corridor_twod.png",
    size: { w: 384, h: 384 },
    grid: 24,
    rotationSteps: 4,
  snapDistance: 48,
    sockets: [
  { id: "north", x: 0, y: -192, dir: 270, type: "room" },
  { id: "south", x: 0, y: 192, dir: 90, type: "room" }
    ],
    rules: {
      allowOverlap: false,
    	allowedNeighbors: ["room", "corridor_L", "corridor-twod", "corridor-cross", "corridor_real_t", "main"],
      forbiddenNeighbors: []
    },
    cost: { psy: 14, reserve: 0 },
    meta: { category: "corridor", order: 4, collisionScale: 0.55, overlayZones: [
      { w: 48, h: 384, offsetX: 0, offsetY: 0 },
      // 中央小區塊，放置更彈性
      { w: 48, h: 48, offsetX: 0, offsetY: 0 }
    ] }
  },
  {
    id: "corridor-cross",
    displayName: "十字走廊",
    sprite: "assets/corridor_t.png",
    size: { w: 384, h: 384 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 48,
    sockets: [
      { id: "north", x: 0, y: -192, dir: 270, type: "room" },
      { id: "south", x: 0, y: 192, dir: 90, type: "room" },
      { id: "east", x: 192, y: 0, dir: 0, type: "room" },
      { id: "west", x: -192, y: 0, dir: 180, type: "room" }
    ],
    rules: {
      allowOverlap: false,
  allowedNeighbors: ["room", "corridor_L", "corridor-twod", "corridor-cross", "corridor_real_t", "main"],
      forbiddenNeighbors: []
    },
    cost: { psy: 16, reserve: 0 },
    meta: { category: "corridor", order: 5, collisionScale: 0.55, overlayZones: [
      { w: 48, h: 192, offsetX: 0, offsetY: -96 }, // 上
      { w: 48, h: 192, offsetX: 0, offsetY: 96 },  // 下
      { w: 192, h: 48, offsetX: -96, offsetY: 0 }, // 左
      { w: 192, h: 48, offsetX: 96, offsetY: 0 },  // 右
      // 中央小區塊
      { w: 48, h: 48, offsetX: 0, offsetY: 0 }
    ] }
  },
  {
    id: "corridor_real_t",
    displayName: "T 形走廊",
    sprite: "assets/corridor_real_t.png",
    size: { w: 384, h: 384 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 48,
    sockets: [
      { id: "south", x: 0, y: 192, dir: 90, type: "room" },
      { id: "west", x: -192, y: 0, dir: 180, type: "room" },
      { id: "east", x: 192, y: 0, dir: 0, type: "room" }
    ],
    rules: {
      allowOverlap: false,
  allowedNeighbors: ["room", "corridor_L", "corridor-twod", "corridor-cross", "corridor_real_t", "main"],
      forbiddenNeighbors: []
    },
    cost: { psy: 15, reserve: 0 },
    meta: { category: "corridor", order: 6, collisionScale: 0.55, overlayZones: [
      { w: 48, h: 192, offsetX: 0, offsetY: 96 },  // 下臂
      { w: 192, h: 48, offsetX: -96, offsetY: 0 }, // 左臂
      { w: 192, h: 48, offsetX: 96, offsetY: 0 },  // 右臂
      // 中央小區塊
      { w: 48, h: 48, offsetX: 0, offsetY: 0 }
    ] }
  },
  // node-anchor 已移除（改由其他結構處理）
  // ---- Functional overlay structures ----
  {
    id: 'spawn-common',
    displayName: '小兵生成點',
    sprite: 'assets/commonSpawn.png',
    size: { w: 48, h: 48 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 24,
    sockets: [],
    rules: { allowOverlap: true },
    cost: { psy: 18, reserve: 0 },
    meta: { category: 'functional-spawn', spawnType: 'common', overlayOn: ['room', 'corridor'], order: 11 }
  },
  {
    id: 'spawn-boss',
    displayName: 'Boss 生成點',
    sprite: 'assets/BossSpawn.png',
    size: { w: 288, h: 288 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 24,
    sockets: [],
    rules: { allowOverlap: true },
    cost: { psy: 60, reserve: 0 },
    meta: { category: 'functional-spawn', spawnType: 'boss', overlayOn: ['room'], order: 12 }
  },
  // 人力/資源點 (像 boss spawn 的 overlay 規則)
  {
    id: 'spawn-manpower',
    displayName: '人力資源',
    sprite: 'assets/Manpower.png',
    size: { w: 288, h: 288 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 24,
    sockets: [],
    rules: { allowOverlap: true },
    cost: { psy: 20, reserve: 0 },
    meta: { category: 'functional-resource', spawnType: 'manpower', overlayOn: ['room'], order: 14 }
  },
  // 地刺陷阱：像一般陷阱但使用特定 sprite
  {
    id: 'ground-spikes',
    displayName: '地刺',
    sprite: 'assets/Ground_Spikes.png',
    size: { w: 48, h: 48 },
    grid: 24,
    rotationSteps: 4,
    snapDistance: 24,
    sockets: [],
    rules: { allowOverlap: true },
    cost: { psy: 8, reserve: 0 },
    meta: { category: 'functional-trap', overlayOn: ['room', 'corridor'], order: 15 }
  },
  // 方向性堵口 (不出現在建造列表，autoCap 使用) 16x16 footprint
  {
    id: 'cap-d-up', displayName: '堵口-上', sprite: 'assets/d_up.png',
    size: { w: 384, h: 384 }, grid: 24, rotationSteps: 1, snapDistance: 0, sockets: [],
    rules: { allowOverlap: true }, cost: { psy: 0, reserve: 0 },
    meta: { category: 'utility', autoCap: true, hidden: true, direction: 'north', order: 100 }
  },
  {
    id: 'cap-d-down', displayName: '堵口-下', sprite: 'assets/d_low.png',
    size: { w: 384, h: 384 }, grid: 24, rotationSteps: 1, snapDistance: 0, sockets: [],
    rules: { allowOverlap: true }, cost: { psy: 0, reserve: 0 },
    meta: { category: 'utility', autoCap: true, hidden: true, direction: 'south', order: 101 }
  },
  {
    id: 'cap-d-left', displayName: '堵口-左', sprite: 'assets/d_left.png',
    size: { w: 384, h: 384 }, grid: 24, rotationSteps: 1, snapDistance: 0, sockets: [],
    rules: { allowOverlap: true }, cost: { psy: 0, reserve: 0 },
    meta: { category: 'utility', autoCap: true, hidden: true, direction: 'west', order: 102 }
  },
  {
    id: 'cap-d-right', displayName: '堵口-右', sprite: 'assets/d_right.png',
    size: { w: 384, h: 384 }, grid: 24, rotationSteps: 1, snapDistance: 0, sockets: [],
    rules: { allowOverlap: true }, cost: { psy: 0, reserve: 0 },
    meta: { category: 'utility', autoCap: true, hidden: true, direction: 'east', order: 103 }
  }
];

export default structures;
