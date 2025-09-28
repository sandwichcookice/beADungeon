import { StructureRegistry } from "./buildSystem/structure-registry.js";
import { BuildSystem } from "./buildSystem/build-system.js";
import { BuildUI } from "./buildSystem/build-ui.js";
import { invertCameraTransform, applyCameraTransform } from "./buildSystem/geometry.js";
import structures from "./structures/index.js";
import { CharacterRegistry } from "./characters/character-registry.js";

function reportError(message, err) {
  console.error(message, err);
  const diag = document.getElementById("diagnostics");
  if (diag) {
    const pre = document.createElement("pre");
    pre.style.background = "rgba(255,0,0,0.06)";
    pre.style.border = "1px solid rgba(255,0,0,0.15)";
    pre.style.padding = "8px";
    pre.style.borderRadius = "6px";
    pre.style.color = "#fff";
    pre.textContent = `${message}\n${err?.stack ?? err}`;
    diag.replaceChildren(pre);
  }
}

const canvas = document.getElementById("game-canvas");
if (!canvas) {
  reportError("Missing canvas element (#game-canvas)");
  throw new Error("Missing canvas element (#game-canvas)");
}
const ctx = canvas.getContext("2d");
if (!ctx) {
  reportError("Unable to get 2D context from canvas");
  throw new Error("Unable to get 2D context from canvas");
}
const devicePixelRatio = window.devicePixelRatio || 1;

let registry, buildSystem, ui;
let characterRegistry;
const activeCharacters = [];

// 遊戲狀態管理
let gameState = 'menu'; // 'menu' | 'playing'

// 戰報統計系統
const battleReport = {
  adventurersKilled: 0,  // 殺死的冒險者數量
  bravesKilled: 0,       // 殺死的勇者數量
  psychicEarned: 0,      // 獲得的靈能
  trapDamageDealt: 0,    // 陷阱造成的總傷害
  isVisible: false       // 是否顯示戰報
};

// 暴露到全域作用域供 character.js 使用
window.activeCharacters = activeCharacters;
window.battleReport = battleReport;
// 友軍（巡邏單位）清單，可與 activeCharacters 同步或分開管理，這裡直接共用 activeCharacters
// 生成與巡邏管理狀態
const friendlySpawnSystem = {
  enabled: true,
  costManpower: 5,  // 哥布林成本改為5人力
  cooldown: 7, // 冷卻時間改為7秒
  timer: 0,
  didInitialSpawn: false,
  lastSpawnAt: 0,
  debug: true,
  showNodes: true, // 節點可視化開關 - 預設開啟以便除錯
  nodeVizVerbose: false, // 是否顯示節點逐節點詳細 log
  // 快取巡邏節點
  patrolNodes: [],
  patrolDirty: true,
  // 多重生點輪替
  lastUsedSpawnIndex: -1
};

// 米諾陶召喚系統
const minotaurSummonSystem = {
  enabled: true,
  costManpower: 50,  // 米諾陶成本改為50人力
  cooldown: 30, // 冷卻時間改為30秒
  timer: 0,
  hasEverSummoned: false, // 是否曾經召喚過
  debug: true,
  activeMinotaurs: [] // 當前活躍的米諾陶清單
};

// 輕量級集中化日誌系統：支援等級與簡易節流
// level: 0=error 1=warn 2=info 3=debug 4=trace
const LOG = {
  level: 3, // 提高到 debug 等級以顯示調試信息
  channelLevels: { // 可單獨提高特定頻道等級
    graph: 3, // 圖相關調試信息
    patrol: 2,
    spawn: 2,
    viz: 2,
  },
  lastTime: new Map(),
  setGlobalLevel(l){ this.level = l; },
  setChannelLevel(ch,l){ this.channelLevels[ch]=l; },
  can(ch, lvl){
    const channelLevel = this.channelLevels[ch] ?? this.level;
    return lvl <= this.level && lvl <= channelLevel;
  },
  _lvlNameToNum(name){
    switch(name){
      case 'error': return 0; case 'warn': return 1; case 'info': return 2; case 'debug': return 3; case 'trace': return 4; default: return 2;
    }
  },
  log(ch, lvlName, ...args){
    const lvl = this._lvlNameToNum(lvlName);
    if (!this.can(ch, lvl)) return;
    console.log(`[${ch}]`, ...args);
  },
  rate(ch, key, intervalMs, lvlName, ...args){
    const now = performance.now();
    const mapKey = ch+':'+key;
    const last = this.lastTime.get(mapKey) || 0;
    if (now - last < intervalMs) return;
    this.lastTime.set(mapKey, now);
    this.log(ch, lvlName, ...args);
  }
};
window.LOG = LOG;

// ================= 戰鬥戰報系統 =================
const combatLog = {
  maxMessages: 50,
  panel: null,
  messagesContainer: null,
  isInCombat: false, // 追蹤是否有戰鬥發生
  combatCheckTimer: 0, // 戰鬥檢查計時器
  combatHideDelay: 3.0, // 戰鬥結束後3秒隱藏面板
  lastCombatTime: 0, // 最後一次戰鬥時間
  
  init() {
    this.panel = document.getElementById('combat-log');
    this.messagesContainer = document.getElementById('combat-messages');
    const clearBtn = document.getElementById('clear-combat-log');
    
    if (clearBtn) {
      clearBtn.addEventListener('click', () => this.clear());
    }
    
    // 初始化時完全隱藏戰報面板
    if (this.panel) {
      this.panel.style.display = 'none';
      this.panel.hidden = true;
    }
  },
  
  updateVisibility() {
    if (!this.panel) return;
    
    // 戰報UI在入侵階段顯示
    const shouldShow = (gamePhase === 'invasion');
    
    if (shouldShow) {
      this.panel.style.display = 'flex';
      this.panel.hidden = false;
    } else {
      this.panel.style.display = 'none';
      this.panel.hidden = true;
    }
  },
  
  // 檢查當前是否有實際戰鬥發生
  checkCombatStatus(dt) {
    if (gamePhase !== 'invasion') {
      this.isInCombat = false;
      this.updateVisibility();
      return;
    }
    
    // 只有在實際有戰鬥行為發生時才認為在戰鬥中
    // 戰鬥行為包括：攻擊、受傷、死亡等
    const now = performance.now();
    const timeSinceLastCombat = now - this.lastCombatTime;
    
    if (timeSinceLastCombat > this.combatHideDelay * 1000) {
      // 超過延遲時間沒有戰鬥行為，隱藏面板
      this.isInCombat = false;
    }
    
    this.updateVisibility();
  },
  
  // 記錄戰鬥行為發生
  recordCombatActivity() {
    this.lastCombatTime = performance.now();
    this.isInCombat = true;
    this.updateVisibility();
  },
  
  addMessage(type, text) {
    if (!this.messagesContainer) return;
    
    // 有實際戰鬥訊息時，記錄戰鬥活動
    if (type === 'damage' || type === 'critical' || type === 'death') {
      this.recordCombatActivity();
    }
    
    const message = document.createElement('div');
    message.className = `combat-message ${type}`;
    message.textContent = text;
    
    // 添加時間戳
    const timestamp = new Date().toLocaleTimeString('zh-TW', { 
      hour12: false, 
      hour: '2-digit', 
      minute: '2-digit', 
      second: '2-digit' 
    });
    message.setAttribute('title', timestamp);
    
    this.messagesContainer.appendChild(message);
    
    // 限制訊息數量
    while (this.messagesContainer.children.length > this.maxMessages) {
      this.messagesContainer.removeChild(this.messagesContainer.firstChild);
    }
    
    // 自動滾動到底部
    this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
  },
  
  clear() {
    if (this.messagesContainer) {
      this.messagesContainer.innerHTML = '';
    }
  },
  
  logDamage(attacker, target, damage, isCrit) {
    const critText = isCrit ? '爆擊！' : '';
    const message = `${attacker} 攻擊 ${target} 造成 ${damage} 傷害 ${critText}`;
    this.addMessage(isCrit ? 'critical' : 'damage', message);
  },
  
  logDeath(character) {
    const type = character.isEnemy ? '敵軍' : '友軍';
    this.addMessage('death', `${type} ${character.name} 陣亡`);
  },
  
  logSpawn(character) {
    const type = character.isEnemy ? '敵軍' : '友軍';
    // 生成訊息不算戰鬥行為，不會觸發戰報顯示
    this.addMessage('spawn', `${type} ${character.name} 已生成`);
  }
};

window.combatLog = combatLog;
// 建築連通性圖：透過入口節點距離判斷是否相鄰，供角色 AI 使用
window.buildingConnectivityGraph = {
  adj: new Map(), // buildingId -> Set(neighborBuildingId)
  lastRebuildTime: 0,
  rebuildCooldown: 1000, // 最少間隔1秒才能重建
  
  // 重新以目前 placements 與 patrolNodes 重建整張圖
  rebuild() {
    const now = performance.now();
    if (now - this.lastRebuildTime < this.rebuildCooldown) {
      return; // 冷卻中，跳過重建
    }
    this.lastRebuildTime = now;
    
    this.adj.clear();
    const placements = buildSystem.placements.filter(p=>['room','corridor','main'].includes(p.structure.meta?.category));
    for (const p of placements) this.ensureNode(p.id);
    // 取出每個建築的 entrance 節點
    const entrancesByBuilding = new Map();
    for (const n of friendlySpawnSystem.patrolNodes) {
      if (n.type === 'entrance' && n.buildingId) {
        if (!entrancesByBuilding.has(n.buildingId)) entrancesByBuilding.set(n.buildingId, []);
        entrancesByBuilding.get(n.buildingId).push(n);
      }
    }
    const ids = placements.map(p=>p.id);
    const TH = 150; // 增加入口距離閾值從 120 到 150
    for (let i=0;i<ids.length;i++) {
      for (let j=i+1;j<ids.length;j++) {
        const a = ids[i], b = ids[j];
        if (this.shouldConnect(a,b,entrancesByBuilding, TH)) {
          this.addEdge(a,b);
        }
      }
    }
    // 保底：若 main 沒有任何鄰居，嘗試連接距離最近的一個建築避免孤島
    const mainPlacement = placements.find(p=>p.structure.meta?.category==='main');
    if (mainPlacement) {
      const neighbors = this.adj.get(mainPlacement.id) || new Set();
      if (neighbors.size === 0) {
        let best=null; let bestD=Infinity;
        for (const p of placements) {
          if (p.id===mainPlacement.id) continue;
          const d = Math.hypot(p.position.x-mainPlacement.position.x, p.position.y-mainPlacement.position.y);
          if (d<bestD){ bestD=d; best=p; }
        }
        if (best) {
          this.addEdge(mainPlacement.id, best.id);
          if (friendlySpawnSystem.debug) LOG.log('graph','warn',`主建築孤立，強制連接 -> ${best.id} (d=${bestD.toFixed(1)})`);
        }
      }
    }
    if (friendlySpawnSystem.debug) LOG.log('graph','debug','rebuild 完成', this.snapshot());
  },
  ensureNode(id){ if(!this.adj.has(id)) this.adj.set(id, new Set()); },
  addEdge(a,b){ this.ensureNode(a); this.ensureNode(b); this.adj.get(a).add(b); this.adj.get(b).add(a); },
  removeNode(id){ if(!this.adj.has(id)) return; this.adj.delete(id); for (const set of this.adj.values()) set.delete(id); },
  shouldConnect(a,b,entrancesByBuilding,th){
    // 若沒有入口，回退以中心距離判定
    const centers = friendlySpawnSystem.patrolNodes.filter(n=>n.type==='center');
    const ca = centers.find(c=>c.buildingId===a); const cb = centers.find(c=>c.buildingId===b);
    const listA = entrancesByBuilding.get(a) || (ca? [ca]: []);
    const listB = entrancesByBuilding.get(b) || (cb? [cb]: []);
    
    // 如果任一建築缺少入口節點，使用中心節點作為備選
    const effectiveListA = listA.length > 0 ? listA : (ca ? [ca] : []);
    const effectiveListB = listB.length > 0 ? listB : (cb ? [cb] : []);
    
    // 獲取建築信息用於方向性檢查
    const placements = buildSystem.placements.filter(p=>['room','corridor','main'].includes(p.structure.meta?.category));
    const placementA = placements.find(p => p.id === a);
    const placementB = placements.find(p => p.id === b);
    
    // 調試輸出
    if (friendlySpawnSystem.debug) {
      LOG.rate('graph', `shouldConnect-${a}-${b}`, 5000, 'debug', 
        `檢查連接 ${a}<->${b}: 有效節點A=${effectiveListA.length}, 有效節點B=${effectiveListB.length}, 閾值=${th}`);
    }
    
  let minDistance = Infinity;
  let validConnection = false;
  const involvesMain = String(a).includes('main') || String(b).includes('main');
  const useTh = involvesMain ? th*1.4 : th;
    
    for (const ea of effectiveListA) {
      for (const eb of effectiveListB) {
        const d = Math.hypot(ea.x - eb.x, ea.y - eb.y);
        minDistance = Math.min(minDistance, d);
        
        if (d <= useTh) {
          // 額外的方向性檢查：確保連接是合理的
          if (this.isValidConnection(ea, eb, placementA, placementB, d) || involvesMain) {
            validConnection = true;
            if (friendlySpawnSystem.debug) {
              LOG.rate('graph', `connect-${a}-${b}`, 5000, 'debug', 
                `${a}<->${b} 相連 (距離=${d.toFixed(1)}px <= ${useTh}px${involvesMain?' main放寬':''})`);
            }
            return true;
          }
        }
      }
    }
    
    if (friendlySpawnSystem.debug && minDistance < Infinity) {
      const reason = minDistance > useTh ? `距離${minDistance.toFixed(1)}px > ${useTh}px` : '未通過方向性檢查';
      LOG.rate('graph', `noconnect-${a}-${b}`, 5000, 'debug', 
        `${a}<->${b} 不相連 (${reason})`);
    }
    
    return false;
  },
  
  // 檢查兩個節點之間的連接是否合理（考慮建築方向性）
  isValidConnection(nodeA, nodeB, placementA, placementB, distance) {
    // 如果任一建築信息缺失，允許連接
    if (!placementA || !placementB) return true;
    
    const dx = Math.abs(nodeA.x - nodeB.x);
    const dy = Math.abs(nodeA.y - nodeB.y);
    
    // 獲取建築的走廊類型信息
    const typeA = this.getCCorridorType(placementA);
    const typeB = this.getCCorridorType(placementB);
    
    // 如果不是走廊，允許任意連接
    if (typeA === 'unknown' || typeB === 'unknown') return true;
    
    // 兩個水平走廊：應該通過左右端點連接（水平連接）
    if (typeA === 'horizontal' && typeB === 'horizontal') {
      // 允許的情況：水平距離較小（左右對齊），垂直距離在合理範圍內
      return dx < 100 && dy < 150; // 調整閾值以允許合理的垂直間距
    }
    
    // 兩個垂直走廊：應該通過上下端點連接（垂直連接）  
    if (typeA === 'vertical' && typeB === 'vertical') {
      // 允許的情況：垂直距離較小（上下對齊），水平距離在合理範圍內
      return dy < 100 && dx < 150;
    }
    
    // 水平走廊與垂直走廊：允許在交叉點連接
    if ((typeA === 'horizontal' && typeB === 'vertical') || 
        (typeA === 'vertical' && typeB === 'horizontal')) {
      return true; // 允許正交連接
    }
    
    // 其他情況允許連接
    return true;
  },
  
  // 判斷走廊的類型（水平、垂直或未知）
  getCCorridorType(placement) {
    if (placement.structure.meta?.category !== 'corridor') return 'unknown';
    
    const zones = placement.structure.meta?.overlayZones;
    if (!Array.isArray(zones) || zones.length === 0) return 'unknown';
    
    const rotatedZones = buildSystem.computeOverlayZoneAABBs(placement, zones);
    if (rotatedZones.length === 0) return 'unknown';
    
    const zone = rotatedZones[0]; // 取第一個區域
    const width = zone.maxX - zone.minX;
    const height = zone.maxY - zone.minY;
    
    // 根據寬高比判斷方向
    if (width > height * 1.5) {
      return 'horizontal'; // 水平走廊
    } else if (height > width * 1.5) {
      return 'vertical';   // 垂直走廊
    }
    
    return 'unknown'; // 接近正方形的情況
  },
  canReach(src, dst){
    if (!src || !dst) return false;
    if (src === dst) return true;
    if (!this.adj.has(src) || !this.adj.has(dst)) return false;
    const q=[src]; const visited=new Set([src]);
    while(q.length){
      const cur=q.shift();
      for (const nei of this.adj.get(cur)) {
        if (nei===dst) return true;
        if(!visited.has(nei)){ visited.add(nei); q.push(nei);} }
    }
    return false;
  },
  snapshot(){
    const obj={};
    for (const [k,v] of this.adj.entries()) obj[k]=[...v];
    return obj;
  }
};
// 供 Character 訪問
window.friendlySpawnSystem = friendlySpawnSystem;

