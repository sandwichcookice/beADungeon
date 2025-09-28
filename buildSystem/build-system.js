import {
  computeRotatedSockets,
  computeRotatedAABB,
  getStructureRotationStep,
  distanceSquared,
  rotateDirection
} from "./geometry.js";

const DEBUG_OVERLAY = false; // 切換為 true 可在 console 中輸出 overlay 放置診斷
// overlay 包含判斷的容差（像素）。避免因浮點或四捨五入導致的拒絕。
const OVERLAY_EPS = 1;

const SNAP_DIR_TOLERANCE = 6; // degrees (relaxed to tolerate small numeric/rotation differences)
const SNAP_DISTANCE_SQUARED_EPS = 0.0001;
const STORAGE_KEY = "be-a-dungeon-build-system";

export class BuildSystem extends EventTarget {
  constructor({ registry, resources = { psy: 100, reserve: 100 } }) {
    super();
    this.registry = registry;
    this.resources = { ...resources };
    this.mode = "view"; // view | build | delete | move
    this.placements = [];
    this.selectedStructureId = null;
    this.ghost = {
      structure: null,
      position: { x: 0, y: 0 },
      rotationIndex: 0,
      rotationDeg: 0,
      sockets: [],
      snappedTo: null,
      valid: false,
      reasons: []
    };
    this.hoveredPlacement = null;
    this.statusMessage = "檢視模式：點擊生成點召喚友軍，查看建築詳情";
    this.statusLevel = "info";
    this.snapPreview = null;
    this.needsUpdate = false;
    
      // ensure a root 'main' placement exists and is locked (system-owned)
      try {
        const mainStruct = this.registry.get('main');
        if (mainStruct) {
          const already = this.placements.find(p => p.structureId === 'main' || p.meta?.locked);
          if (!already) {
            const position = { x: 0, y: 0 };
            const rotationIndex = 0;
            const rotationDeg = getStructureRotationStep(mainStruct, rotationIndex);
            const sockets = computeRotatedSockets(mainStruct, rotationIndex, position).sockets;
            const rawAabb = computeRotatedAABB(mainStruct, rotationIndex, position);
            const aabb = this.scaleAabbIfNeeded(mainStruct, rawAabb);
            const placement = {
              id: `main-root`,
              structure: mainStruct,
              structureId: 'main',
              position,
              rotationIndex,
              rotationDeg,
              sockets,
              aabb,
              parentId: null,
              childrenCount: 0,
              timestamp: Date.now(),
              meta: { locked: true }
            };
            this.placements.push(placement);
          }
        }
      } catch (e) {
        // ignore if registry not ready
      }
  }