// 調試連接問題的輔助函數
window.debugConnectivity = function() {
  console.log('=== 建築連接性調試報告 ===');
  
  // 1. 顯示所有建築
  const buildings = buildSystem.placements.filter(p=>['room','corridor','main'].includes(p.structure.meta?.category));
  console.log(`建築總數: ${buildings.length}`);
  buildings.forEach(b => {
    const corridorType = buildingConnectivityGraph.getCCorridorType(b);
    console.log(`  ${b.id}: ${b.structure.meta?.category} (${corridorType}) at (${b.position.x}, ${b.position.y})`);
  });
  
  // 2. 顯示巡邏節點
  console.log(`巡邏節點總數: ${friendlySpawnSystem.patrolNodes.length}`);
  const entrances = friendlySpawnSystem.patrolNodes.filter(n => n.type === 'entrance');
  const centers = friendlySpawnSystem.patrolNodes.filter(n => n.type === 'center');
  console.log(`  入口節點: ${entrances.length}, 中心節點: ${centers.length}`);
  
  // 按建築分組顯示入口節點
  const entrancesByBuilding = new Map();
  entrances.forEach(e => {
    if (!entrancesByBuilding.has(e.buildingId)) entrancesByBuilding.set(e.buildingId, []);
    entrancesByBuilding.get(e.buildingId).push(e);
  });
  
  entrancesByBuilding.forEach((entranceList, buildingId) => {
    const building = buildings.find(b => b.id === buildingId);
    const corridorType = building ? buildingConnectivityGraph.getCCorridorType(building) : 'unknown';
    console.log(`    建築 ${buildingId} (${corridorType}): ${entranceList.length} 個入口`);
    entranceList.forEach((e, idx) => {
      console.log(`      入口${idx + 1}: (${e.x.toFixed(1)}, ${e.y.toFixed(1)})`);
    });
  });
  
  centers.forEach(c => {
    console.log(`    中心 ${c.buildingId}: (${c.x.toFixed(1)}, ${c.y.toFixed(1)})`);
  });
  
  // 3. 顯示圖連接
  console.log(`圖中節點數: ${buildingConnectivityGraph.adj.size}`);
  const snapshot = buildingConnectivityGraph.snapshot();
  for (const [buildingId, neighbors] of Object.entries(snapshot)) {
    console.log(`  ${buildingId} -> [${neighbors.join(', ')}]`);
  }
  
  // 4. 測試所有建築對的連接性
  console.log('=== 連接性測試 ===');
  const buildingIds = buildings.map(b => b.id);
  for (let i = 0; i < buildingIds.length; i++) {
    for (let j = i + 1; j < buildingIds.length; j++) {
      const a = buildingIds[i];
      const b = buildingIds[j];
      const canReach = buildingConnectivityGraph.canReach(a, b);
      const entrancesA = entrances.filter(e => e.buildingId === a);
      const entrancesB = entrances.filter(e => e.buildingId === b);
      const buildingA = buildings.find(bld => bld.id === a);
      const buildingB = buildings.find(bld => bld.id === b);
      const typeA = buildingA ? buildingConnectivityGraph.getCCorridorType(buildingA) : 'unknown';
      const typeB = buildingB ? buildingConnectivityGraph.getCCorridorType(buildingB) : 'unknown';
      
      // 計算最短入口距離
      let minDist = Infinity;
      for (const ea of entrancesA) {
        for (const eb of entrancesB) {
          const d = Math.hypot(ea.x - eb.x, ea.y - eb.y);
          minDist = Math.min(minDist, d);
        }
      }
      
      console.log(`  ${a}(${typeA}) <-> ${b}(${typeB}): ${canReach ? '✓' : '✗'} (最短入口距離: ${minDist.toFixed(1)}px, 閾值: 150px)`);
      
      if (!canReach && minDist <= 150) {
        console.warn(`    ⚠️ 應該相連但被判定為不相連！可能被方向性檢查阻止`);
      }
    }
  }
};

let lastTimestamp = performance.now();

// ================= Walkable 區域快取 & 碰撞檢查 =================
// 收集所有可行走的 overlay zone 與 fallback AABB，供角色移動做快速查詢
// 結構: [{buildingId, type:'zone'|'aabb', minX,maxX,minY,maxY}]
window.walkableZones = [];
function rebuildWalkableZones(){
  const rawZones = [];
  for (const p of buildSystem.placements){
    const cat = p.structure.meta?.category;
    if (!(cat==='room'||cat==='corridor'||cat==='main')) continue;
    
    // 房間直接套用十字走廊的邏輯：使用 AABB 而不是 overlayZones
    if (cat === 'room') {
      // 房間強制使用 AABB，忽略 overlayZones
      if (p.aabb) {
        const a = p.aabb;
        rawZones.push({
          buildingId: p.id,
          type: 'room-as-corridor',
          minX: a.minX,
          maxX: a.maxX,
          minY: a.minY,
          maxY: a.maxY
        });
      }
    } else {
      // 走廊和主建築使用原有邏輯
      const zones = p.structure.meta?.overlayZones;
      if (Array.isArray(zones) && zones.length){
        const rotated = buildSystem.computeOverlayZoneAABBs(p, zones);
        rotated.forEach(z=>{
          rawZones.push({
            buildingId:p.id,
            type:'zone',
            minX:z.minX,
            maxX:z.maxX,
            minY:z.minY,
            maxY:z.maxY
          });
        });
      } else if (p.aabb){
        const a=p.aabb; 
        rawZones.push({
          buildingId:p.id,
          type:'aabb',
          minX:a.minX,
          maxX:a.maxX,
          minY:a.minY,
          maxY:a.maxY
        });
      }
    }
  }
  
  // 合併相鄰或重疊的區域
  const mergedZones = mergeOverlappingZones(rawZones);
  
  // 對合併後的區域進行內縮，避免邊界問題
  const finalZones = mergedZones.map(zone => {
    const margin = 2; // 減少內縮距離，避免切斷連接
    return {
      ...zone,
      minX: zone.minX + margin,
      maxX: zone.maxX - margin,
      minY: zone.minY + margin,
      maxY: zone.maxY - margin
    };
  });
  
  window.walkableZones = finalZones;
  
  // 清理路徑規劃系統的快取
  if (typeof pathfindingSystem !== 'undefined') {
    pathfindingSystem.clearWalkabilityCache();
    pathfindingSystem.cache.clear(); // 地圖變更時清理路徑快取
  }
  
  if (friendlySpawnSystem?.debug) LOG.rate('patrol','walkable-rebuild',4000,'debug',`walkableZones 重建: ${finalZones.length} (從 ${rawZones.length} 合併)`);
}

// 合併相鄰或重疊的矩形區域
function mergeOverlappingZones(zones) {
  if (zones.length <= 1) return zones;
  
  const result = [];
  const processed = new Set();
  
  for (let i = 0; i < zones.length; i++) {
    if (processed.has(i)) continue;
    
    let currentZone = { ...zones[i] };
    let merged = true;
    
    // 持續合併直到沒有更多可合併的區域
    while (merged) {
      merged = false;
      
      for (let j = 0; j < zones.length; j++) {
        if (processed.has(j) || i === j) continue;
        
        const otherZone = zones[j];
        
        // 檢查是否相鄰或重疊（包含小間隙容忍）
        if (areZonesConnected(currentZone, otherZone)) {
          // 合併區域
          currentZone = {
            buildingId: currentZone.buildingId + ',' + otherZone.buildingId,
            type: 'merged',
            minX: Math.min(currentZone.minX, otherZone.minX),
            maxX: Math.max(currentZone.maxX, otherZone.maxX),
            minY: Math.min(currentZone.minY, otherZone.minY),
            maxY: Math.max(currentZone.maxY, otherZone.maxY)
          };
          
          processed.add(j);
          merged = true;
        }
      }
    }
    
    processed.add(i);
    result.push(currentZone);
  }
  
  return result;
}

// 檢查兩個區域是否連接（相鄰、重疊或有小間隙）
function areZonesConnected(zone1, zone2) {
  const gap = 8; // 允許最大8px的間隙
  
  // 檢查水平重疊
  const horizontalOverlap = !(zone1.maxX + gap < zone2.minX || zone2.maxX + gap < zone1.minX);
  // 檢查垂直重疊
  const verticalOverlap = !(zone1.maxY + gap < zone2.minY || zone2.maxY + gap < zone1.minY);
  
  return horizontalOverlap && verticalOverlap;
}
// 判斷一個點是否在任何 walkable 區域內
window.canOccupy = function(x,y){
  for (const z of window.walkableZones){
    if (x>=z.minX && x<=z.maxX && y>=z.minY && y<=z.maxY) return true;
  }
  
  // 調試：如果位置無法佔據且調試模式開啟，輸出詳細信息
  if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
    // 限制調試頻率，避免洪流式輸出
    const debugKey = `${Math.round(x/10)*10},${Math.round(y/10)*10}`;
    if (typeof window.canOccupyDebugCache === 'undefined') window.canOccupyDebugCache = new Map();
    const now = performance.now();
    const lastDebug = window.canOccupyDebugCache.get(debugKey) || 0;
    
    if (now - lastDebug > 2000) { // 每2秒最多輸出一次相同區域的調試信息
      window.canOccupyDebugCache.set(debugKey, now);
      console.log(`[CanOccupy] 位置 (${Math.round(x)}, ${Math.round(y)}) 不可佔據`);
      console.log(`[CanOccupy] 可行走區域數量: ${window.walkableZones.length}`);
      if (window.walkableZones.length > 0) {
        const closest = window.walkableZones.reduce((closest, zone) => {
          const centerX = (zone.minX + zone.maxX) / 2;
          const centerY = (zone.minY + zone.maxY) / 2;
          const dist = Math.hypot(x - centerX, y - centerY);
          return !closest || dist < closest.dist ? {zone, dist} : closest;
        }, null);
        console.log(`[CanOccupy] 最近區域: buildingId=${closest.zone.buildingId}, 距離=${Math.round(closest.dist)}, 範圍=[${Math.round(closest.zone.minX)},${Math.round(closest.zone.maxX)},${Math.round(closest.zone.minY)},${Math.round(closest.zone.maxY)}]`);
      }
    }
  }
  
  return false;
};

// 遊戲階段：build (準備) | invasion (入侵進行中)
let gamePhase = 'build';
// 資源系統
const resourceState = {
  manpower: 0,          // 準備階段：每秒人力產出；入侵階段：累積人力數量
  psy: 0,               // 與 buildSystem.resources.psy 同步顯示（主要消耗）
  days: 1,              // 目前天數 (第一關=1)
  scale: 0,             // 地下城規模指標
  manpowerPerSecond: 0, // 當前人力產出速度 (依據放置的人力資源建築)
};

// ================= A* 路徑規劃系統 =================
const pathfindingSystem = {
  gridSize: 16, // 網格大小
  cache: new Map(), // 路徑快取 "fromX,fromY,toX,toY" -> path
  cacheTimeout: 5000, // 快取5秒過期
  debug: false, // 關閉調試模式，避免性能問題
  
  // 性能統計
  stats: {
    pathRequests: 0,
    cacheHits: 0,
    pathCalculations: 0,
    averagePathLength: 0,
    maxSearchNodes: 0
  },
  
  // 將世界座標轉換為網格座標
  worldToGrid(x, y) {
    return {
      gx: Math.floor(x / this.gridSize),
      gy: Math.floor(y / this.gridSize)
    };
  },
  
  // 將網格座標轉換為世界座標
  gridToWorld(gx, gy) {
    return {
      x: gx * this.gridSize + this.gridSize / 2,
      y: gy * this.gridSize + this.gridSize / 2
    };
  },
  
  // 檢查網格點是否可通行（帶快取）
  walkabilityCache: new Map(),
  isWalkable(gx, gy) {
    const key = `${gx},${gy}`;
    
    // 檢查快取
    if (this.walkabilityCache.has(key)) {
      return this.walkabilityCache.get(key);
    }
    
    const worldPos = this.gridToWorld(gx, gy);
    const walkable = canOccupy(worldPos.x, worldPos.y);
    
    // 快取結果（限制快取大小）
    if (this.walkabilityCache.size > 1000) {
      const firstKey = this.walkabilityCache.keys().next().value;
      this.walkabilityCache.delete(firstKey);
    }
    this.walkabilityCache.set(key, walkable);
    
    return walkable;
  },
  
  // 清空可行走性快取（當地圖改變時調用）
  clearWalkabilityCache() {
    this.walkabilityCache.clear();
  },
  
  // 曼哈頓距離啟發式函數
  heuristic(gx1, gy1, gx2, gy2) {
    return Math.abs(gx1 - gx2) + Math.abs(gy1 - gy2);
  },
  
  // 獲取鄰居節點（8方向）
  getNeighbors(gx, gy) {
    const neighbors = [];
    const directions = [
      [-1, -1], [-1, 0], [-1, 1],
      [0, -1],           [0, 1],
      [1, -1],  [1, 0],  [1, 1]
    ];
    
    for (const [dx, dy] of directions) {
      const ngx = gx + dx;
      const ngy = gy + dy;
      
      if (this.isWalkable(ngx, ngy)) {
        // 對角移動需要額外檢查
        const isDiagonal = dx !== 0 && dy !== 0;
        if (isDiagonal) {
          // 確保對角移動的兩個相鄰格子也是可通行的
          if (!this.isWalkable(gx + dx, gy) || !this.isWalkable(gx, gy + dy)) {
            continue;
          }
        }
        
        const cost = isDiagonal ? 1.414 : 1.0; // 對角移動成本較高
        neighbors.push({ gx: ngx, gy: ngy, cost });
      }
    }
    
    return neighbors;
  },
  
  // A* 尋路算法（優化版）
  findPath(startX, startY, endX, endY) {
    this.stats.pathRequests++;
    
    const cacheKey = `${Math.floor(startX/4)*4},${Math.floor(startY/4)*4},${Math.floor(endX/4)*4},${Math.floor(endY/4)*4}`;
    
    // 檢查快取
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      if (performance.now() - cached.timestamp < this.cacheTimeout) {
        this.stats.cacheHits++;
        return cached.path;
      }
    }
    
    this.stats.pathCalculations++;
    
    const start = this.worldToGrid(startX, startY);
    const end = this.worldToGrid(endX, endY);
    
    // 如果起點或終點不可通行，返回空路徑
    if (!this.isWalkable(start.gx, start.gy) || !this.isWalkable(end.gx, end.gy)) {
      return [];
    }
    
    // 如果起點和終點很近，直接返回終點
    if (Math.abs(start.gx - end.gx) <= 1 && Math.abs(start.gy - end.gy) <= 1) {
      const endWorld = this.gridToWorld(end.gx, end.gy);
      return [endWorld];
    }
    
    const openSet = [];
    const closedSet = new Set();
    const gScore = new Map();
    const fScore = new Map();
    const cameFrom = new Map();
    
    const startKey = `${start.gx},${start.gy}`;
    const endKey = `${end.gx},${end.gy}`;
    
    openSet.push({ gx: start.gx, gy: start.gy, f: 0 });
    gScore.set(startKey, 0);
    fScore.set(startKey, this.heuristic(start.gx, start.gy, end.gx, end.gy));
    
    let searchedNodes = 0;
    const maxSearchNodes = 500; // 限制搜索範圍
    
    while (openSet.length > 0 && searchedNodes < maxSearchNodes) {
      searchedNodes++;
      
      // 找到 f 值最小的節點
      openSet.sort((a, b) => a.f - b.f);
      const current = openSet.shift();
      const currentKey = `${current.gx},${current.gy}`;
      
      // 到達目標
      if (currentKey === endKey) {
        const path = [];
        let curr = currentKey;
        
        while (cameFrom.has(curr)) {
          const [gx, gy] = curr.split(',').map(Number);
          const worldPos = this.gridToWorld(gx, gy);
          path.unshift(worldPos);
          curr = cameFrom.get(curr);
        }
        
        // 路徑簡化：移除冗餘點
        const simplifiedPath = this.simplifyPath(path);
        
        // 更新統計
        this.stats.averagePathLength = (this.stats.averagePathLength * (this.stats.pathCalculations - 1) + simplifiedPath.length) / this.stats.pathCalculations;
        this.stats.maxSearchNodes = Math.max(this.stats.maxSearchNodes, searchedNodes);
        
        // 快取結果
        this.cache.set(cacheKey, {
          path: simplifiedPath,
          timestamp: performance.now()
        });
        
        return simplifiedPath;
      }
      
      closedSet.add(currentKey);
      
      for (const neighbor of this.getNeighbors(current.gx, current.gy)) {
        const neighborKey = `${neighbor.gx},${neighbor.gy}`;
        
        if (closedSet.has(neighborKey)) continue;
        
        const tentativeGScore = gScore.get(currentKey) + neighbor.cost;
        
        if (!gScore.has(neighborKey) || tentativeGScore < gScore.get(neighborKey)) {
          cameFrom.set(neighborKey, currentKey);
          gScore.set(neighborKey, tentativeGScore);
          const fValue = tentativeGScore + this.heuristic(neighbor.gx, neighbor.gy, end.gx, end.gy);
          fScore.set(neighborKey, fValue);
          
          // 添加到開放集合
          if (!openSet.find(node => node.gx === neighbor.gx && node.gy === neighbor.gy)) {
            openSet.push({ gx: neighbor.gx, gy: neighbor.gy, f: fValue });
          }
        }
      }
    }
    
    // 沒有找到路徑
    return [];
  },
  
  // 路徑簡化：移除直線上的冗餘點
  simplifyPath(path) {
    if (path.length <= 2) return path;
    
    const simplified = [path[0]];
    
    for (let i = 1; i < path.length - 1; i++) {
      const prev = path[i - 1];
      const current = path[i];
      const next = path[i + 1];
      
      // 檢查三點是否共線
      const dx1 = current.x - prev.x;
      const dy1 = current.y - prev.y;
      const dx2 = next.x - current.x;
      const dy2 = next.y - current.y;
      
      // 向量叉積判斷是否共線
      const cross = dx1 * dy2 - dy1 * dx2;
      
      // 如果不共線，保留這個點
      if (Math.abs(cross) > 0.1) {
        simplified.push(current);
      }
    }
    
    simplified.push(path[path.length - 1]);
    return simplified;
  },
  
  // 清理過期的快取
  cleanCache() {
    const now = performance.now();
    for (const [key, value] of this.cache.entries()) {
      if (now - value.timestamp > this.cacheTimeout) {
        this.cache.delete(key);
      }
    }
  },
  
  // 獲取性能統計
  getStats() {
    return {
      ...this.stats,
      cacheSize: this.cache.size,
      walkabilityCacheSize: this.walkabilityCache.size,
      cacheHitRate: (this.stats.cacheHits / this.stats.pathRequests * 100).toFixed(1) + '%'
    };
  }
};

// 暴露到全域
window.pathfindingSystem = pathfindingSystem;

// ================= 敵軍系統 (改進版：使用 A* 尋路) =================
const enemySystem = {
  active: true,
  enemies: [], // isEnemy 角色引用
  spawnPoints: [],
  dayChecked: 0,
  debug: true,
  gameResult: 'ongoing', // ongoing | defeat | victory
  // 佔領系統
  occupyStartTime: null, // 開始佔領的時間戳
  // 分散生成系統
  pendingSpawns: [], // {position, spawnTime} 
  spawnTimer: 0,
  spawnInterval: 1.0, // 每隔1秒生成一隻
  getMainPlacement(){
    return buildSystem.placements.find(p=>p.structure.meta?.category==='main');
  },
  getMainCenter(){
    const m = this.getMainPlacement();
    return m? {x:m.position.x, y:m.position.y}: null;
  },
  recomputeSpawnPoints(){
    const main = this.getMainPlacement(); if(!main) return;
    const mainPos = main.position;
    const candidates = buildSystem.placements.filter(p=>['room','corridor'].includes(p.structure.meta?.category));
    const scored = candidates.map(p=>({p,d:Math.hypot(p.position.x-mainPos.x,p.position.y-mainPos.y)}))
      .sort((a,b)=>b.d-a.d);
    
    // 重生點數量：每4的倍數增長一次
    const day = resourceState.days;
    const spawnPointMultiplier = 1 + Math.floor((day - 1) / 4);
    const needed = Math.min(spawnPointMultiplier, scored.length);
    
    this.spawnPoints = scored.slice(0, needed).map(s=>({buildingId:s.p.id, position:{...s.p.position}}));
    
    if (this.debug) {
      console.log(`[Wave] 第${day}天 重生點倍數:${spawnPointMultiplier} 實際重生點:${this.spawnPoints.length}`);
      LOG.rate('enemy','spawnpoints',4000,'debug',`敵軍生成點: ${this.spawnPoints.length}`);
    }
  },
  computeTodayEnemyCount(){
    // 新的數量計算：天數與規模等級計算
    const day = resourceState.days;
    const scaleLevel = Math.ceil(day * 0.6);
    
    // 每天基本數量：第1天=3~4, 第2天=5~6, 第3天=8~9 等等
    let baseMin, baseMax;
    if (day === 1) {
      baseMin = 3; baseMax = 4;
    } else if (day === 2) {
      baseMin = 5; baseMax = 6;
    } else if (day === 3) {
      baseMin = 8; baseMax = 9;
    } else {
      // 之後每天遞增2-3隻
      baseMin = 8 + (day - 3) * 2;
      baseMax = 9 + (day - 3) * 3;
    }
    
    const count = Math.floor(Math.random() * (baseMax - baseMin + 1)) + baseMin;
    console.log(`[Wave] 第${day}天 規模等級:${scaleLevel} 生成敵軍:${count}隻`);
    return count;
  },
  ensureDailySpawns(){
    console.log(`[Enemy] ensureDailySpawns: dayChecked=${this.dayChecked}, currentDay=${resourceState.days}, active=${this.active}`);
    if (this.dayChecked === resourceState.days) return;
    this.dayChecked = resourceState.days;
    this.recomputeSpawnPoints();
    const toSpawn = this.computeTodayEnemyCount();
    console.log(`[Enemy] Day ${resourceState.days} 計劃生成敵軍 ${toSpawn}隻，生成點數量: ${this.spawnPoints.length}`);
    if (this.debug) LOG.log('enemy','info',`Day ${resourceState.days} 計劃生成敵軍 ${toSpawn}`);
    this.scheduleBatchSpawns(toSpawn);
  },
  // 安排分批生成
  scheduleBatchSpawns(count){
    this.pendingSpawns = [];
    for (let i = 0; i < count; i++) {
      const sp = this.pickSpawnPointWeighted();
      if (!sp) continue;
      const spawnTime = i * this.spawnInterval; // 第i隻在第i秒生成
      const position = {
        x: sp.position.x + (Math.random() * 32 - 16),
        y: sp.position.y + (Math.random() * 32 - 16)
      };
      this.pendingSpawns.push({ position, spawnTime });
    }
    this.spawnTimer = 0; // 重置計時器
    if (this.debug) LOG.log('enemy','debug',`已安排 ${this.pendingSpawns.length} 隻敵軍分散生成`);
  },
  pickSpawnPointWeighted(){
    if (!this.spawnPoints.length) return null;
    const main = this.getMainPlacement(); if(!main) return this.spawnPoints[0];
    const weights = this.spawnPoints.map(sp=>{ const d=Math.hypot(sp.position.x-main.position.x, sp.position.y-main.position.y); return {sp,w:d+1}; });
    const sum = weights.reduce((a,b)=>a+b.w,0); let r=Math.random()*sum;
    for (const it of weights){ if(r<it.w) return it.sp; r-=it.w; }
    return weights[0].sp;
  },
  spawnEnemies(count){
    for (let i=0;i<count;i++){
      const sp = this.pickSpawnPointWeighted(); if(!sp) return;
      const enemy = createEnemyCharacter(sp.position.x + (Math.random()*32-16), sp.position.y + (Math.random()*32-16), null);
      if (!enemy) continue;
      this.enemies.push(enemy); activeCharacters.push(enemy);
    }
  },
  // 處理分散生成
  updateSpawning(dt) {
    if (!this.pendingSpawns.length) return;
    
    this.spawnTimer += dt;
    
    // 檢查是否有敵軍該生成了
    for (let i = this.pendingSpawns.length - 1; i >= 0; i--) {
      const spawn = this.pendingSpawns[i];
      if (this.spawnTimer >= spawn.spawnTime) {
        // 生成敵軍
        const enemy = createEnemyCharacter(spawn.position.x, spawn.position.y, null);
        if (enemy) {
          this.enemies.push(enemy);
          activeCharacters.push(enemy);
        }
        // 從待生成列表移除
        this.pendingSpawns.splice(i, 1);
        
        if (this.debug) {
          LOG.log('enemy','debug',`生成敵軍 @ (${spawn.position.x.toFixed(1)}, ${spawn.position.y.toFixed(1)}) 剩餘: ${this.pendingSpawns.length}`);
        }
      }
    }
  },
  checkWinLose(){
    if (this.gameResult!=='ongoing') return;
    const mainCenter = this.getMainCenter(); if(!mainCenter) return;
    const occupyRadius = 48; // 佔領範圍從36擴大到48
    const occupyDuration = 3000; // 需要持續佔領3秒
    let anyEnemyAlive=false;
    
    // 檢查人力資源點是否被摧毀
    this.checkResourceDestruction();
    
    // 檢查是否有敵軍在佔領範圍內
    let enemiesInRange = 0;
    let currentTime = Date.now();
    
    for (const e of this.enemies){
      if(e && !e.dead){
        anyEnemyAlive=true;
        const d = Math.hypot(e.position.x-mainCenter.x, e.position.y-mainCenter.y);
        if (d <= occupyRadius){
          enemiesInRange++;
        }
      }
    }
    
    // 佔領判定邏輯
    if (enemiesInRange > 0) {
      // 初始化佔領計時器
      if (!this.occupyStartTime) {
        this.occupyStartTime = currentTime;
        buildSystem.statusMessage = `敵軍正在佔領主建築！(${enemiesInRange}個敵軍)`;
        buildSystem.statusLevel = 'illegal';
        
        // 記錄到戰鬥日誌
        if (typeof combatLog !== 'undefined') {
          combatLog.addMessage('warning', `⚠️ 敵軍開始佔領主建築！(${enemiesInRange}個敵軍)`);
        }
        
        if (this.debug) LOG.log('enemy','warn',`開始佔領計時，範圍內敵軍: ${enemiesInRange}`);
      } else {
        // 計算佔領時間
        const occupyTime = currentTime - this.occupyStartTime;
        const remainingTime = Math.max(0, occupyDuration - occupyTime);
        const seconds = Math.ceil(remainingTime / 1000);
        
        buildSystem.statusMessage = `敵軍佔領中！還有 ${seconds} 秒失敗 (${enemiesInRange}個敵軍)`;
        buildSystem.statusLevel = 'illegal';
        
        // 時間到了就失敗
        if (occupyTime >= occupyDuration) {
          this.gameResult='defeat';
          buildSystem.statusMessage = '敵軍成功佔領主建築，你失敗了！';
          buildSystem.statusLevel = 'illegal';
          
          // 記錄到戰鬥日誌
          if (typeof combatLog !== 'undefined') {
            combatLog.addMessage('death', '💀 主建築被敵軍佔領，防守失敗！');
          }
          
          // 顯示失敗面板
          showGameOver('敵軍成功佔領了主建築');
          
          if (this.debug) LOG.log('enemy','warn',`Game Over: defeat after ${occupyTime}ms occupation`);
          return;
        }
      }
    } else {
      // 沒有敵軍在範圍內，重置計時器
      if (this.occupyStartTime) {
        this.occupyStartTime = null;
        if (anyEnemyAlive) {
          buildSystem.statusMessage = '敵軍已離開主建築範圍';
          buildSystem.statusLevel = 'info';
          
          // 記錄到戰鬥日誌
          if (typeof combatLog !== 'undefined') {
            combatLog.addMessage('info', '✅ 敵軍離開主建築，佔領威脅解除');
          }
        }
        if (this.debug) LOG.log('enemy','info','佔領計時重置');
      }
    }
    // 勝利條件：所有敵軍死亡 且 沒有待生成的敵軍 且 遊戲還在進行中
    if (!anyEnemyAlive && this.pendingSpawns.length === 0 && this.gameResult === 'ongoing'){
      this.gameResult='victory';
      buildSystem.statusMessage = '本回合防守成功！';
      buildSystem.statusLevel = 'success';
      if (this.debug) {
        LOG.log('enemy','info',`Victory achieved! Enemies: ${this.enemies.length}, PendingSpawns: ${this.pendingSpawns.length}, AnyAlive: ${anyEnemyAlive}`);
      }
      
      // 顯示戰報並暫停遊戲
      showBattleReport();
    } else if (this.debug && this.active) {
      // 調試信息：顯示當前狀態
      const totalEnemies = activeCharacters.filter(c => c.isEnemy).length;
      if (totalEnemies === 0 && this.pendingSpawns.length === 0) {
        LOG.log('enemy','debug',`Victory check: anyAlive=${anyEnemyAlive}, pending=${this.pendingSpawns.length}, gameResult=${this.gameResult}, totalEnemies=${totalEnemies}`);
      }
    }
  },
  
  // 檢查人力資源點是否被敵軍摧毀
  checkResourceDestruction(){
    const resourceBuildings = buildSystem.placements.filter(p => 
      p.structure?.id === 'spawn-manpower' || 
      (p.structure?.meta?.category === 'functional-resource')
    );
    
    if (!resourceBuildings.length) return;
    
    const destructionRadius = 32; // 敵軍靠近此距離內摧毀資源點
    
    for (const resource of resourceBuildings) {
      // 檢查是否已經被標記為摧毀
      if (resource._destroyed) continue;
      
      // 檢查是否有敵軍靠近（所有敵軍都能摧毀資源點）
      for (const enemy of this.enemies) {
        if (enemy && !enemy.dead) {
          const distance = Math.hypot(
            enemy.position.x - resource.position.x,
            enemy.position.y - resource.position.y
          );
          
          if (distance <= destructionRadius) {
            // 摧毀資源點
            resource._destroyed = true;
            
            // 彈出訊息
            buildSystem.statusMessage = '人力資源點被摧毀了！';
            buildSystem.statusLevel = 'illegal';
            buildSystem.queueUpdate();
            
            // 記錄到戰報
            if (typeof combatLog !== 'undefined') {
              combatLog.addMessage('death', '人力資源點被敵軍摧毀！');
            }
            
            // 從建築列表移除（視覺上消失）
            const index = buildSystem.placements.indexOf(resource);
            if (index !== -1) {
              buildSystem.placements.splice(index, 1);
            }
            
            if (this.debug) {
              LOG.log('enemy', 'warn', `人力資源點在 (${resource.position.x}, ${resource.position.y}) 被摧毀`);
            }
            
            break; // 一個敵軍摧毀後就停止檢查其他敵軍
          }
        }
      }
    }
  },
  update(dt){
    if (gamePhase!=='invasion' || !this.active) return;
    this.ensureDailySpawns();
    this.updateSpawning(dt); // 處理分散生成
    this.checkWinLose();
  }
};
window.enemySystem = enemySystem;
window.debugEnemy = function(){
  const mainC = enemySystem.getMainCenter();
  console.log('[EnemyDebug]', enemySystem.enemies.map(e=>({
    id:e.id, 
    dead:e.dead, 
    pos:{...e.position}, 
    hp:`${e.hp}/${e.maxHp}`,
    shield:`${e.shield}/${e.maxShield}`,
    atk:e.atk,
    cooldown:e.attackCooldown.toFixed(2),
    state:e.state,
    dist: mainC? Math.hypot(e.position.x-mainC.x, e.position.y-mainC.y).toFixed(1):null
  })), 'result=', enemySystem.gameResult, 'pending spawns=', enemySystem.pendingSpawns.length);
  
  // 同時顯示友軍狀態
  const friends = activeCharacters.filter(c => !c.isEnemy && !c.dead);
  console.log('[FriendlyDebug]', friends.map(f=>({
    id:f.id,
    hp:`${f.hp}/${f.maxHp}`,
    shield:`${f.shield}/${f.maxShield}`,
    atk:f.atk,
    cooldown:f.attackCooldown.toFixed(2),
    state:f.state
  })));
};
// 針對各結構的規模權重，可日後外移成設定檔
const SCALE_WEIGHTS = {
  room: 10,
  'corridor': 4,
  'functional-spawn': 6,
  'functional-resource': 8,
  'functional-trap': 3,
  'utility': 0, // 堵口等工具結構不計入規模
  'main': 15
};
// 人力資源建築對應 id -> 每座建築每秒產出人力
const MANPOWER_SOURCE_IDS = {
  'spawn-manpower': 1.0 // 每座人力資源建築 1.0 人力/秒
};
try {
  LOG.log('core','info','Initializing build system...');
  registry = new StructureRegistry(structures);
  buildSystem = new BuildSystem({
    registry,
    resources: { psy: 200, reserve: 100, manpower: 100 }
  });
  
  // 讓 buildSystem 全域可用以便陷阱檢測
  window.buildSystem = buildSystem;
  
  ui = new BuildUI(document.getElementById("build-ui"), buildSystem, registry);
  
  // 添加調試控制
  window.togglePathfindingDebug = function() {
    pathfindingSystem.debug = !pathfindingSystem.debug;
    console.log('路徑調試模式:', pathfindingSystem.debug ? '開啟' : '關閉');
  };
  
  // 控制台便捷命令
  window.debugCommands = {
    showPaths: () => { pathfindingSystem.debug = true; console.log('路徑顯示已開啟'); },
    hidePaths: () => { pathfindingSystem.debug = false; console.log('路徑顯示已關閉'); },
    clearCache: () => { 
      pathfindingSystem.cache.clear(); 
      pathfindingSystem.clearWalkabilityCache();
      console.log('路徑快取已清空'); 
    },
    enemyStatus: () => { 
      console.log('=== 敵軍狀態 ===');
      const enemies = activeCharacters.filter(c => c.isEnemy);
      for (const enemy of enemies) {
        console.log(`${enemy.id}:`);
        console.log(`  位置: (${enemy.position.x.toFixed(1)}, ${enemy.position.y.toFixed(1)})`);
        console.log(`  狀態: ${enemy.state}`);
        console.log(`  當前建築ID: ${enemy.getCurrentBuildingId()}`);
        if (enemy.currentTarget) {
          console.log(`  目標: ${enemy.currentTarget.type}(${enemy.currentTarget.buildingId})`);
        }
        if (enemy.currentSubPath) {
          console.log(`  子路徑: ${enemy.currentSubPath.length} 個節點`);
          console.log(`  當前節點: ${enemy.subPathIndex || 0}/${enemy.currentSubPath.length}`);
          if (enemy.currentSubPath.length > 0) {
            const pathDesc = enemy.currentSubPath.map(n => `${n.type}(${n.buildingId})`).join(' -> ');
            console.log(`  路徑: ${pathDesc}`);
          }
        }
      }
    },
    pathStats: () => { 
      console.log('路徑規劃統計:', pathfindingSystem.getStats()); 
    },
    nodeInfo: () => {
      console.log('=== 巡邏節點信息 ===');
      console.log(`總節點數: ${friendlySpawnSystem.patrolNodes.length}`);
      const byType = {};
      friendlySpawnSystem.patrolNodes.forEach(n => {
        byType[n.type] = (byType[n.type] || 0) + 1;
      });
      console.log('按類型分佈:', byType);
      
      const mainNodes = friendlySpawnSystem.patrolNodes.filter(n => 
        n.type === 'center' && n.buildingId && 
        buildSystem.placements.find(p => p.id === n.buildingId && p.structure?.meta?.category === 'main')
      );
      console.log(`主建築節點: ${mainNodes.length}`);
      if (mainNodes.length > 0) {
        console.log(`主建築位置: (${mainNodes[0].x}, ${mainNodes[0].y})`);
      }
    },
    spawnTestEnemies: (count = 5) => {
      if (enemySystem.active) {
        enemySystem.scheduleBatchSpawns(count);
        console.log(`已安排生成 ${count} 個測試敵人`);
      } else {
        console.log('敵軍系統未啟用');
      }
    },
    resetPathStats: () => {
      pathfindingSystem.stats = {
        pathRequests: 0,
        cacheHits: 0,
        pathCalculations: 0,
        averagePathLength: 0,
        maxSearchNodes: 0
      };
      console.log('路徑統計已重置');
    },
    buildingGraph: () => {
      console.log('=== 建築連接圖 ===');
      if (buildingConnectivityGraph.adj.size === 0) {
        console.log('圖為空，嘗試重建...');
        buildingConnectivityGraph.rebuild();
      }
      for (const [buildingId, neighbors] of buildingConnectivityGraph.adj.entries()) {
        console.log(`${buildingId} -> [${Array.from(neighbors).join(', ')}]`);
      }
    }
  };
  
  console.log('調試命令可用:', Object.keys(window.debugCommands));
  
  // 初始化角色系統
  characterRegistry = new CharacterRegistry();
  // 初始化戰報系統
  combatLog.init();
  // 初次建立 walkable 區域（空集合允許執行，之後放置結構會再重建）
  if (typeof rebuildWalkableZones === 'function') rebuildWalkableZones();
  // 非同步載入角色 JSON (移除測試角色)
  (async () => {
    await characterRegistry.loadFromUrls([
      'characters/data/goblin.json',
      'characters/data/Adventurer.json',
      'characters/data/Minotaur.json'
    ]);
    // 移除測試角色，遊戲開始時不應該有角色
    // const brave = characterRegistry.createCharacter('brave');
    // const goblin = characterRegistry.createCharacter('goblin');
    // if (brave) { brave.position = { x: 0, y: 0 }; activeCharacters.push(brave); }
    // if (goblin) { goblin.position = { x: 180, y: 0 }; activeCharacters.push(goblin); }
  })();
  
  // 初始化時顯示主選單
  showMenu();
} catch (err) {
  reportError("Failed to initialize build UI", err);
  // fallback: if template exists, render it so user can at least see the panel
  try {
    const root = document.getElementById("build-ui");
    const tpl = document.getElementById("build-ui-template");
    if (root && tpl && tpl.content) {
      root.replaceChildren(tpl.content.cloneNode(true));
    }
  } catch (e) {
    console.error("Fallback render failed", e);
  }
}