  getSnapshot() {
    return {
      mode: this.mode,
      placements: this.placements,
      selectedStructureId: this.selectedStructureId,
      ghost: this.ghost,
      statusMessage: this.statusMessage,
      statusLevel: this.statusLevel,
      hoveredPlacement: this.hoveredPlacement,
      resources: this.resources
    };
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (!["view", "build", "delete", "move"].includes(mode)) return;
    const prevMode = this.mode;
    this.mode = mode;
    switch (this.mode) {
      case "view":
        this.statusMessage = "檢視模式：點擊生成點召喚友軍，查看建築詳情";
        this.statusLevel = "info";
        this.clearGhost();
        // auto-generate caps when exiting build-related modes
        if (prevMode === 'build') {
          this.autoCapOpenSockets();
        }
        break;
      case "build":
        this.statusMessage = "建造模式：選擇建築類型並放置，使用滑鼠右鍵旋轉";
        this.statusLevel = "info";
        if (!this.selectedStructureId) {
          // 過濾掉 hidden / background / main / autoCap 等不應手動放置的結構
          const candidate = this.registry
            .all()
            .find(s => !(
              s.meta?.hidden ||
              s.meta?.category === 'background' ||
              s.id === 'background' ||
              s.id === 'main' ||
              s.meta?.autoCap
            ));
          if (candidate) {
            this.selectStructure(candidate.id);
          } else {
            // 沒有可放置結構，清空 ghost
            this.clearGhost();
          }
        } else {
          // 已經有選擇，若該結構是 hidden（例如背景），重新挑一個合法的
          const current = this.registry.get(this.selectedStructureId);
          if (!current || current.meta?.hidden || current.id === 'background' || current.id === 'main' || current.meta?.autoCap) {
            const candidate = this.registry
              .all()
              .find(s => !(
                s.meta?.hidden ||
                s.meta?.category === 'background' ||
                s.id === 'background' ||
                s.id === 'main' ||
                s.meta?.autoCap
              ));
            if (candidate) {
              this.selectedStructureId = candidate.id;
              this.updateGhostStructure();
            } else {
              this.clearGhost();
            }
          } else {
            this.updateGhostStructure();
          }
        }
        // entering build mode: remove existing auto caps to allow editing
        this.removeAutoCaps();
        break;
      case "delete":
        this.statusMessage = "刪除模式：點擊 leaf 結構刪除";
        this.statusLevel = "info";
        if (!this.selectedStructureId) {
          const candidate = this.registry
            .all()
            .find(s => !(
              s.meta?.hidden ||
              s.id === 'background' ||
              s.id === 'main' ||
              s.meta?.autoCap
            ));
          if (candidate) this.selectedStructureId = candidate.id;
        }
        // 不顯示 ghost 但保留選擇供 UI tabs 高亮/記憶
        this.clearGhost();
        break;
      case "move":
        this.statusMessage = "移動模式：點擊 leaf 結構開始移動";
        this.statusLevel = "info";
        if (!this.selectedStructureId) {
          const candidate = this.registry
            .all()
            .find(s => !(
              s.meta?.hidden ||
              s.id === 'background' ||
              s.id === 'main' ||
              s.meta?.autoCap
            ));
          if (candidate) this.selectedStructureId = candidate.id;
        }
        this.clearGhost();
        break;
    }
    this.queueUpdate();
  }