// Phase control: Start Invasion button
const startBtn = document.getElementById('start-invasion-btn');
const devToggleBtn = document.getElementById('toggle-dev-btn');
const devPanelEl = document.getElementById('dev-panel');
const continueBtn = document.getElementById('continue-next-day');
if (startBtn) {
  startBtn.addEventListener('click', () => {
    if (gamePhase !== 'build') return;
    
    // 檢查是否有放置任何建築（除了主城）
    const playerBuildings = buildSystem.placements.filter(p => 
      p.structure.id !== 'main' && !p.meta?.locked
    );
    
    if (playerBuildings.length === 0) {
      buildSystem.statusMessage = '請先建造一些設施再開始遊戲！';
      buildSystem.statusLevel = 'illegal';
      buildSystem.queueUpdate();
      
      // 添加到戰鬥日誌
      combatLog.addMessage('warning', '⚠️ 尚未建造任何設施，無法開始遊戲');
      return;
    }
    
    gamePhase = 'invasion';
    document.body.dataset.phase = 'invasion';
    startBtn.disabled = true;
    startBtn.textContent = '入侵進行中';
    
    // 顯示戰報面板並添加入侵開始訊息
    combatLog.addMessage('spawn', '🚨 敵軍入侵開始！');
    
    // 切換到入侵階段：人力開始從 0 累積
    resourceState.manpower = 0;
    // 友軍生成：每個 spawn-common 生成點都生成一次
    if (!friendlySpawnSystem.didInitialSpawn) {
      spawnInitialWave();
      friendlySpawnSystem.didInitialSpawn = true;
      friendlySpawnSystem.timer = friendlySpawnSystem.cooldown; // 進入第一次 CD
    }
    // 結束建造交互
    buildSystem.setMode('view');
    buildSystem.ghost = null;
    buildSystem.statusMessage = '入侵開始！敵軍正在生成...';
    buildSystem.statusLevel = 'info';
    buildSystem.queueUpdate();
    
    // 啟動敵軍系統並確保當日生成
    enemySystem.active = true;
    enemySystem.ensureDailySpawns();
    
    console.log(`[Enemy] 第${resourceState.days}天入侵開始，敵軍系統已啟動`);
  });
}

// Battle Report continue button
if (continueBtn) {
  continueBtn.addEventListener('click', () => {
    continueToNextDay();
  });
}

// Game Over restart button
const restartBtn = document.getElementById('restart-game');
if (restartBtn) {
  restartBtn.addEventListener('click', () => {
    restartGame();
  });
}

// Main Menu buttons
const startGameBtn = document.getElementById('start-game-btn');
const showManualBtn = document.getElementById('show-manual-btn');
const closeManualBtn = document.getElementById('close-manual-btn');
const closeManualFooterBtn = document.getElementById('close-manual-footer-btn');

if (startGameBtn) {
  startGameBtn.addEventListener('click', () => {
    startGame();
  });
}

if (showManualBtn) {
  showManualBtn.addEventListener('click', () => {
    showManual();
  });
}

// 點擊背景關閉說明面板
const gameManualEl = document.getElementById('game-manual');
if (gameManualEl) {
  gameManualEl.addEventListener('click', (e) => {
    // 只有點擊背景（不是內容容器）時才關閉
    if (e.target === gameManualEl) {
      hideManual();
    }
  });
}

if (closeManualBtn) {
  closeManualBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hideManual();
  });
} else {
  console.warn('[Menu] 找不到 close-manual-btn 元素');
}

if (closeManualFooterBtn) {
  closeManualFooterBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    hideManual();
  });
} else {
  console.warn('[Menu] 找不到 close-manual-footer-btn 元素');
}

// Dev 模式切換與快捷鍵 F9
if (devToggleBtn) {
  devToggleBtn.addEventListener('click', () => toggleDevMode());
}
window.addEventListener('keydown', (e) => {
  if (e.key === 'F9') { 
    toggleDevMode(); 
  } else if (e.key === 'Escape') {
    // ESC鍵關閉說明面板
    const manualEl = document.getElementById('game-manual');
    if (manualEl && !manualEl.hidden) {
      hideManual();
    }
  }
});

function toggleDevMode() {
  const active = document.body.dataset.dev === 'true';
  if (active) {
    document.body.dataset.dev = 'false';
    if (devToggleBtn) devToggleBtn.setAttribute('aria-pressed', 'false');
  } else {
    document.body.dataset.dev = 'true';
    if (devToggleBtn) devToggleBtn.setAttribute('aria-pressed', 'true');
  }
}

// Dev 面板按鈕事件委派
if (devPanelEl) {
  devPanelEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-dev-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-dev-act');
    switch(act) {
      case 'spawn-friendly':
        spawnFriendlyUnit({ free: true });
        break;
      case 'skip-spawn-cd':
        friendlySpawnSystem.timer = 0;
        LOG.log('dev','info','已將友軍生成 CD 歸零');
        break;
      case 'add-psy':
        buildSystem.resources.psy += 50;
        buildSystem.queueUpdate();
        LOG.log('dev','info','+50 psy 現在 =', buildSystem.resources.psy);
        break;
      case 'recompute-path':
        recomputePatrolNodes();
        break;
      case 'log-placements':
        LOG.log('dev','info','placements', buildSystem.placements.map(p=>({id:p.id, struct:p.structureId, pos:p.position, cat:p.structure.meta?.category})));
        break;
      case 'toggle-spawn-debug':
        friendlySpawnSystem.debug = !friendlySpawnSystem.debug;
        LOG.log('dev','info','spawn debug =', friendlySpawnSystem.debug);
        break;
      case 'toggle-node-viz':
        friendlySpawnSystem.showNodes = !friendlySpawnSystem.showNodes;
        LOG.log('dev','info','節點可視化 =', friendlySpawnSystem.showNodes);
        break;
      case 'spawn-enemy':
        if (enemySystem.active) {
          enemySystem.recomputeSpawnPoints();
          enemySystem.spawnEnemies( Math.max(1, Math.floor(Math.random()*3)) );
        }
        break;
      case 'spawn-boss':
        const success = summonMinotaur();
        if (success) {
          LOG.log('dev','info','🐂 米諾陶召喚成功 (dev mode)');
        } else {
          LOG.log('dev','warn','❌ 米諾陶召喚失敗 - 檢查是否有Boss召喚陣');
        }
        break;
      case 'add-manpower':
        resourceState.manpower += 100;
        LOG.log('dev','info','+100 人力，現在 =', Math.floor(resourceState.manpower));
        break;
    }
  });
}

const camera = {
  x: 0,
  y: 0,
  scale: 1
};

let canvasSize = { width: 0, height: 0 };
let isPointerDown = false;
let isPanning = false;
let lastPointer = { x: 0, y: 0 };
let panStartCamera = { x: 0, y: 0 };
let hoveredPlacement = null;

function resizeCanvas() {
  const { innerWidth, innerHeight } = window;
  canvasSize = { width: innerWidth, height: innerHeight };
  canvas.width = innerWidth * devicePixelRatio;
  canvas.height = innerHeight * devicePixelRatio;
  canvas.style.width = `${innerWidth}px`;
  canvas.style.height = `${innerHeight}px`;
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
}

window.addEventListener("resize", resizeCanvas);
resizeCanvas();

function screenToWorld(x, y) {
  return invertCameraTransform(camera, { x, y }, canvasSize);
}

function worldToScreen(point) {
  return applyCameraTransform(camera, point, canvasSize);
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button === 2) {
    event.preventDefault();
  }
  if (event.target.closest("#build-ui")) return;
  canvas.setPointerCapture(event.pointerId);
  isPointerDown = true;
  lastPointer = { x: event.clientX, y: event.clientY };
  panStartCamera = { ...camera };
  const requiresPan = event.button === 1 || event.button === 2 || event.altKey || buildSystem.mode === "view";
  isPanning = requiresPan;
});

canvas.addEventListener("pointermove", (event) => {
  const screenPoint = { x: event.clientX, y: event.clientY };
  const worldPoint = screenToWorld(screenPoint.x, screenPoint.y);
  // update hovered placement for highlighting
  hoveredPlacement = buildSystem.getPlacementAt(worldPoint, 24);
  // also notify buildSystem so UI can render hover hints
  if (buildSystem.hoveredPlacement !== hoveredPlacement) {
    buildSystem.hoveredPlacement = hoveredPlacement;
    buildSystem.queueUpdate();
  }
  if (isPointerDown && isPanning) {
    const dx = screenPoint.x - lastPointer.x;
    const dy = screenPoint.y - lastPointer.y;
    camera.x = panStartCamera.x - dx / camera.scale;
    camera.y = panStartCamera.y - dy / camera.scale;
  } else if (buildSystem.ghost) {
    buildSystem.updateGhostPosition(worldPoint);
  }
});

canvas.addEventListener("pointerup", (event) => {
  if (event.target.closest("#build-ui")) return;
  if (!isPointerDown) return;
  const wasPanning = isPanning;
  isPointerDown = false;
  isPanning = false;
  canvas.releasePointerCapture(event.pointerId);
  const screenPoint = { x: event.clientX, y: event.clientY };
  const worldPoint = screenToWorld(screenPoint.x, screenPoint.y);
  if (event.button === 0 && !wasPanning) {
    if (buildSystem.mode === "build") {
      buildSystem.updateGhostPosition(worldPoint);
      buildSystem.attemptPlace();
    } else if (buildSystem.mode === 'delete') {
      const target = buildSystem.getPlacementAt(worldPoint, 24);
      if (target) {
        if (buildSystem.isLeaf(target)) {
          buildSystem.removePlacement(target.id);
          buildSystem.statusMessage = '已刪除該結構（資源已返還）';
          buildSystem.statusLevel = 'info';
          buildSystem.queueUpdate();
        } else {
          buildSystem.statusMessage = '無法刪除：該結構含有子項，請先刪除子項';
          buildSystem.statusLevel = 'illegal';
          buildSystem.queueUpdate();
        }
      }
    } else if (buildSystem.mode === 'move') {
      if (!buildSystem.movingPlacement) {
        const target = buildSystem.getPlacementAt(worldPoint, 24);
        if (target && buildSystem.isLeaf(target)) {
          if (target.meta?.locked) {
            buildSystem.statusMessage = '該結構為系統鎖定，無法移動';
            buildSystem.statusLevel = 'illegal';
            buildSystem.queueUpdate();
          } else {
            buildSystem.movingPlacement = target;
          }
          buildSystem.ghost = {
            structure: target.structure,
            position: { ...target.position },
            rotationIndex: target.rotationIndex,
            rotationDeg: target.rotationDeg,
            sockets: target.sockets.map(s => ({ ...s })),
            snappedTo: null,
            valid: true,
            reasons: []
          };
          buildSystem.removePlacement(target.id); // refund; re-consume on re-place
          buildSystem.statusMessage = '移動：選擇新位置放置';
          buildSystem.statusLevel = 'info';
          buildSystem.queueUpdate();
        } else if (target && !buildSystem.isLeaf(target)) {
          buildSystem.statusMessage = '無法移動：該結構有子項，先移除子項或選擇其他結構';
          buildSystem.statusLevel = 'illegal';
          buildSystem.queueUpdate();
        }
      } else {
        buildSystem.updateGhostPosition(worldPoint);
        if (buildSystem.ghost.valid) {
          buildSystem.attemptPlace();
          buildSystem.movingPlacement = null;
          buildSystem.statusMessage = '移動完成';
          buildSystem.statusLevel = 'info';
          buildSystem.queueUpdate();
        } else {
          buildSystem.statusMessage = '位置無效，無法移動';
          buildSystem.statusLevel = 'illegal';
          buildSystem.queueUpdate();
        }
      }
    }
  }
});

canvas.addEventListener("pointerleave", () => {
  isPointerDown = false;
  isPanning = false;
});

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  const zoomFactor = Math.exp(-event.deltaY * 0.001);
  // allow zooming out further (min scale 0.1 instead of 0.3)
  const nextScale = clamp(camera.scale * zoomFactor, 0.1, 3);
  const worldBefore = screenToWorld(event.clientX, event.clientY);
  camera.scale = nextScale;
  const worldAfter = screenToWorld(event.clientX, event.clientY);
  camera.x += worldBefore.x - worldAfter.x;
  camera.y += worldBefore.y - worldAfter.y;
});

window.addEventListener("keydown", (event) => {
  if (event.repeat) return;
  if (event.key === "r" || event.key === "R") {
    buildSystem.rotateGhost(1);
    event.preventDefault();
  } else if (event.key === "Escape") {
    // if currently moving an item, cancel the move and restore it
    if (buildSystem.mode === 'move' && buildSystem.movingPlacement) {
      buildSystem.cancelMove();
    } else {
      buildSystem.setMode("view");
    }
    event.preventDefault();
  } else if (event.key === "Enter") {
    buildSystem.attemptPlace();
    event.preventDefault();
  } else if (/^[1-9]$/.test(event.key)) {
    const index = Number(event.key) - 1;
    const structures = registry.all();
    if (structures[index]) {
      buildSystem.selectStructure(structures[index].id);
      event.preventDefault();
    }
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    buildSystem.save(camera);
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    buildSystem.load({ cameraSetter: (data) => Object.assign(camera, data) });
  }
});

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

buildSystem.load({ cameraSetter: (data) => Object.assign(camera, data) });

// 監聽建造狀態變更：若結構數量改變，標記巡邏節點需要重算
buildSystem.addEventListener('statechange', (e) => {
  // 粗略：任何 statechange 都標記 dirty（可加差異檢查）
  friendlySpawnSystem.patrolDirty = true;
  // 延後到下個 frame 等節點重算後再 rebuild graph（在 draw 觸發 recomputePatrolNodes 後）
  window._needGraphRebuild = true;
});

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function draw() {
  // 只在遊戲進行中更新和繪製
  if (gameState === 'playing') {
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastTimestamp) / 1000); // clamp 50ms
    lastTimestamp = now;

    updateCharacters(dt);
    updateEnemySystem(dt);
    updateResources(dt);
    updateFriendlySpawn(dt);
    updateMinotaurSummon(dt);
  
  // 定期清理路徑快取（每5秒一次）
  if (typeof pathfindingSystem !== 'undefined' && now % 5000 < dt * 1000) {
    pathfindingSystem.cleanCache();
  }
  
  // 更新戰鬥戰報系統
  if (typeof combatLog !== 'undefined') {
    combatLog.checkCombatStatus(dt);
  }

  ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    drawBackground();
    // 在建設相關模式（build/delete/move）下顯示網格線
    if (buildSystem.mode === 'build' || buildSystem.mode === 'delete' || buildSystem.mode === 'move') {
      drawGrid();
    }
    drawPlacements();
    drawCharacters();
    // 繪製敵人路徑（調試模式）
    drawEnemyPaths();
    // 在節點可視化模式下顯示巡邏節點
    if (friendlySpawnSystem.showNodes) {
      // 若結構變動標記了 dirty，這裡即時重算一次避免節點陣列為空而看不到
      if (friendlySpawnSystem.patrolDirty) {
        if (friendlySpawnSystem.debug) LOG.rate('patrol','dirty-recompute',2000,'debug','dirty -> 即時重算節點');
        recomputePatrolNodes();
      }
      if (window._needGraphRebuild && performance.now() - (window.lastGraphRebuildTime || 0) > 2000) {
        buildingConnectivityGraph.rebuild();
        window._needGraphRebuild = false;
        window.lastGraphRebuildTime = performance.now();
      }
      LOG.rate('viz','draw-attempt',3000,'trace','嘗試繪製巡邏節點 showNodes=', friendlySpawnSystem.showNodes);
      drawPatrolNodes();
    }
    if (buildSystem.mode === 'build' || (buildSystem.mode === 'move' && buildSystem.movingPlacement)) {
      drawGhost();
    }
  }
  requestAnimationFrame(draw);
}

function updateCharacters(dt) {
  // 更新所有角色
  for (const c of activeCharacters) {
    c.update(dt);
  }
  
  // 清理已死亡且死亡動畫播放完畢的角色
  for (let i = activeCharacters.length - 1; i >= 0; i--) {
    const c = activeCharacters[i];
    if (c.dead) {
      // 檢查死亡動畫是否播放完畢
      const dieAnim = c.animations['die'];
      const animComplete = !dieAnim || (dieAnim.currentFrame >= dieAnim.frames - 1);
      
      if (animComplete) {
        // 從敵軍列表移除（如果是敵軍）
        if (c.isEnemy && enemySystem.enemies) {
          const enemyIndex = enemySystem.enemies.indexOf(c);
          if (enemyIndex !== -1) {
            enemySystem.enemies.splice(enemyIndex, 1);
          }
        }
        
        // 從活躍角色列表移除
        activeCharacters.splice(i, 1);
        
        if (typeof LOG !== 'undefined') {
          LOG.log('combat', 'debug', `${c.name} (${c.isEnemy ? '敵軍' : '友軍'}) 已被清理`);
        }
      }
    }
  }
}

function updateEnemySystem(dt){
  if (typeof enemySystem !== 'undefined') enemySystem.update(dt);
}

// 建立敵軍角色（根據機率決定是 adventurer 還是 brave）
function createEnemyCharacter(x, y, forceType = null) {
  let characterType = forceType || 'adventurer'; // 預設是冒險者
  
  // 勇者生成規則：5的倍數回合有機會生成勇者
  const currentDay = resourceState.days;
  const scaleLevel = Math.ceil(currentDay * 0.6);
  
  if (!forceType && currentDay % 5 === 0) {
    // 5的倍數回合，檢查勇者生成
    const braveChance = scaleLevel * 0.1; // 規模等級 * 0.1 的機率
    const braveLimit = currentDay < 20 ? 1 : 999; // 20回前最多1隻，之後無限制
    
    // 檢查已經生成的勇者數量
    const existingBraves = enemySystem.enemies.filter(e => 
      e && !e.dead && (e.name === 'brave' || e.definition?.id === 'brave')
    ).length;
    
    if (Math.random() < braveChance && existingBraves < braveLimit) {
      characterType = 'brave';
      console.log(`[Wave] 第${currentDay}天 生成勇者！機率:${(braveChance*100).toFixed(1)}% 已有勇者:${existingBraves}/${braveLimit}`);
    }
  }
  
  // 取得角色定義
  const def = characterRegistry.definitions.get(characterType);
  if (!def){
    console.warn(`[Enemy] ${characterType} 定義尚未載入，改用 adventurer`);
    characterType = 'adventurer';
    const adventurerDef = characterRegistry.definitions.get('adventurer');
    if (!adventurerDef) {
      console.error('[Enemy] adventurer 定義也無法載入，無法生成敵軍');
      return null;
    }
  }
  
  const c = characterRegistry.createCharacter(characterType);
  
  // 確保敵軍生成位置在可行走區域內
  let spawnX = x;
  let spawnY = y;
  
  if (!canOccupy(x, y)) {
    // 如果指定位置不可行走，嘗試在附近找到可行走的位置
    let found = false;
    for (let radius = 16; radius <= 64; radius += 16) {
      for (let angle = 0; angle < 360; angle += 45) {
        const testX = x + Math.cos(angle * Math.PI / 180) * radius;
        const testY = y + Math.sin(angle * Math.PI / 180) * radius;
        
        if (canOccupy(testX, testY)) {
          spawnX = testX;
          spawnY = testY;
          found = true;
          break;
        }
      }
      if (found) break;
    }
    
    if (!found && enemySystem.debug) {
      console.warn(`[Enemy] 敵軍生成點 (${Math.round(x)}, ${Math.round(y)}) 及附近區域都不可行走，敵軍可能會被困住`);
    }
  }
  
  c.position.x = spawnX; 
  c.position.y = spawnY;
  c.isEnemy = true;
  c.aiType = 'enemy-chase';
  c.speed *= 0.9; // 敵軍稍微慢一點
  c.id = `enemy-${Date.now()}-${Math.floor(Math.random()*1000)}`;
  if (enemySystem && enemySystem.enemies && enemySystem.enemies.length === 0) {
    c.debugChase = true; // 首隻敵軍啟用詳細追擊除錯
  }
  
  console.log(`[EnemyDebug] 創建敵軍: ${c.id} at (${x},${y}) aiType=${c.aiType} speed=${c.speed}`);
  
  // 敵軍戰鬥屬性調整
  c.attackRange = 36; // 敵軍攻擊範圍稍大
  c.attackCooldownMax = 0.8 + Math.random() * 0.4; // 0.8-1.2秒冷卻
  c.atk = Math.floor(c.atk * 1.1); // 攻擊力稍高
  c.maxShield = Math.floor(c.maxHp * 0.2); // 20% HP 作為護盾
  c.shield = c.maxShield;
  
  // 移除生成戰報記錄，因為生成不算戰鬥行為
  // 記錄到戰報
  // if (typeof combatLog !== 'undefined') {
  //   combatLog.logSpawn(c);
  // }
  
  if (enemySystem.debug) LOG.log('enemy','debug',`生成敵軍 @ (${x.toFixed(1)},${y.toFixed(1)}) HP:${c.hp} Shield:${c.shield} ATK:${c.atk}`);
  return c;
}
window.createEnemyCharacter = createEnemyCharacter;