  /* Auto-cap logic */
  autoCapOpenSockets() {
    const snapDistance = 48;
    const snapDistSq = snapDistance * snapDistance;
    const capMap = {
      north: this.registry.get('cap-d-up'),
      south: this.registry.get('cap-d-down'),
      west: this.registry.get('cap-d-left'),
      east: this.registry.get('cap-d-right')
    };
    // remove if any missing cap structures
    if (!capMap.north || !capMap.south || !capMap.west || !capMap.east) return;
    // track which world positions/directions already capped to avoid duplicates
    const added = [];
    const existingCaps = new Set(this.placements.filter(p=>p.structure?.meta?.autoCap).map(p=>`${p.position.x},${p.position.y}`));
    for (const placement of this.placements) {
      if (placement.structure?.meta?.autoCap) continue;
      for (const s of placement.sockets) {
        let connected = false;
        for (const other of this.placements) {
          if (other === placement) continue;
          if (other.structure?.meta?.autoCap) continue;
          for (const os of other.sockets) {
            if (s.type !== os.type) continue;
            const desired = (s.worldDir + 180) % 360;
            let diff = Math.abs(desired - os.worldDir) % 360;
            if (diff > 180) diff = 360 - diff;
            if (diff > 6 + 1e-9) continue;
            const dx = s.world.x - os.world.x;
            const dy = s.world.y - os.world.y;
            const d2 = dx*dx + dy*dy;
            if (d2 <= snapDistSq) { connected = true; break; }
          }
          if (connected) break;
        }
        if (connected) continue;
        // choose cap structure by socket direction
        let dirName = 'north';
        const d = ((s.worldDir % 360) + 360) % 360;
        if (d === 90) dirName = 'south'; else if (d === 180) dirName = 'west'; else if (d === 0) dirName = 'east';
        const capStruct = capMap[dirName];
        const key = `${s.world.x},${s.world.y}`;
        if (existingCaps.has(key)) continue;
        existingCaps.add(key);
  // use parent structure center instead of socket world position for cap placement
  const centerPos = { x: placement.position.x, y: placement.position.y };
  added.push({ structure: capStruct, position: centerPos });
      }
    }
    if (!added.length) return;
    for (const item of added) {
      const { structure } = item;
      const w = structure.size?.w ?? 48;
      const h = structure.size?.h ?? 48;
      const position = { ...item.position };
      // position is socket center; adjust so cap covers gap outward from socket
      // For up/down (horizontal strip), center already fine; for left/right (vertical strip) same.
      const halfW = w/2;
      const halfH = h/2;
      const placement = {
        id: `${structure.id}-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,
        structure,
        structureId: structure.id,
        position,
        rotationIndex: 0,
        rotationDeg: 0,
        sockets: [],
        aabb: { minX: position.x - halfW, maxX: position.x + halfW, minY: position.y - halfH, maxY: position.y + halfH },
        parentId: null,
        childrenCount: 0,
        timestamp: Date.now(),
        meta: { autoCap: true }
      };
      this.placements.push(placement);
    }
    this.queueUpdate();
  }

  removeAutoCaps() {
    const before = this.placements.length;
    this.placements = this.placements.filter(p => p.structure?.meta?.autoCap !== true);
    if (this.placements.length !== before) this.queueUpdate();
  }

  toggleMode() {
    this.setMode(this.mode === "view" ? "build" : "view");
  }

  selectStructure(structureId) {
    const structure = this.registry.get(structureId);
    if (!structure) return;
    this.selectedStructureId = structureId;
    if (this.mode !== "build") {
      this.setMode("build");
      return;
    }
    this.updateGhostStructure();
    this.queueUpdate();
  }

  updateGhostStructure() {
    const structure = this.registry.get(this.selectedStructureId);
    this.ghost = {
      structure,
      position: { x: 0, y: 0 },
      rotationIndex: 0,
      rotationDeg: 0,
      sockets: [],
      snappedTo: null,
      valid: false,
      reasons: []
    };
  }

  rotateGhost(step = 1) {
    if (!this.ghost.structure) return;
    const steps = this.ghost.structure.rotationSteps ?? 4;
    const nextIndex = (this.ghost.rotationIndex + step + steps) % steps;
    this.ghost.rotationIndex = nextIndex;
    this.ghost.rotationDeg = getStructureRotationStep(this.ghost.structure, nextIndex);
    this.updateGhostPosition(this.ghost.position);
    this.queueUpdate();
  }

  clearGhost() {
    this.ghost = {
      structure: null,
      position: { x: 0, y: 0 },
      rotationIndex: 0,
      rotationDeg: 0,
      sockets: [],
      snappedTo: null,
      valid: false,
      reasons: []
    };
  }

  updateGhostPosition(worldPosition) {
    // allow ghost updates in build mode, or in move mode when a placement is being moved
    if (!this.ghost || !this.ghost.structure || (this.mode !== "build" && !(this.mode === 'move' && this.movingPlacement))) return;
    const structure = this.ghost.structure;
    const gridSize = structure.grid ?? 24;
    const snapped = {
      x: Math.round(worldPosition.x / gridSize) * gridSize,
      y: Math.round(worldPosition.y / gridSize) * gridSize
    };
    this.ghost.position = snapped;
    this.ghost.rotationDeg = getStructureRotationStep(structure, this.ghost.rotationIndex);
    const { sockets } = computeRotatedSockets(structure, this.ghost.rotationIndex, snapped);
    this.ghost.sockets = sockets;

    const snapResult = this.findBestSnap(structure, sockets);
    if (snapResult) {
      this.ghost.position = snapResult.position;
      this.ghost.sockets = snapResult.sockets;
      this.ghost.snappedTo = snapResult.target;
    } else {
      this.ghost.snappedTo = null;
    }
    const validation = this.validateGhostPlacement();
    this.ghost.valid = validation.valid;
    this.ghost.reasons = validation.reasons;
    this.statusMessage = validation.message;
    this.statusLevel = validation.valid ? "legal" : "illegal";
    this.queueUpdate();
  }

  findBestSnap(structure, ghostSockets) {
    if (this.placements.length === 0) return null;
    const snapDistance = structure.snapDistance ?? 16;
    const snapDistSq = snapDistance * snapDistance;

    let best = null;
    for (const ghostSocket of ghostSockets) {
      for (const placement of this.placements) {
        const targetStructure = placement.structure;
        const targetSockets = placement.sockets;
        for (const targetSocket of targetSockets) {
          if (!this.isSocketCompatible(ghostSocket, targetSocket)) continue;
          const distSq = distanceSquared(ghostSocket.world, targetSocket.world);
          if (distSq > snapDistSq + SNAP_DISTANCE_SQUARED_EPS) continue;

          if (!best || distSq < best.distanceSq - SNAP_DISTANCE_SQUARED_EPS) {
            const offsetX = targetSocket.world.x - ghostSocket.world.x;
            const offsetY = targetSocket.world.y - ghostSocket.world.y;
            const newPosition = {
              x: this.ghost.position.x + offsetX,
              y: this.ghost.position.y + offsetY
            };
            const { sockets } = computeRotatedSockets(structure, this.ghost.rotationIndex, newPosition);
            best = {
              distanceSq: distSq,
              position: newPosition,
              sockets,
              target: {
                placement,
                socket: targetSocket,
                ghostSocketId: ghostSocket.id
              }
            };
          }
        }
      }
    }
    return best;
  }

  isSocketCompatible(ghostSocket, targetSocket) {
    if (ghostSocket.type !== targetSocket.type) return false;
    
    // 檢查房間相鄰限制：房間不能與房間連接
    if (this.ghost && this.ghost.structure && this.placements && Array.isArray(this.placements)) {
      const currentCategory = this.ghost.structure.meta?.category;
      
      // 找到包含目標socket的placement
      let targetPlacement = null;
      for (const placement of this.placements) {
        if (placement && placement.sockets && placement.sockets.some(s => s === targetSocket)) {
          targetPlacement = placement;
          break;
        }
      }
      
      const targetCategory = targetPlacement?.structure?.meta?.category;
      
      if (currentCategory === 'room' && targetCategory === 'room') {
        console.log(`[BuildSystem] 阻止房間socket連接: ${this.ghost.structure.id} -> ${targetPlacement.structure.id}`);
        return false; // 房間不能與房間連接
      }
    }
    
    // We want the ghost socket direction to face opposite the target socket's worldDir.
    // Compute the minimal angular difference robustly on a circle.
    const desired = (ghostSocket.worldDir + 180) % 360; // opposite direction
    // compute circular difference between desired and target
    let diff = Math.abs(desired - targetSocket.worldDir) % 360;
    if (diff > 180) diff = 360 - diff;
    // Allow a small epsilon for floating point
    return diff <= SNAP_DIR_TOLERANCE + 1e-9;
  }

  validateGhostPlacement() {
    const result = { valid: true, reasons: [], message: "可放置" };
    const structure = this.ghost.structure;
    if (!structure) {
      return { valid: false, reasons: ["未選擇結構"], message: "請選擇結構" };
    }

    const overlayTargets = structure.meta?.overlayOn;
    if (structure.meta?.autoCap) {
      return { valid: true, reasons: [], message: '自動封口' };
    }
    if (Array.isArray(overlayTargets) && overlayTargets.length > 0) {
      const ghostAabb = computeRotatedAABB(structure, this.ghost.rotationIndex, this.ghost.position);
      let base = null;
      let insideZone = false;
      for (const p of this.placements) {
        const cat = p.structure.meta?.category;
        if (!overlayTargets.includes(cat)) continue;
        const zones = p.structure.meta?.overlayZones;
        if (Array.isArray(zones) && zones.length > 0) {
          const rotatedZones = this.computeOverlayZoneAABBs(p, zones);
          for (const zaabb of rotatedZones) {
            // 使用 EPS 容差：ghost 在 zone 內只需滿足經容差調整後的包含條件
            if ((ghostAabb.minX + OVERLAY_EPS) >= zaabb.minX && (ghostAabb.maxX - OVERLAY_EPS) <= zaabb.maxX && (ghostAabb.minY + OVERLAY_EPS) >= zaabb.minY && (ghostAabb.maxY - OVERLAY_EPS) <= zaabb.maxY) {
              insideZone = true;
              base = p;
              break;
            }
          }
          if (insideZone) break;
        } else {
          // fallback: footprint 包含（同樣用 EPS 放寬）
          const a = p.aabb;
          const footprintContains = ((ghostAabb.minX + OVERLAY_EPS) >= a.minX && (ghostAabb.maxX - OVERLAY_EPS) <= a.maxX && (ghostAabb.minY + OVERLAY_EPS) >= a.minY && (ghostAabb.maxY - OVERLAY_EPS) <= a.maxY);
          if (footprintContains) {
            base = p;
            insideZone = true;
            break;
          }
        }
      }
      if (!base || !insideZone) {
        if (DEBUG_OVERLAY) {
          console.log('[OVERLAY] 找不到有效基底', {
            ghost: ghostAabb,
            targets: overlayTargets,
            placements: this.placements.filter(p=>overlayTargets.includes(p.structure.meta?.category)).map(p=>({id:p.id, struct:p.structure.id, zones:p.structure.meta?.overlayZones}))
          });
        }
        return { valid: false, reasons: ['無有效覆蓋基底'], message: '需要放在允許的房間或走道有效區域內' };
      }
      if (!(this.mode === 'move')) {
        if (!this.hasEnoughResources(structure)) {
          return { valid: false, reasons: ['資源不足'], message: '資源不足' };
        }
      }
      const allowOverlap = structure.rules?.allowOverlap ?? false;
      if (!allowOverlap) {
        return { valid: false, reasons: ['設定錯誤'], message: 'overlay 結構須允許 overlap' };
      }
      for (const p of this.placements) {
        if (p === base) continue;
        if (!p.structure.rules?.allowOverlap) {
          const aabb = computeRotatedAABB(structure, this.ghost.rotationIndex, this.ghost.position);
          if (this.aabbOverlap(aabb, p.aabb)) {
            return { valid: false, reasons: ['與其他結構重疊'], message: '與其他結構重疊' };
          }
        }
      }
      if (DEBUG_OVERLAY) {
        console.log('[OVERLAY] success', { base: base.id, structure: base.structure.id, ghost: ghostAabb });
      }
      return { valid: true, reasons: [], message: '可放置 (覆蓋)' };
    }

    if (this.placements.length === 0) {
      // First placement allowed anywhere
    } else if (!this.ghost.snappedTo) {
      result.valid = false;
      result.reasons.push("未吸附到相容接口");
      
      // 特殊處理房間的錯誤訊息
      if (structure.meta?.category === 'room') {
        result.message = "房間只能連接到走廊，不能與其他房間相鄰";
      } else {
        result.message = "找不到可吸附的接口";
      }
    }

    // during move, resources were already refunded when picking up the placement,
    // so allow placement even if current resources check fails (we re-consume on place)
    if (!(this.mode === 'move')) {
      if (!this.hasEnoughResources(structure)) {
        result.valid = false;
        result.reasons.push("資源不足");
        result.message = "資源不足";
      }
    }

    if (!this.validateOverlap(structure)) {
      result.valid = false;
      result.reasons.push("與其他結構重疊");
      result.message = "與其他結構重疊";
    }

    if (!this.validateNeighborRules(structure)) {
      result.valid = false;
      result.reasons.push("鄰接限制");
      
      // 檢查是否是房間相鄰的問題
      const targetPlacement = this.ghost.snappedTo?.placement;
      if (structure.meta?.category === 'room' && targetPlacement?.structure.meta?.category === 'room') {
        result.message = "房間不能直接相鄰，需要走廊連接";
      } else {
        result.message = "違反鄰接限制";
      }
    }

    if (!result.valid && result.reasons.length === 0) {
      result.reasons.push("未知原因");
      result.message = "無法放置";
    }

    return result;
  }

  hasEnoughResources(structure) {
    const cost = structure.cost ?? {};
    if ((cost.psy ?? 0) > (this.resources.psy ?? 0)) return false;
    if ((cost.reserve ?? 0) > (this.resources.reserve ?? 0)) return false;
    return true;
  }

  validateOverlap(structure) {
    const allowOverlap = structure.rules?.allowOverlap ?? false;
    const rawGhostAabb = computeRotatedAABB(structure, this.ghost.rotationIndex, this.ghost.position);
    const ghostAabb = this.scaleAabbIfNeeded(structure, rawGhostAabb);
    for (const placement of this.placements) {
      if (placement.structure?.meta?.autoCap) continue; // ignore caps as blockers
      if (structure.meta?.autoCap) continue; // caps don't need overlap validation
      if (!allowOverlap || !placement.structure.rules?.allowOverlap) {
        if (this.aabbOverlap(ghostAabb, placement.aabb)) {
          return false;
        }
      }
    }
    return true;
  }

  aabbOverlap(a, b) {
    return !(a.maxX <= b.minX || a.minX >= b.maxX || a.maxY <= b.minY || a.minY >= b.maxY);
  }

  computeOverlayZoneAABBs(basePlacement, zones) {
    // zones: [{w,h,offsetX,offsetY}]; rotationIndex from placement.rotationIndex
    const rotationIndex = basePlacement.rotationIndex || 0;
    const rot = rotationIndex % 4; // assume 4-step 90° rotations
    const result = [];
    for (const z of zones) {
      const w = z.w; const h = z.h;
      let ox = z.offsetX || 0; let oy = z.offsetY || 0;
      // rotate offset (ox,oy) around origin by rot*90°
      let rx = ox, ry = oy;
      if (rot === 1) { rx = -oy; ry = ox; }
      else if (rot === 2) { rx = -ox; ry = -oy; }
      else if (rot === 3) { rx = oy; ry = -ox; }
      // if rotated 90° or 270°, swap w/h for AABB axis alignment
      const rw = (rot % 2 === 1) ? h : w;
      const rh = (rot % 2 === 1) ? w : h;
      const cx = basePlacement.position.x + rx;
      const cy = basePlacement.position.y + ry;
      const halfW = rw / 2;
      const halfH = rh / 2;
      result.push({
        minX: cx - halfW,
        maxX: cx + halfW,
        minY: cy - halfH,
        maxY: cy + halfH
      });
    }
    return result;
  }

  validateNeighborRules(structure) {
    if (!this.ghost.snappedTo) {
      if (this.placements.length === 0) return true;
      return false;
    }

    const targetId = this.ghost.snappedTo?.placement?.structure?.id;
    const targetPlacement = this.ghost.snappedTo?.placement;
    if (!targetId || !targetPlacement) return true;
    
    // 特殊規則：房間不能直接相鄰
    const currentCategory = structure.meta?.category;
    const targetCategory = targetPlacement.structure.meta?.category;
    
    if (currentCategory === 'room' && targetCategory === 'room') {
      console.log(`[BuildSystem] 阻止房間相鄰: ${structure.id} -> ${targetPlacement.structure.id}`);
      return false; // 兩個房間不能相鄰
    }

    const { allowedNeighbors = [], forbiddenNeighbors = [] } = structure.rules ?? {};
    if (forbiddenNeighbors.includes(targetId)) return false;
    if (allowedNeighbors.length > 0 && !allowedNeighbors.includes(targetId)) {
      return false;
    }

    const reverseRules = this.ghost.snappedTo.placement.structure.rules ?? {};
    if (reverseRules.forbiddenNeighbors?.includes(structure.id)) return false;
    if (reverseRules.allowedNeighbors?.length) {
      if (!reverseRules.allowedNeighbors.includes(structure.id)) return false;
    }
    return true;
  }

  attemptPlace() {
    // allow placing in build mode, or in move mode when a movingPlacement exists
    if (!(this.mode === "build" || (this.mode === 'move' && this.movingPlacement))) return false;
    if (!this.ghost.structure || !this.ghost.valid) return false;
    const structure = this.ghost.structure;
    const position = { ...this.ghost.position };
    const rotationIndex = this.ghost.rotationIndex;
    const sockets = this.ghost.sockets.map((socket) => ({ ...socket }));
    const rawAabb = computeRotatedAABB(structure, rotationIndex, position);
    const aabb = this.scaleAabbIfNeeded(structure, rawAabb);
    const rotationDeg = getStructureRotationStep(structure, rotationIndex);
    // parent assignment: first placement = root (parentId null)
    let parentId = null;
    const overlayTargets = structure.meta?.overlayOn;
    if (!(Array.isArray(overlayTargets) && overlayTargets.length > 0)) {
      if (this.placements.length > 0 && this.ghost.snappedTo?.placement) {
        parentId = this.ghost.snappedTo.placement.id;
      }
    }

    // If we're moving an existing placement, reuse its id and childrenCount
    const reuse = this.movingPlacement ? this.movingPlacement : null;
    const placement = {
      id: reuse ? reuse.id : `${structure.id}-${Date.now()}`,
      structure,
      structureId: structure.id,
      position,
      rotationIndex,
      rotationDeg,
      sockets,
      aabb,
      parentId,
      childrenCount: reuse ? (reuse.childrenCount || 0) : 0,
      timestamp: Date.now()
    };

    this.placements.push(placement);
    if (parentId) {
      const parent = this.placements.find(p => p.id === parentId);
      if (parent) parent.childrenCount = (parent.childrenCount || 0) + 1;
    }

    // consume resources for both build and move (move had refunded earlier when picked up)
    this.consumeResources(structure);
    this.statusMessage = `${structure.displayName ?? structure.id} 已放置`;
    this.statusLevel = "legal";

    // clear moving state if present
    if (this.movingPlacement) {
      this.movingPlacement = null;
    }

    this.queueUpdate();
    // --- 即時增量更新巡邏節點（若主程式有 friendlySpawnSystem）---
    try {
      if (typeof window !== 'undefined' && window.friendlySpawnSystem) {
        const fss = window.friendlySpawnSystem;
        // 只針對特定類別建築加入中心節點
        const cat = structure.meta?.category;
        if (['room','corridor','main'].includes(cat)) {
          // 若之前因為 dirty 還沒重算，可能已有節點；這裡先簡單檢查是否已有同 buildingId 的 center
          const exists = fss.patrolNodes && fss.patrolNodes.some(n => n.buildingId === placement.id && n.type === 'center');
          if (!exists) {
            const centerNode = {
              id: fss.patrolNodes.length ? (Math.max(...fss.patrolNodes.map(n=>n.id))+1) : 0,
              x: placement.position.x,
              y: placement.position.y,
              type: 'center',
              buildingId: placement.id,
              weight: 1.0,
              currentMultiplier: 1.0,
              placement
            };
            fss.patrolNodes.push(centerNode);
            if (fss.debug) console.log('[Patrol] 增量加入中心節點', centerNode);
          }
        }
        // 標記 dirty 以便下次全域重算時補齊其它 waypoint
        fss.patrolDirty = true;
      }
    } catch (e) {
      console.warn('增量更新巡邏節點失敗', e);
    }
    return true;
  }

  cancelMove() {
    if (!this.movingPlacement) return false;
    // re-insert the placement back into placements and re-consume resources
    const orig = this.movingPlacement;
    this.placements.push(orig);
    if (orig.parentId) {
      const parent = this.placements.find(p => p.id === orig.parentId);
      if (parent) parent.childrenCount = (parent.childrenCount || 0) + 1;
    }
    // consume to reverse the refund that happened when it was removed
    this.consumeResources(orig.structure);
    this.movingPlacement = null;
    this.clearGhost();
    this.statusMessage = '已取消移動，還原原位';
    this.statusLevel = 'info';
    this.queueUpdate();
    return true;
  }

  consumeResources(structure) {
    if (structure.meta?.autoCap) return; // no cost
    const cost = structure.cost ?? {};
    this.resources.psy = Math.max(0, (this.resources.psy ?? 0) - (cost.psy ?? 0));
    this.resources.reserve = Math.max(0, (this.resources.reserve ?? 0) - (cost.reserve ?? 0));
  }

  refundResources(structure) {
    if (structure.meta?.autoCap) return; // no refund needed
    const cost = structure.cost ?? {};
    this.resources.psy = (this.resources.psy ?? 0) + (cost.psy ?? 0);
    this.resources.reserve = (this.resources.reserve ?? 0) + (cost.reserve ?? 0);
  }

  removePlacement(placementId) {
    const index = this.placements.findIndex((p) => p.id === placementId);
    if (index === -1) return false;
    const [removed] = this.placements.splice(index, 1);
    // prevent removing locked/root placements
    if (removed && removed.meta?.locked) {
      // re-insert to original position
      this.placements.splice(index, 0, removed);
      return false;
    }
    if (removed) {
      // decrement parent childrenCount
      if (removed.parentId) {
        const parent = this.placements.find(p => p.id === removed.parentId);
        if (parent && parent.childrenCount > 0) parent.childrenCount -= 1;
      }
      this.refundResources(removed.structure);
      this.queueUpdate();
    }
    return Boolean(removed);
  }

  /* --- Hierarchy Helpers --- */
  isLeaf(placement) {
    // 主建築永遠不能被刪除或移動
    if (placement.structure?.meta?.category === 'main' || placement.structureId === 'main') {
      return false;
    }
    return (placement.childrenCount ?? 0) === 0;
  }

  getPlacementAt(worldPoint, radius = 12) {
    const r2 = radius * radius;
    // naive search (could optimize later)
    for (let i = this.placements.length - 1; i >= 0; i--) { // top-most last placed first
      const p = this.placements[i];
      const dx = worldPoint.x - p.position.x;
      const dy = worldPoint.y - p.position.y;
      if (dx * dx + dy * dy <= r2) return p;
    }
    return null;
  }

  serialize(camera) {
    // extended to include hierarchy
    return {
      version: "1.1",
      resources: this.resources,
      camera,
      placements: this.placements.map((placement) => ({
        id: placement.structureId,
        x: placement.position.x,
        y: placement.position.y,
        rot: placement.rotationIndex,
        parentId: placement.parentId ?? null,
        timestamp: placement.timestamp
      }))
    };
  }

  load({ cameraSetter }) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || (data.version !== "1.0" && data.version !== "1.1")) {
        this.statusMessage = "存檔版本不符";
        this.statusLevel = "illegal";
        this.queueUpdate();
        return;
      }
      this.resources = { ...this.resources, ...(data.resources ?? {}) };
      this.placements = [];
      const temp = [];
      for (const item of data.placements ?? []) {
        const structure = this.registry.get(item.id);
        if (!structure) {
          console.warn(`Unknown structure id ${item.id}`);
          continue;
        }
        const position = { x: item.x, y: item.y };
        const rotationIndex = item.rot ?? 0;
        const sockets = computeRotatedSockets(structure, rotationIndex, position).sockets;
        const rawAabb = computeRotatedAABB(structure, rotationIndex, position);
        const aabb = this.scaleAabbIfNeeded(structure, rawAabb);
        temp.push({
          id: `${structure.id}-${item.timestamp ?? Date.now()}`,
          structure,
          structureId: structure.id,
          position,
          rotationIndex,
          rotationDeg: getStructureRotationStep(structure, rotationIndex),
          sockets,
          aabb,
          parentId: item.parentId ?? null,
          childrenCount: 0,
          timestamp: item.timestamp ?? Date.now()
        });
      }
      // rebuild childrenCount
      for (const p of temp) {
        if (p.parentId) {
          const parent = temp.find(x => x.id === p.parentId);
          if (parent) parent.childrenCount = (parent.childrenCount || 0) + 1;
        }
      }
      this.placements = temp;
      if (data.camera && cameraSetter) {
        cameraSetter(data.camera);
      }
      this.statusMessage = "存檔載入完成";
      this.statusLevel = "info";
      this.queueUpdate();
    } catch (err) {
      console.error(err);
      this.statusMessage = "載入失敗";
      this.statusLevel = "illegal";
      this.queueUpdate();
    }
  }

  queueUpdate() {
    if (this.needsUpdate) return;
    this.needsUpdate = true;
    queueMicrotask(() => {
      this.needsUpdate = false;
      this.dispatchEvent(new CustomEvent("statechange", { detail: this.getSnapshot() }));
    });
  }

  scaleAabbIfNeeded(structure, aabb) {
    const scale = structure.meta?.collisionScale;
    if (!scale || scale >= 0.9999) return aabb;
    const cx = (aabb.minX + aabb.maxX) / 2;
    const cy = (aabb.minY + aabb.maxY) / 2;
    const halfW = (aabb.maxX - aabb.minX) / 2 * scale;
    const halfH = (aabb.maxY - aabb.minY) / 2 * scale;
    return { minX: cx - halfW, maxX: cx + halfW, minY: cy - halfH, maxY: cy + halfH };
  }
}