// 根據建築放置重新計算巡邏節點
function recomputePatrolNodes() {
  const nodes = [];
  const waypoints = []; // 輔助導航節點
  
  // 先取得所有堵口位置，用於過濾被封閉的節點
  const autoCaps = buildSystem.placements.filter(p => p.structure?.meta?.autoCap);
  
  function isPositionBlocked(x, y) {
    // 檢查位置是否被堵口覆蓋
    for (const cap of autoCaps) {
      const dist = Math.hypot(x - cap.position.x, y - cap.position.y);
      if (dist < 96) { // 堵口影響範圍
        return true;
      }
    }
    return false;
  }
  
  // 節點權重設定
  const getNodeWeight = (type) => {
    switch(type) {
      case 'center': return 1.0;      // 建築中心
      case 'zone': return 0.8;        // 區域中心  
      case 'entrance': return 1.2;    // 出入口（較重要）
      case 'edge': return 0.6;        // 邊界點
      default: return 1.0;
    }
  };
  
  for (const p of buildSystem.placements) {
    const cat = p.structure.meta?.category;
    if (cat === 'room' || cat === 'corridor' || cat === 'main') {
      // 主要節點：建築中心，強制為每個建築創建中心點
      const centerNode = { 
        x: p.position.x, y: p.position.y, 
        type: 'center', buildingId: p.id,
        weight: getNodeWeight('center'),
        currentMultiplier: 1.0,
        placement: p // 保存建築參考，便於除錯
      };
      
      // 即使被堵口封閉也要創建中心點，但標記為 blocked
      if (isPositionBlocked(p.position.x, p.position.y)) {
        centerNode.blocked = true;
        if (friendlySpawnSystem.debug) LOG.rate('patrol','center-blocked-'+p.id,10000,'debug',`建築中心被封閉但仍創建節點: ${p.id}`);
      }
      
      nodes.push(centerNode);
      
      // 輔助節點：房間和走廊使用完全相同的節點生成邏輯
      // 先取得 zones 或使用 AABB
      const zones = p.structure.meta?.overlayZones;
      let workingZones = [];
      
      if (Array.isArray(zones) && zones.length > 0) {
        // 使用 overlayZones 作為可行走區域
        workingZones = buildSystem.computeOverlayZoneAABBs(p, zones);
      } else {
        // 無 zones：使用建築 AABB 創建一個虛擬zone
        const aabb = p.aabb;
        workingZones = [{
          minX: aabb.minX,
          maxX: aabb.maxX,
          minY: aabb.minY,
          maxY: aabb.maxY
        }];
      }
      
      // 統一處理所有工作區域 - 房間和走廊使用完全相同的邏輯
      workingZones.forEach((zone, idx) => {
        const centerX = (zone.minX + zone.maxX) / 2;
        const centerY = (zone.minY + zone.maxY) / 2;
        
        // 添加區域中心點
        if (!isPositionBlocked(centerX, centerY)) {
          waypoints.push({ 
            x: centerX, y: centerY, 
            type: 'zone', buildingId: p.id, zone: idx,
            bounds: zone,
            weight: getNodeWeight('zone'),
            currentMultiplier: 1.0
          });
        }
        
        // 生成四方向入口節點（房間和走廊都用相同邏輯）
        const width = zone.maxX - zone.minX;
        const height = zone.maxY - zone.minY;
        const margin = Math.min(48, Math.min(width, height) * 0.3); // 動態調整內縮距離，最大48px
        
        // 生成更靠近中心的入口點，避免卡在門口
        const entrancePoints = [
          { x: centerX, y: zone.minY + margin, dir: 'top' },    // 上
          { x: centerX, y: zone.maxY - margin, dir: 'bottom' }, // 下
          { x: zone.minX + margin, y: centerY, dir: 'left' },  // 左
          { x: zone.maxX - margin, y: centerY, dir: 'right' }  // 右
        ];
        
        // 根據建築大小決定哪些入口點有效
        for (const point of entrancePoints) {
          let isValidEntrance = false;
          
          if (point.dir === 'top' || point.dir === 'bottom') {
            // 垂直入口：需要足夠的寬度
            isValidEntrance = width > margin * 2.5;
          } else {
            // 水平入口：需要足夠的高度
            isValidEntrance = height > margin * 2.5;
          }
          
          if (isValidEntrance && !isPositionBlocked(point.x, point.y)) {
            waypoints.push({ 
              x: point.x, y: point.y, 
              type: 'entrance', 
              buildingId: p.id,
              direction: point.dir,
              weight: getNodeWeight('entrance'),
              currentMultiplier: 1.0
            });
          }
        }
      });
    }
  }
  
  // 合併主要節點與輔助節點，並給每個節點分配 ID
  const allNodes = [...nodes, ...waypoints];
  allNodes.forEach((node, idx) => { node.id = idx; });

  // 為敵軍路徑系統：為靠近主建築的節點增加權重乘數
  const mainBuilding = buildSystem.placements.find(p => p.structure?.meta?.category === 'main');
  if (mainBuilding) {
    const mainCenter = { x: mainBuilding.position.x, y: mainBuilding.position.y };
    
    allNodes.forEach(node => {
      const distToMain = Math.hypot(node.x - mainCenter.x, node.y - mainCenter.y);
      
      // 距離主建築越近，權重乘數越高
      if (distToMain < 100) {
        node.currentMultiplier = (node.currentMultiplier || 1.0) * 3.0; // 很近：3倍權重
      } else if (distToMain < 200) {
        node.currentMultiplier = (node.currentMultiplier || 1.0) * 2.0; // 中等距離：2倍權重
      } else if (distToMain < 400) {
        node.currentMultiplier = (node.currentMultiplier || 1.0) * 1.5; // 較遠：1.5倍權重
      }
      // 超過400距離的節點保持原始權重
    });
  }

  // 簡化排序：依距離原點排序
  allNodes.sort((a, b) => (a.x * a.x + a.y * a.y) - (b.x * b.x + b.y * b.y));

  friendlySpawnSystem.patrolNodes = allNodes;
  friendlySpawnSystem.patrolDirty = false;
  
  // 節點更新完成後立即重建連接圖
  if (typeof buildingConnectivityGraph !== 'undefined') {
    buildingConnectivityGraph.rebuild();
  }
  // 併更新 walkable 區域快取
  if (typeof rebuildWalkableZones === 'function') rebuildWalkableZones();
  
  if (friendlySpawnSystem.debug) LOG.log('patrol','debug','nodes updated', { total: allNodes.length, centers: nodes.length, waypoints: waypoints.length, autoCaps: autoCaps.length });
}

// 友軍生成 / CD 管理
function updateFriendlySpawn(dt) {
  if (gamePhase !== 'invasion') return; // 只在入侵階段生成
  if (!friendlySpawnSystem.didInitialSpawn) return; // 入侵開始事件會觸發 initial spawn
  friendlySpawnSystem.timer -= dt;
  if (friendlySpawnSystem.timer <= 0) {
    // 嘗試生成
    const manpowerAvailable = Math.floor(resourceState.manpower);
    if (manpowerAvailable >= friendlySpawnSystem.costManpower) {
      const ok = spawnFriendlyUnit({ free: false });
      if (ok) {
        resourceState.manpower -= friendlySpawnSystem.costManpower;
        friendlySpawnSystem.timer = friendlySpawnSystem.cooldown;
      } else {
        // 生成失敗（可能沒有 spawn 點）稍後再試，短暫延遲 1 秒
        friendlySpawnSystem.timer = 1;
      }
    } else {
      // 人力不足：稍後再檢查 (每 1 秒重試)
      friendlySpawnSystem.timer = 1;
    }
  }
}

// 米諾陶召喚管理
function updateMinotaurSummon(dt) {
  if (gamePhase !== 'invasion') return; // 只在入侵階段能召喚
  if (!minotaurSummonSystem.enabled) return;
  
  // 清理死亡的米諾陶
  minotaurSummonSystem.activeMinotaurs = minotaurSummonSystem.activeMinotaurs.filter(m => 
    m.hp > 0 && activeCharacters.includes(m)
  );
  
  // 冷卻時間更新
  if (minotaurSummonSystem.timer > 0) {
    minotaurSummonSystem.timer -= dt;
  }
  
  // 檢查是否可以召喚
  const manpowerAvailable = Math.floor(resourceState.manpower);
  const canSummon = minotaurSummonSystem.timer <= 0 && 
                   manpowerAvailable >= minotaurSummonSystem.costManpower &&
                   (minotaurSummonSystem.hasEverSummoned || manpowerAvailable >= 100); // 首次需要滿100人力
  
  if (canSummon) {
    // 嘗試召喚米諾陶
    const success = summonMinotaur();
    if (success) {
      resourceState.manpower -= minotaurSummonSystem.costManpower;
      minotaurSummonSystem.timer = minotaurSummonSystem.cooldown;
      minotaurSummonSystem.hasEverSummoned = true;
      
      if (minotaurSummonSystem.debug) {
        console.log(`[Minotaur] 召喚成功！剩餘人力: ${Math.floor(resourceState.manpower)}, 冷卻: ${minotaurSummonSystem.cooldown}s`);
      }
    }
  }
}

function pickSpawnPoint() {
  // 取得所有 functional-spawn (common) 生成點
  const spawnList = buildSystem.placements.filter(p => p.structure.meta?.category === 'functional-spawn' && p.structure.meta?.spawnType === 'common');
  if (!spawnList.length) return null;
  
  // 多重生點輪替：下個生成點
  friendlySpawnSystem.lastUsedSpawnIndex = (friendlySpawnSystem.lastUsedSpawnIndex + 1) % spawnList.length;
  const selected = spawnList[friendlySpawnSystem.lastUsedSpawnIndex];
  
  if (friendlySpawnSystem.debug) {
    LOG.log('spawn','debug',`選擇生成點 ${friendlySpawnSystem.lastUsedSpawnIndex + 1}/${spawnList.length}`, selected.structureId, 'at', selected.position);
  }
  
  return selected;
}

function pickBossSummonPoint() {
  // 取得所有 boss 召喚陣
  const bossSummonList = buildSystem.placements.filter(p => 
    p.structure.meta?.category === 'functional-spawn' && 
    p.structure.meta?.spawnType === 'boss'
  );
  
  if (!bossSummonList.length) return null;
  
  // 隨機選擇一個boss召喚陣（如果有多個的話）
  const selected = bossSummonList[Math.floor(Math.random() * bossSummonList.length)];
  
  if (minotaurSummonSystem.debug) {
    console.log(`[Minotaur] 選擇Boss召喚陣: ${selected.structureId} at (${selected.position.x}, ${selected.position.y})`);
  }
  
  return selected;
}

function summonMinotaur() {
  const summonPoint = pickBossSummonPoint();
  if (!summonPoint) {
    if (minotaurSummonSystem.debug) {
      console.warn('[Minotaur] 沒有Boss召喚陣，無法召喚米諾陶');
    }
    return false;
  }
  
  // 路徑節點如果標記 dirty 重新計算
  if (friendlySpawnSystem.patrolDirty) {
    recomputePatrolNodes();
  }
  
  const minotaur = characterRegistry.createCharacter('minotaur');
  if (!minotaur) {
    console.error('[Minotaur] 無法創建米諾陶角色');
    return false;
  }
  
  // 確保召喚位置在可行走區域內
  let spawnX = summonPoint.position.x;
  let spawnY = summonPoint.position.y;
  let attempts = 0;
  
  // 嘗試在召喚點附近找到可行走的位置
  while (attempts < 10) {
    const testX = summonPoint.position.x + (Math.random() * 48 - 24);
    const testY = summonPoint.position.y + (Math.random() * 48 - 24);
    
    if (canOccupy(testX, testY)) {
      spawnX = testX;
      spawnY = testY;
      break;
    }
    attempts++;
  }
  
  if (attempts >= 10 && !canOccupy(spawnX, spawnY)) {
    if (minotaurSummonSystem.debug) {
      console.warn(`[Minotaur] 召喚點 (${Math.round(spawnX)}, ${Math.round(spawnY)}) 不在可行走區域內`);
    }
  }
  
  minotaur.position = { x: spawnX, y: spawnY };
  minotaur.aiType = 'patrol';
  minotaur.isEnemy = false; // 米諾陶是友軍
  minotaur.id = `minotaur-${Date.now()}`;
  
  // 米諾陶視覺屬性：更大的顯示尺寸
  minotaur.scale = 0.12; // 比普通角色大約70%（普通是0.07）
  
  // 米諾陶特殊屬性
  minotaur.attackRange = 40; // 更大的攻擊範圍
  minotaur.attackCooldownMax = 1.5; // 較長的攻擊間隔
  minotaur.speed *= 0.8; // 移動稍慢但更強力
  minotaur.maxShield = Math.floor(minotaur.maxHp * 0.3); // 30% HP 作為強力護盾
  minotaur.shield = minotaur.maxShield;
  
  // 指派巡邏路徑
  const path = friendlySpawnSystem.patrolNodes.length ? 
               friendlySpawnSystem.patrolNodes : 
               [{ x: summonPoint.position.x, y: summonPoint.position.y }];
  minotaur.setPatrolPath(path);
  
  activeCharacters.push(minotaur);
  minotaurSummonSystem.activeMinotaurs.push(minotaur);
  
  if (minotaurSummonSystem.debug) {
    console.log(`[Minotaur] 米諾陶召喚成功！HP:${minotaur.hp} Shield:${minotaur.shield} ATK:${minotaur.atk} 位置:(${Math.round(spawnX)}, ${Math.round(spawnY)})`);
  }
  
  return true;
}

// 戰報顯示和管理
function showBattleReport() {
  // 更新戰報面板數據
  const adventurersKilledEl = document.getElementById('adventurers-killed');
  const bravesKilledEl = document.getElementById('braves-killed');
  const trapDamageEl = document.getElementById('trap-damage');
  const psychicEarnedEl = document.getElementById('psychic-earned');
  
  if (adventurersKilledEl) adventurersKilledEl.textContent = battleReport.adventurersKilled;
  if (bravesKilledEl) bravesKilledEl.textContent = battleReport.bravesKilled;
  if (trapDamageEl) trapDamageEl.textContent = battleReport.trapDamageDealt;
  if (psychicEarnedEl) psychicEarnedEl.textContent = battleReport.psychicEarned;
  
  // 將獲得的靈能加到資源中
  buildSystem.resources.psy += battleReport.psychicEarned;
  buildSystem.queueUpdate();
  
  // 顯示戰報面板
  const battleReportEl = document.getElementById('battle-report');
  if (battleReportEl) {
    battleReportEl.hidden = false;
    battleReport.isVisible = true;
  }
  
  console.log(`[BattleReport] 戰報顯示 - 冒險者:${battleReport.adventurersKilled}, 勇者:${battleReport.bravesKilled}, 靈能:${battleReport.psychicEarned}`);
}

// 遊戲失敗面板顯示和管理
function showGameOver(defeatMessage = '敵軍成功佔領了主建築') {
  // 更新失敗訊息
  const defeatMessageEl = document.getElementById('defeat-message');
  if (defeatMessageEl) {
    defeatMessageEl.textContent = defeatMessage;
  }
  
  // 更新統計數據
  const survivedDaysEl = document.getElementById('survived-days');
  const totalKillsEl = document.getElementById('total-kills');
  
  if (survivedDaysEl) survivedDaysEl.textContent = resourceState.days;
  if (totalKillsEl) {
    const totalKills = battleReport.adventurersKilled + battleReport.bravesKilled;
    totalKillsEl.textContent = totalKills;
  }
  
  // 顯示失敗面板
  const gameOverEl = document.getElementById('game-over');
  if (gameOverEl) {
    gameOverEl.hidden = false;
  }
  
  console.log(`[GameOver] 遊戲失敗 - 天數:${resourceState.days}, 總擊殺:${battleReport.adventurersKilled + battleReport.bravesKilled}`);
}

function hideGameOver() {
  const gameOverEl = document.getElementById('game-over');
  if (gameOverEl) {
    gameOverEl.hidden = true;
  }
}

function restartGame() {
  // 隱藏失敗面板
  hideGameOver();
  
  // 完全重置遊戲狀態
  gamePhase = 'build';
  document.body.dataset.phase = 'build';
  
  // 清理所有角色
  for (let i = activeCharacters.length - 1; i >= 0; i--) {
    activeCharacters.splice(i, 1);
  }
  
  // 清理所有建築，只保留主城
  const mainBuilding = buildSystem.placements.find(p => 
    p.structure.id === 'main' || p.meta?.locked
  );
  buildSystem.placements = mainBuilding ? [mainBuilding] : [];
  
  // 重置資源狀態
  resourceState.days = 1;
  resourceState.manpower = 100;
  buildSystem.resources.psy = 100;
  buildSystem.resources.manpower = 100;
  
  // 重置戰報統計
  resetBattleReport();
  
  // 清理戰鬥日誌
  combatLog.clear();
  
  // 重置敵軍系統
  enemySystem.gameResult = 'ongoing';
  enemySystem.active = true;
  enemySystem.enemies = [];
  enemySystem.pendingSpawns = [];
  enemySystem.spawnPoints = [];
  enemySystem.occupyStartTime = null;
  enemySystem.dayChecked = 0;
  
  // 重置友軍系統
  friendlySpawnSystem.didInitialSpawn = false;
  friendlySpawnSystem.timer = 0;
  friendlySpawnSystem.lastSpawnAt = 0;
  friendlySpawnSystem.patrolDirty = true;
  
  // 重置米諾陶召喚系統
  minotaurSummonSystem.timer = 0;
  minotaurSummonSystem.activeMinotaurs = [];
  minotaurSummonSystem.hasEverSummoned = false;
  
  // 復原建築系統工具狀態
  buildSystem.setMode('view');
  buildSystem.selectedStructureId = null;
  buildSystem.clearGhost();
  buildSystem.hoveredPlacement = null;
  
  // 重置按鈕狀態
  const startBtn = document.getElementById('start-invasion-btn');
  if (startBtn) {
    startBtn.textContent = '開啟新的一天';
    startBtn.disabled = false;
  }
  
  // 更新狀態訊息
  buildSystem.statusMessage = '第 1 天準備階段 - 遊戲重新開始';
  buildSystem.statusLevel = 'info';
  buildSystem.queueUpdate();
  
  // 回到主選單
  showMenu();
  
  console.log(`[Game] 遊戲重新開始，回到主選單`);
}

// 主選單控制函數
function startGame() {
  gameState = 'playing';
  document.body.dataset.menu = 'false';
  
  // 確保遊戲狀態正確初始化
  gamePhase = 'build';
  document.body.dataset.phase = 'build';
  
  console.log('[Menu] 遊戲開始');
}

function showMenu() {
  gameState = 'menu';
  document.body.dataset.menu = 'true';
  
  console.log('[Menu] 顯示主選單');
}

function showManual() {
  const manualEl = document.getElementById('game-manual');
  if (manualEl) {
    manualEl.hidden = false;
    console.log('[Menu] 顯示遊戲說明');
  } else {
    console.error('[Menu] 找不到遊戲說明元素');
  }
}

function hideManual() {
  const manualEl = document.getElementById('game-manual');
  if (manualEl) {
    manualEl.hidden = true;
    console.log('[Menu] 隱藏遊戲說明');
  } else {
    console.error('[Menu] 找不到遊戲說明元素');
  }
}

function hideBattleReport() {
  const battleReportEl = document.getElementById('battle-report');
  if (battleReportEl) {
    battleReportEl.hidden = true;
    battleReport.isVisible = false;
  }
}

function resetBattleReport() {
  battleReport.adventurersKilled = 0;
  battleReport.bravesKilled = 0;
  battleReport.psychicEarned = 0;
  battleReport.trapDamageDealt = 0;
  battleReport.isVisible = false;
}

function continueToNextDay() {
  // 隱藏戰報
  hideBattleReport();
  
  // 重置戰報統計
  resetBattleReport();
  
  // 清理戰鬥日誌
  combatLog.clear();
  
  // 回到準備階段
  gamePhase = 'build';
  document.body.dataset.phase = 'build';
  
  // 清理所有角色（敵軍和友軍）
  for (let i = activeCharacters.length - 1; i >= 0; i--) {
    activeCharacters.splice(i, 1);
  }
  
  // 重置敵軍系統
  enemySystem.gameResult = 'ongoing';
  enemySystem.active = false;
  enemySystem.enemies = [];
  enemySystem.pendingSpawns = [];
  enemySystem.spawnPoints = [];
  enemySystem.occupyStartTime = null; // 重置佔領計時器
  enemySystem.dayChecked = 0; // 重置天數檢查
  
  // 重置友軍系統
  friendlySpawnSystem.didInitialSpawn = false;
  friendlySpawnSystem.timer = 0;
  friendlySpawnSystem.lastSpawnAt = 0;
  friendlySpawnSystem.patrolDirty = true;
  
  // 重置米諾陶召喚系統
  minotaurSummonSystem.timer = 0;
  minotaurSummonSystem.activeMinotaurs = [];
  
  // 復原建築系統工具狀態
  buildSystem.setMode('view');
  buildSystem.selectedStructureId = null;
  buildSystem.clearGhost();
  buildSystem.hoveredPlacement = null;
  
  // 更新按鈕文字
  const startBtn = document.getElementById('start-invasion-btn');
  if (startBtn) {
    startBtn.textContent = '開啟新的一天';
    startBtn.disabled = false;
  }
  
  // 增加天數
  resourceState.days++;
  
  // 更新狀態訊息
  buildSystem.statusMessage = `第 ${resourceState.days} 天準備階段`;
  buildSystem.statusLevel = 'info';
  buildSystem.queueUpdate();
  
  console.log(`[Game] 進入第 ${resourceState.days} 天準備階段`);
}

// 初始波次：每個生成點都生成一隻友軍
function spawnInitialWave() {
  const spawnList = buildSystem.placements.filter(p => p.structure.meta?.category === 'functional-spawn' && p.structure.meta?.spawnType === 'common');
  if (!spawnList.length) {
    if (friendlySpawnSystem.debug) console.warn('[Spawn] 沒有生成點，無法進行初始生成');
    return 0;
  }
  
  let spawnCount = 0;
  for (let i = 0; i < spawnList.length; i++) {
    const spawnPlacement = spawnList[i];
    
    // 路徑節點如果標記 dirty 重新計算
    if (friendlySpawnSystem.patrolDirty) {
      recomputePatrolNodes();
    }
    
    const c = characterRegistry.createCharacter('goblin'); // 暫用 goblin 當友軍
    if (!c) continue;
    
    c.position = { 
      x: spawnPlacement.position.x + (Math.random() * 32 - 16), 
      y: spawnPlacement.position.y + (Math.random() * 32 - 16) 
    };
    c.aiType = 'patrol';
    c.isEnemy = false; // 明確標記為友軍
    
    // 友軍戰鬥屬性調整
    c.attackRange = 32;
    c.attackCooldownMax = 0.6 + Math.random() * 0.6; // 0.6-1.2秒冷卻
    c.maxShield = Math.floor(c.maxHp * 0.1); // 10% HP 作為護盾
    c.shield = c.maxShield;
    
    // 指派巡邏路徑：若沒節點用生成點中心
    const path = friendlySpawnSystem.patrolNodes.length ? friendlySpawnSystem.patrolNodes : [{ x: spawnPlacement.position.x, y: spawnPlacement.position.y }];
    c.setPatrolPath(path);
    activeCharacters.push(c);
    spawnCount++;
  }
  
  if (friendlySpawnSystem.debug) {
    LOG.log('spawn','info',`初始波次：${spawnCount} 隻友軍 / spawn點 ${spawnList.length}`);
  }
  
  return spawnCount;
}

function spawnFriendlyUnit({ free = false } = {}) {
  const spawnPlacement = pickSpawnPoint();
  if (!spawnPlacement) {
    if (friendlySpawnSystem.debug) console.warn('[Spawn] 沒有小兵生成點 spawn-common，可放置後才會生成');
    return false;
  }
  // 路徑節點如果標記 dirty 重新計算
  if (friendlySpawnSystem.patrolDirty) {
    recomputePatrolNodes();
  }
  const c = characterRegistry.createCharacter('goblin'); // 友軍是哥布林
  if (!c) return false;
  
  // 確保生成位置在可行走區域內
  let spawnX = spawnPlacement.position.x;
  let spawnY = spawnPlacement.position.y;
  let attempts = 0;
  
  // 嘗試在生成點附近找到可行走的位置
  while (attempts < 10) {
    const testX = spawnPlacement.position.x + (Math.random() * 32 - 16);
    const testY = spawnPlacement.position.y + (Math.random() * 32 - 16);
    
    if (canOccupy(testX, testY)) {
      spawnX = testX;
      spawnY = testY;
      break;
    }
    attempts++;
  }
  
  // 如果無法找到隨機位置，使用原始生成點位置
  if (attempts >= 10 && !canOccupy(spawnX, spawnY)) {
    if (friendlySpawnSystem.debug) {
      console.warn(`[Spawn] 生成點 (${Math.round(spawnX)}, ${Math.round(spawnY)}) 不在可行走區域內，單位可能會被困住`);
    }
  }
  
  c.position = { x: spawnX, y: spawnY };
  c.aiType = 'patrol';
  c.isEnemy = false; // 明確標記為友軍
  
  // 友軍戰鬥屬性調整
  c.attackRange = 32;
  c.attackCooldownMax = 0.6 + Math.random() * 0.6; // 0.6-1.2秒冷卻
  c.maxShield = Math.floor(c.maxHp * 0.1); // 10% HP 作為護盾
  c.shield = c.maxShield;
  
  // 移除生成戰報記錄，因為生成不算戰鬥行為
  // 記錄到戰報（只在入侵階段）
  // if (typeof combatLog !== 'undefined' && gamePhase === 'invasion') {
  //   combatLog.logSpawn(c);
  // }
  
  // 指派巡邏路徑：若沒節點用生成點中心
  const path = friendlySpawnSystem.patrolNodes.length ? friendlySpawnSystem.patrolNodes : [{ x: spawnPlacement.position.x, y: spawnPlacement.position.y }];
  c.setPatrolPath(path);
  activeCharacters.push(c);
  if (friendlySpawnSystem.debug) LOG.log('spawn','debug',`友軍生成 (${c.id}) HP:${c.hp} Shield:${c.shield} ATK:${c.atk}`, c.position, 'path nodes:', path.length, free ? '(free)' : '');
  return true;
}

// 碰撞檢測：檢查從 A 到 B 的直線是否穿過任何建築 AABB
function isPathBlocked(fromPos, toPos) {
  // 簡化線段 vs AABB 碰撞檢測
  const dx = toPos.x - fromPos.x;
  const dy = toPos.y - fromPos.y;
  const steps = Math.max(Math.abs(dx), Math.abs(dy));
  if (steps < 1) return false;
  
  const stepX = dx / steps;
  const stepY = dy / steps;
  
  // 檢查路徑上的點是否在建築內
  for (let i = 0; i <= steps; i += 4) { // 每4像素檢查一次
    const checkX = fromPos.x + stepX * i;
    const checkY = fromPos.y + stepY * i;
    
    for (const p of buildSystem.placements) {
      // 忽略可穿過的結構
      if (p.structure.rules?.allowOverlap || p.structure.meta?.autoCap) continue;
      
      const aabb = p.aabb;
      const margin = 16; // 角色半徑容忍
      if (checkX >= (aabb.minX + margin) && checkX <= (aabb.maxX - margin) &&
          checkY >= (aabb.minY + margin) && checkY <= (aabb.maxY - margin)) {
        
        // 檢查是否在允許行走的 overlayZones 內
        const zones = p.structure.meta?.overlayZones;
        if (zones && zones.length > 0) {
          const rotatedZones = buildSystem.computeOverlayZoneAABBs(p, zones);
          let insideWalkableZone = false;
          for (const zone of rotatedZones) {
            if (checkX >= zone.minX && checkX <= zone.maxX &&
                checkY >= zone.minY && checkY <= zone.maxY) {
              insideWalkableZone = true;
              break;
            }
          }
          if (!insideWalkableZone) return true; // 被阻擋
        } else {
          return true; // 被建築阻擋
        }
      }
    }
  }
  return false;
}

// 尋找繞行路徑：若直線被阻擋，找最近的 waypoint
window.findDetourPath = function(fromPos, targetPos, allNodes) {
  // 直線可行？
  if (!isPathBlocked(fromPos, targetPos)) {
    return [targetPos];
  }
  
  // 找最近的未阻擋 waypoint
  let bestWaypoint = null;
  let minDist = Infinity;
  
  for (const node of allNodes) {
    if (node.type === 'center') continue; // 跳過建築中心（可能被阻擋）
    const distToWaypoint = Math.hypot(node.x - fromPos.x, node.y - fromPos.y);
    const distWaypointToTarget = Math.hypot(targetPos.x - node.x, targetPos.y - node.y);
    const totalDist = distToWaypoint + distWaypointToTarget;
    
    if (totalDist < minDist && !isPathBlocked(fromPos, node) && !isPathBlocked(node, targetPos)) {
      minDist = totalDist;
      bestWaypoint = node;
    }
  }
  
  if (bestWaypoint) {
    return [bestWaypoint, targetPos];
  } else {
    // 找不到繞行路徑，原地待命
    return [fromPos];
  }
}

// 權重管理函數
window.patrolWeightManager = {
  // 降低節點權重乘數
  decreaseNodeWeight(nodeId) {
    const node = friendlySpawnSystem.patrolNodes.find(n => n.id === nodeId);
    if (node) {
      node.currentMultiplier = Math.max(0.1, node.currentMultiplier - 0.3); // 最低 0.1
      this.checkResetWeights();
    }
  },
  
  // 檢查是否需要重置權重
  checkResetWeights() {
    const nodes = friendlySpawnSystem.patrolNodes;
    const allLow = nodes.every(n => n.currentMultiplier <= 0.2);
    if (allLow) {
      if (friendlySpawnSystem.debug) LOG.log('patrol','debug','重置所有節點權重');
      nodes.forEach(n => n.currentMultiplier = 1.0);
    }
  },
  
  // 檢查節點是否為死路（被堵口包圍）
  isDeadEnd(node) {
    const autoCaps = buildSystem.placements.filter(p => p.structure?.meta?.autoCap);
    let blockedDirections = 0;
    const directions = [
      { dx: 50, dy: 0 },   // 右
      { dx: -50, dy: 0 },  // 左  
      { dx: 0, dy: 50 },   // 下
      { dx: 0, dy: -50 }   // 上
    ];
    
    for (const dir of directions) {
      const checkX = node.x + dir.dx;
      const checkY = node.y + dir.dy;
      
      for (const cap of autoCaps) {
        const dist = Math.hypot(checkX - cap.position.x, checkY - cap.position.y);
        if (dist < 80) {
          blockedDirections++;
          break;
        }
      }
    }
    
    // 如果 3 個以上方向被堵住，視為死路
    return blockedDirections >= 3;
  },
  
  // 獲取鄰近節點（優先跨建築移動）
  getNeighborNodes(currentPos, currentBuildingId, maxDistance = 300) {
    const nodes = friendlySpawnSystem.patrolNodes.filter(n => !this.isDeadEnd(n));
    const neighbors = [];
    
    for (const node of nodes) {
      const dist = Math.hypot(node.x - currentPos.x, node.y - currentPos.y);
      if (dist <= maxDistance) {
        let priority = 1.0;
        
        // 跨建築移動加權：不同建築 = 優先級更高
        if (node.buildingId !== currentBuildingId) {
          priority *= 2.0; // 跨建築權重加倍
        }
        
        // 出入口節點額外加權（更容易跨建築）
        if (node.type === 'entrance') {
          priority *= 1.5;
        }
        
        // 距離懲罰：越遠權重越低
        const distancePenalty = Math.max(0.3, 1.0 - (dist / maxDistance) * 0.7);
        priority *= distancePenalty;
        
        neighbors.push({ node, distance: dist, priority });
      }
    }
    
    return neighbors.sort((a, b) => b.priority - a.priority);
  },
  
  // 基於權重隨機選擇下個節點（偏向跨建築）
  selectRandomNeighbor(currentPos, currentBuildingId) {
    const neighbors = this.getNeighborNodes(currentPos, currentBuildingId);
    if (!neighbors.length) return null;
    
    // 計算權重總和（包含跨建築加權）
    let totalWeight = 0;
    for (const neighbor of neighbors) {
      const baseWeight = neighbor.node.weight * neighbor.node.currentMultiplier;
      const finalWeight = baseWeight * neighbor.priority;
      totalWeight += Math.max(0.1, finalWeight);
    }
    
    if (totalWeight <= 0) return neighbors[0].node; // 回退
    
    // 輪盤賭選擇
    let random = Math.random() * totalWeight;
    for (const neighbor of neighbors) {
      const baseWeight = neighbor.node.weight * neighbor.node.currentMultiplier;
      const finalWeight = Math.max(0.1, baseWeight * neighbor.priority);
      random -= finalWeight;
      if (random <= 0) {
        if (friendlySpawnSystem.debug && neighbor.node.buildingId !== currentBuildingId) {
          LOG.rate('patrol','cross-'+currentBuildingId+'-'+neighbor.node.buildingId,3000,'debug',`跨建築移動 ${currentBuildingId} → ${neighbor.node.buildingId}`);
        }
        return neighbor.node;
      }
    }
    
    return neighbors[0].node; // 回退
  }
};

function updateResources(dt) {
  // 重新計算 manpower 產出速度（只在建造時或有變動可優化，暫時每 frame 簡化）
  let manpowerRate = 0;
  for (const p of buildSystem.placements) {
    if (MANPOWER_SOURCE_IDS[p.structureId]) {
      manpowerRate += MANPOWER_SOURCE_IDS[p.structureId];
    }
  }
  resourceState.manpowerPerSecond = manpowerRate;
  
  // 人力邏輯：準備階段顯示每秒產出；入侵階段累積數量
  if (gamePhase === 'build') {
    // 準備階段：顯示每秒產出速度，不累積
    resourceState.manpower = resourceState.manpowerPerSecond;
  } else {
    // 入侵階段：開始累積人力
    resourceState.manpower += manpowerRate * dt;
  }
  
  // 同步 psy (來自 buildSystem)
  resourceState.psy = buildSystem.resources.psy;
  // 同步 manpower 到 buildSystem 用於顯示
  buildSystem.resources.manpower = Math.floor(resourceState.manpower);
  // 計算規模：加總各結構權重
  let scaleSum = 0;
  for (const p of buildSystem.placements) {
    const cat = p.structure.meta?.category;
    const weightKey = cat === 'corridor' ? 'corridor' : (cat || p.structure.id);
    const w = SCALE_WEIGHTS[weightKey] || SCALE_WEIGHTS[p.structure.id] || 0;
    scaleSum += w;
  }
  resourceState.scale = Math.round(scaleSum);
  // 更新 UI
  const fmtManpower = ()=> {
    if (gamePhase === 'build') {
      return `${resourceState.manpower.toFixed(1)}/s`;
    } else {
      return Math.floor(resourceState.manpower).toString();
    }
  };
  const elMan = document.getElementById('res-manpower');
  const elPsy = document.getElementById('res-psy');
  const elDays = document.getElementById('res-days');
  const elScale = document.getElementById('res-scale');
  if (elMan) elMan.textContent = fmtManpower();
  if (elPsy) elPsy.textContent = `${resourceState.psy}`;
  if (elDays) elDays.textContent = `${resourceState.days}`;
  if (elScale) elScale.textContent = `${resourceState.scale}`;
}

function drawCharacters() {
  for (const c of activeCharacters) {
    c.draw(ctx, camera, worldToScreen);
  }
}

// 繪製敵人路徑用於調試（簡化版）
function drawEnemyPaths() {
  if (!pathfindingSystem.debug) return;
  
  try {
    const enemies = activeCharacters.filter(c => c.isEnemy);
    
    // 限制同時顯示的敵人數量，避免性能問題
    for (let i = 0; i < Math.min(enemies.length, 5); i++) {
      const enemy = enemies[i];
      if (!enemy) continue;
      
      ctx.save();
      
      // 繪製敵人位置
      const enemyScreen = worldToScreen(enemy.position.x, enemy.position.y);
      ctx.fillStyle = 'rgba(255, 0, 0, 0.8)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(enemyScreen.x, enemyScreen.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      
      // 繪製簡單的目標線
      if (enemy.currentTarget) {
        const targetScreen = worldToScreen(enemy.currentTarget.x, enemy.currentTarget.y);
        
        ctx.strokeStyle = 'rgba(255, 193, 7, 0.6)';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 5]);
        
        ctx.beginPath();
        ctx.moveTo(enemyScreen.x, enemyScreen.y);
        ctx.lineTo(targetScreen.x, targetScreen.y);
        ctx.stroke();
        ctx.setLineDash([]);
        
        // 繪製目標點
        ctx.fillStyle = 'rgba(255, 193, 7, 0.8)';
        ctx.beginPath();
        ctx.arc(targetScreen.x, targetScreen.y, 6, 0, Math.PI * 2);
        ctx.fill();
      }
      
      ctx.restore();
    }
  } catch (error) {
    console.warn('[DrawPaths] 路徑繪製錯誤:', error);
  }
}

function drawPatrolNodes() {
  const nodes = friendlySpawnSystem.patrolNodes;
  if (!nodes || nodes.length === 0) {
    LOG.rate('viz','no-nodes',5000,'debug','沒有巡邏節點可顯示');
    return;
  }
  // 低頻統計輸出：每 5 秒一次
  LOG.rate('viz','draw-summary',5000,'trace',`繪製節點 ${nodes.length}`);
  ctx.save();
  for (const node of nodes) {
    const screenPos = worldToScreen(node.x, node.y);
    let color, size;
    switch (node.type) {
      case 'center': color = '#00ff00'; size = 8; break;
      case 'entrance': color = '#ff8800'; size = 6; break;
      case 'zone': color = '#0088ff'; size = 4; break;
      case 'edge': color = '#ff0088'; size = 4; break;
      default: color = '#ffffff'; size = 4;
    }
    ctx.beginPath();
    ctx.arc(screenPos.x, screenPos.y, size, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '10px Arial'; ctx.textAlign = 'center';
    ctx.fillText(`${node.id}`, screenPos.x, screenPos.y - size - 2);
    if (node.weight !== undefined && node.currentMultiplier !== undefined) {
      const weight = (node.weight * node.currentMultiplier).toFixed(1);
      ctx.fillText(`${weight}`, screenPos.x, screenPos.y + size + 12);
    }
    ctx.font = '8px Arial'; ctx.fillStyle = '#cccccc';
    if (node.buildingId) {
      const shortId = node.buildingId.split('-').pop().substring(0,4);
      ctx.fillText(shortId, screenPos.x, screenPos.y + size + 22);
    }
  }
  // 圖例（不必每個 frame 重覆輸出 log）
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(10, 10, 180, 100);
  ctx.font = '12px Arial'; ctx.textAlign = 'left';
  const legend = [
    { color: '#00ff00', text: '綠色: 建築中心 (center)' },
    { color: '#ff8800', text: '橙色: 出入口 (entrance)' },
    { color: '#0088ff', text: '藍色: 區域 (zone)' },
    { color: '#ff0088', text: '粉色: 邊界 (edge)' }
  ];
  legend.forEach((item,i)=>{
    ctx.fillStyle = item.color; ctx.fillText('●', 15, 25 + i*18);
    ctx.fillStyle = '#ffffff'; ctx.fillText(item.text, 25, 25 + i*18);
  });
  ctx.restore();
}

function drawBackground() {
  // Fixed screen-space tiled background
  const bgStruct = registry.get('background');
  if (!bgStruct) return;
  const sprite = registry.ensureSprite(bgStruct);
  if (!sprite || !sprite.complete || sprite.naturalWidth === 0) return;
  // Scale tile smaller to avoid giant blocks; adjust here
  const TILE_SCALE = 0.5; // 0.5 = half size, tweak as needed
  const tw = Math.max(1, Math.floor(sprite.naturalWidth * TILE_SCALE));
  const th = Math.max(1, Math.floor(sprite.naturalHeight * TILE_SCALE));

  // Build (or reuse) a cached scaled tile canvas for crisp repeating
  if (!drawBackground._cache || drawBackground._cache.key !== `${tw}x${th}`) {
    const off = document.createElement('canvas');
    off.width = tw; off.height = th;
    const octx = off.getContext('2d');
    if (octx) {
      octx.imageSmoothingEnabled = false;
      octx.drawImage(sprite, 0, 0, tw, th);
    }
    drawBackground._cache = { key: `${tw}x${th}`, canvas: off };
  }
  const tileCanvas = drawBackground._cache.canvas;
  const pattern = ctx.createPattern(tileCanvas, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
  ctx.restore();
}

function drawGrid() {
  const baseGrid = 24;
  const scaledGrid = baseGrid * camera.scale;
  if (scaledGrid < 4) return;
  ctx.save();
  // line width should scale with camera so grid lines remain visually consistent
  ctx.lineWidth = Math.max(0.4, 1.2 * camera.scale);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";

  const startX = -camera.x * camera.scale + canvasSize.width / 2;
  const startY = -camera.y * camera.scale + canvasSize.height / 2;

  const offsetX = startX % scaledGrid;
  const offsetY = startY % scaledGrid;

  for (let x = offsetX; x < canvasSize.width; x += scaledGrid) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvasSize.height);
    ctx.stroke();
  }

  for (let y = offsetY; y < canvasSize.height; y += scaledGrid) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvasSize.width, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPlacements() {
  const snapshot = buildSystem.getSnapshot();
  // 在建設相關模式下顯示 sockets 和 outlines
  const showSockets = (buildSystem.mode === 'build' || buildSystem.mode === 'delete' || buildSystem.mode === 'move');
  const showOutlines = (buildSystem.mode === 'build' || buildSystem.mode === 'delete' || buildSystem.mode === 'move');
  for (const placement of snapshot.placements) {
    if (buildSystem.mode === 'build' && placement.structure?.meta?.autoCap) continue;
    let outlineColor = showOutlines ? 'rgba(79, 209, 197, 0.8)' : 'rgba(0,0,0,0)';
    if (showOutlines) {
      if (hoveredPlacement && hoveredPlacement.id === placement.id) {
        const isLeaf = buildSystem.isLeaf(placement);
        if (!isLeaf && (buildSystem.mode === 'delete' || buildSystem.mode === 'move')) {
          outlineColor = 'rgba(255,160,60,0.85)';
        } else {
          outlineColor = 'rgba(250, 215, 70, 0.95)';
        }
      } else if (snapshot.mode === 'delete' && buildSystem.isLeaf(placement)) {
        outlineColor = 'rgba(245,101,101,0.9)';
      } else if (snapshot.mode === 'move' && buildSystem.isLeaf(placement)) {
        outlineColor = 'rgba(104,211,145,0.9)';
      }
    }
    drawStructure(placement.structure, placement.position, placement.rotationDeg, {
      opacity: 1,
      sockets: showSockets,
      outlineColor
    });
  }
}

// Local compatibility check (mirrors BuildSystem.isSocketCompatible)
// kept compatibility check in build-system; local visual doesn't need it now

function drawGhost() {
  const snapshot = buildSystem.getSnapshot();
  // show ghost for build mode or during an active move
  const ghost = snapshot.ghost;
  const showGhost = ghost && ghost.structure && (snapshot.mode === "build" || (snapshot.mode === 'move' && buildSystem.movingPlacement));
  if (!showGhost) return;
  drawStructure(ghost.structure, ghost.position, ghost.rotationDeg, {
    opacity: 0.5,
    color: ghost.valid ? "rgba(104, 211, 145, 0.45)" : "rgba(245, 101, 101, 0.45)",
    outlineColor: ghost.valid ? "rgba(104, 211, 145, 0.9)" : "rgba(245, 101, 101, 0.9)",
    sockets: true
  });
}

function drawStructure(structure, position, rotationDeg, options = {}) {
  const { w, h } = structure.size ?? { w: structure.grid ?? 24, h: structure.grid ?? 24 };
  const halfW = w / 2;
  const halfH = h / 2;
  const screenPos = worldToScreen(position);

  ctx.save();
  ctx.translate(screenPos.x, screenPos.y);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  const opacity = options.opacity ?? 1;
  const outlineColor = options.outlineColor ?? "rgba(79, 209, 197, 0.8)";
  const fillColor = options.color ?? "rgba(148, 163, 184, 0.3)";

  const sprite = registry.ensureSprite(structure);
  const spriteReady = sprite && sprite.complete && sprite.naturalWidth > 0 && sprite.naturalHeight > 0;
  if (spriteReady) {
    try {
      ctx.globalAlpha = opacity;
      ctx.drawImage(sprite, -halfW * camera.scale, -halfH * camera.scale, w * camera.scale, h * camera.scale);
    } catch (err) {
      console.warn("drawImage failed, falling back to placeholder", err);
      const diag = document.getElementById("diagnostics");
      if (diag) {
        const p = document.createElement("div");
        p.textContent = `Image draw failed for ${structure.id}: ${err?.message ?? err}`;
        p.style.color = "#ffdddd";
        diag.appendChild(p);
      }
      ctx.fillStyle = fillColor;
      ctx.globalAlpha = opacity;
      ctx.fillRect(-halfW * camera.scale, -halfH * camera.scale, w * camera.scale, h * camera.scale);
    }
  } else {
    ctx.fillStyle = fillColor;
    ctx.globalAlpha = opacity;
    ctx.fillRect(-halfW * camera.scale, -halfH * camera.scale, w * camera.scale, h * camera.scale);
  }

  ctx.globalAlpha = 1;
  // stroke width scales with camera
  ctx.lineWidth = Math.max(0.8, 2 * camera.scale);
  ctx.strokeStyle = outlineColor;
  ctx.strokeRect(-halfW * camera.scale, -halfH * camera.scale, w * camera.scale, h * camera.scale);

  if (options.sockets) {
    drawSockets(structure, rotationDeg, position, options.highlightSockets);
  }

  ctx.restore();
}

function drawSockets(structure, rotationDeg, position, highlightMap) {
  // drawSockets is called inside drawStructure where the context has already been
  // translated to the structure's screen position and rotated by rotationDeg.
  // Therefore we draw sockets in local structure coordinates and scale by camera.scale
  const sockets = (structure.sockets ?? []).map((socket) => ({
    ...socket
  }));

  for (const socket of sockets) {
    ctx.save();
    // local coordinates (structure-space) -> convert to screen pixels by camera.scale
    const localX = socket.x * camera.scale;
    const localY = socket.y * camera.scale;
    ctx.translate(localX, localY);

    const isHighlighted = highlightMap && highlightMap[socket.id];
    ctx.fillStyle = isHighlighted ? "rgba(104,211,145,0.95)" : "rgba(148, 163, 184, 0.75)";
  ctx.beginPath();
  const socketRadius = (isHighlighted ? 7 : 5) * camera.scale;
  ctx.arc(0, 0, socketRadius, 0, Math.PI * 2);
    ctx.fill();

  ctx.strokeStyle = isHighlighted ? "rgba(79,209,197,0.95)" : "rgba(148, 163, 184, 0.9)";
    ctx.beginPath();
    ctx.moveTo(0, 0);
  const length = 14 * camera.scale;
  // socket.dir is in local structure degrees; because context is rotated, use it directly
  const dirRad = (socket.dir * Math.PI) / 180;
  ctx.lineTo(Math.cos(dirRad) * length, Math.sin(dirRad) * length);
    ctx.stroke();
    ctx.restore();
  }
}

requestAnimationFrame(draw);

function autoUpdateGhostToPointer(event) {
  const screenPoint = { x: event.clientX, y: event.clientY };
  const worldPoint = screenToWorld(screenPoint.x, screenPoint.y);
  buildSystem.updateGhostPosition(worldPoint);
}

window.addEventListener("pointermove", (event) => {
  if (event.target.closest && event.target.closest("#build-ui")) return;
  if (event.target === canvas && !isPointerDown) {
    autoUpdateGhostToPointer(event);
  }
});

window.addEventListener("load", () => {
  buildSystem.updateGhostPosition({ x: 0, y: 0 });
  // 初次載入後若有既有建築（讀檔）立即標記並重算節點，確保一開始就能看到節點
  if (buildSystem.placements.length > 0) {
    friendlySpawnSystem.patrolDirty = true;
  }
  if (friendlySpawnSystem.showNodes) {
    if (friendlySpawnSystem.debug) LOG.log('patrol','info','初始重算節點 (on load)');
    recomputePatrolNodes();
  }
});

