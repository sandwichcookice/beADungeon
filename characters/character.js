import { SpriteAnimation } from './animation.js';

export class Character {
  constructor(definition) {
    this.id = definition.id;
    this.name = definition.name;
    this.definition = definition;
    // roll stats
    const pick = (r) => Math.floor(Math.random() * (r.max - r.min + 1)) + r.min;
    const st = definition.stats;
    this.maxHp = pick(st.hp);
    this.hp = this.maxHp;
    this.atk = pick(st.atk);
    this.def = pick(st.def);
    
    // 戰鬥系統擴展
    this.maxShield = 0; // 護盾值（可透過建築或技能獲得）
    this.shield = this.maxShield;
    this.attackCooldown = 0; // 當前攻擊冷卻時間（秒）
    this.attackCooldownMax = 0.5 + Math.random(); // 0.5-1.5秒隨機冷卻
    this.critChance = 0.3; // 30% 爆擊機率
    this.critMultiplier = 2.0; // 爆擊倍數
    this.attackRange = 32; // 攻擊範圍（像素）
    this.lastTarget = null; // 最後攻擊的目標
    
    this.state = 'idle'; // idle | run | atk | die
    this.direction = 1; // 1 right, -1 left (未來可擴充 8 向)
    this.animations = {};
    this.position = { x: 0, y: 0 };
    this.scale = 0.07; // 調整顯示大小：約為 spawn-common 的尺寸
    this.dead = false;
    this.pendingAttackCooldown = 1 + Math.random() * 2; // 秒（保留舊邏輯作為後備）
    // --- AI 擴充屬性 ---
    this.aiType = null; // 'patrol' | null (未來可擴充 combat / chase / defend)
    this.speed = 60; // 每秒像素 (簡化處理，未做加速度)
    this.patrolPath = []; // [{x,y}, ...]
    this.patrolIndex = 0;
    this.reachedThreshold = 8; // 抵達節點的距離閾值
    // dead-end 探索相關狀態
    this.deadEndExploring = false; // 是否正在對一個死路 edge 進行 3/4 探索
    this.deadEndOriginCenter = null; // 出發時的中心節點（返回用）
    this.deadEndTargetNode = null; // 目標死路節點
    this.deadEndTargetThreeQuarterPoint = null; // 3/4 位置座標
    this.deadEndReturnInserted = false; // 是否已經插入返回路徑
  }

  attachAnimations(animationMap) {
    this.animations = animationMap; // { idle: SpriteAnimation, ... }
  }

  setState(next) {
    if (this.dead) return;
    if (this.state === next) return;
    // 若當前是 atk 且還沒播完且非 die，避免被硬切掉（簡化：若欲切換到 idle/run 才允許）
    if (this.state === 'atk' && next !== 'die') {
      const atkAnim = this.animations['atk'];
      if (atkAnim && atkAnim.currentFrame < atkAnim.frames - 1) return;
    }
    this.state = next;
    const anim = this.animations[next];
    if (anim) {
      anim.currentFrame = 0;
      anim.elapsed = 0;
    }
  }

  takeDamage(amount, attacker = null) {
    if (this.dead) return;
    
    // 計算實際傷害（先扣護盾，再扣生命）
    let remainingDamage = Math.max(0, amount - this.def);
    
    // 護盾優先承受傷害
    let shieldAbsorbed = 0;
    if (this.shield > 0) {
      shieldAbsorbed = Math.min(this.shield, remainingDamage);
      this.shield -= shieldAbsorbed;
      remainingDamage -= shieldAbsorbed;
    }
    
    // 剩餘傷害扣血
    const actualHpDamage = Math.min(this.hp, remainingDamage);
    this.hp -= actualHpDamage;
    
    // 記錄到戰報（如果有攻擊者）
    if (attacker && typeof window !== 'undefined' && window.combatLog) {
      const totalDamage = shieldAbsorbed + actualHpDamage;
      const attackerName = attacker.isEnemy ? '敵軍' : '友軍';
      const targetName = this.isEnemy ? '敵軍' : '友軍';
      window.combatLog.logDamage(attackerName, targetName, totalDamage, false);
    }
    
    if (this.hp <= 0) {
      this.hp = 0;
      this.dead = true;
      this.setState('die');
      
      // 記錄死亡到戰報
      if (typeof window !== 'undefined' && window.combatLog) {
        window.combatLog.logDeath(this);
      }
      
      // 記錄敵軍死亡統計（用於戰報）
      if (this.isEnemy && typeof window !== 'undefined' && window.battleReport) {
        if (this.name === 'adventurer' || this.definition?.id === 'adventurer') {
          window.battleReport.adventurersKilled++;
          window.battleReport.psychicEarned += 10; // 冒險者給10靈能
        } else if (this.name === 'brave' || this.definition?.id === 'brave') {
          window.battleReport.bravesKilled++;
          window.battleReport.psychicEarned += 100; // 勇者給100靈能
        }
      }
    }
    
    // Debug 訊息
    if (typeof LOG !== 'undefined') {
      LOG.log('combat', 'debug', 
        `${this.name} 受到 ${amount} 傷害 (防禦-${this.def}, 護盾吸收-${shieldAbsorbed}) 剩餘HP: ${this.hp}/${this.maxHp}`);
    }
  }

  // 檢查角色是否踩到陷阱
  checkTraps() {
    if (this.hp <= 0) return; // 已死亡的角色不檢查陷阱
    
    // 檢查是否有陷阱在角色位置附近
    if (typeof buildSystem !== 'undefined' && buildSystem.placements) {
      const traps = buildSystem.placements.filter(p => 
        p.structure.meta?.category === 'functional-trap' && 
        p.structure.id === 'ground-spikes'
      );
      
      console.log(`[Trap Debug] 檢查陷阱 - 角色: ${this.name}(敵軍:${this.isEnemy}) 位置:(${this.position.x.toFixed(1)}, ${this.position.y.toFixed(1)}) 陷阱數: ${traps.length}`);
      
      for (const trap of traps) {
        const distance = Math.hypot(
          this.position.x - trap.position.x,
          this.position.y - trap.position.y
        );
        
        console.log(`[Trap Debug] 檢查陷阱距離: ${distance.toFixed(1)}px (陷阱位置: ${trap.position.x}, ${trap.position.y})`);
        
        if (distance < 40) { // 擴大檢測範圍到40px
          // 簡化觸發機制 - 初始化時建立陷阱冷卻系統
          if (!this.trapCooldowns) this.trapCooldowns = new Map();
          
          const trapKey = `${trap.position.x}-${trap.position.y}`;
          const now = performance.now();
          const lastTrigger = this.trapCooldowns.get(trapKey) || 0;
          
          // 每1.5秒最多觸發一次同一個陷阱
          if (now - lastTrigger > 1500) {
            this.trapCooldowns.set(trapKey, now);
            
            console.log(`[Trap] ${this.isEnemy ? '敵軍' : '友軍'}${this.name} 觸發地刺陷阱！位置:(${this.position.x.toFixed(1)}, ${this.position.y.toFixed(1)}) 陷阱位置:(${trap.position.x}, ${trap.position.y})`);
            
            // 地刺造成8點真實傷害（忽略防禦和護盾）
            const oldHp = this.hp;
            this.hp -= 8;
            if (this.hp < 0) this.hp = 0;
            console.log(`[Trap] ${this.name} HP: ${oldHp} -> ${this.hp}`);
            
            // 記錄陷阱傷害到戰報
            if (typeof window !== 'undefined' && window.battleReport) {
              window.battleReport.trapDamageDealt += 8;
            }
            
            // 記錄傷害到戰鬥日誌
            if (typeof window !== 'undefined' && window.combatLog) {
              const characterName = this.isEnemy ? `敵軍${this.name || '未知'}` : `友軍${this.name || '未知'}`;
              window.combatLog.addMessage('damage', `${characterName} 踩到地刺陷阱！受到8點真實傷害`);
            }
            
            // 檢查是否死亡
            if (this.hp <= 0) {
              this.dead = true;
              this.setState('die');
              
              // 記錄死亡（與受到攻擊的死亡邏輯相同）
              if (typeof window !== 'undefined' && window.combatLog) {
                window.combatLog.logDeath(this);
              }
              
              // 記錄敵軍死亡統計（用於戰報）
              if (this.isEnemy && typeof window !== 'undefined' && window.battleReport) {
                if (this.name === 'adventurer' || this.definition?.id === 'adventurer') {
                  window.battleReport.adventurersKilled++;
                  window.battleReport.psychicEarned += 10;
                } else if (this.name === 'brave' || this.definition?.id === 'brave') {
                  window.battleReport.bravesKilled++;
                  window.battleReport.psychicEarned += 100;
                }
              }
            }
            
            console.log(`[Trap] ${this.isEnemy ? '敵軍' : '友軍'} ${this.name} 踩到地刺！HP: ${this.hp}/${this.maxHp}`);
            break; // 每次移動最多觸發一個陷阱
          }
        }
      }
    }
  }

  // 攻擊其他角色
  attackTarget(target) {
    if (!target || target.dead || this.dead) return false;
    if (this.attackCooldown > 0) return false;
    
    const distance = Math.hypot(target.position.x - this.position.x, target.position.y - this.position.y);
    if (distance > this.attackRange) return false;
    
    // 設置攻擊冷卻
    this.attackCooldown = this.attackCooldownMax;
    this.lastTarget = target;
    
    // 切換到攻擊動畫
    this.setState('atk');
    
    // 攻擊動畫延遲 - 0.3秒後才造成傷害
    setTimeout(() => {
      // 檢查目標是否仍然存在且有效
      if (!target || target.dead || target.hp <= 0) return;
      
      // 計算傷害（包含爆擊）
      let damage = this.atk;
      const isCrit = Math.random() < this.critChance;
      if (isCrit) {
        damage *= this.critMultiplier;
        
        // 記錄爆擊到戰報
        if (typeof window !== 'undefined' && window.combatLog) {
          const attackerName = this.isEnemy ? '敵軍' : '友軍';
          const targetName = target.isEnemy ? '敵軍' : '友軍';
          window.combatLog.addMessage('critical', `${attackerName} 對 ${targetName} 造成爆擊！`);
        }
        
        if (typeof LOG !== 'undefined') {
          LOG.log('combat', 'debug', `${this.name} 爆擊！`);
        }
      }
      
      // 對目標造成傷害
      target.takeDamage(damage, this);
    }, 300); // 延遲300毫秒
    
    // 調整朝向（面對目標）
    if (target.position.x > this.position.x) {
      this.direction = 1;
    } else {
      this.direction = -1;
    }
    
    return true;
  }

  // 尋找攻擊範圍內的敵人
  findNearbyEnemies() {
    // 檢查全域 activeCharacters 是否可用
    const allCharacters = (typeof window !== 'undefined' && window.activeCharacters) || 
                         (typeof activeCharacters !== 'undefined' ? activeCharacters : []);
    
    if (!allCharacters.length) return [];
    
    const enemies = [];
    for (const other of allCharacters) {
      if (other === this || other.dead) continue;
      
      // 敵我識別：友軍攻擊敵軍，敵軍攻擊友軍
      const isHostile = (this.isEnemy && !other.isEnemy) || (!this.isEnemy && other.isEnemy);
      if (!isHostile) continue;
      
      const distance = Math.hypot(other.position.x - this.position.x, other.position.y - this.position.y);
      if (distance <= this.attackRange) {
        enemies.push({ target: other, distance });
      }
    }
    
    // 按距離排序，優先攻擊最近的敵人
    return enemies.sort((a, b) => a.distance - b.distance);
  }

  update(dt) {
    if (this.dead) {
      const dieAnim = this.animations['die'];
      if (dieAnim) dieAnim.update(dt);
      return;
    }

    // 更新攻擊冷卻
    if (this.attackCooldown > 0) {
      this.attackCooldown -= dt;
    }

    // 戰鬥優先：先嘗試攻擊附近敵人
    const nearbyEnemies = this.findNearbyEnemies();
    let inCombat = false;
    
    if (nearbyEnemies.length > 0 && this.attackCooldown <= 0) {
      const targetInfo = nearbyEnemies[0];
      if (this.attackTarget(targetInfo.target)) {
        inCombat = true;
        // 攻擊成功，暫停其他 AI 行為
        // 但不要直接 return，讓動畫更新繼續進行
      }
    }

    // 動畫更新
    const anim = this.animations[this.state];
    if (anim) anim.update(dt);

    // 攻擊動畫完成後的處理
    if (this.state === 'atk') {
      const a = this.animations['atk'];
      if (a && a.currentFrame >= a.frames - 1) {
        // 攻擊動畫播完，如果在冷卻中則切換到 idle
        // 如果冷卻結束且還有敵人則準備下次攻擊
        if (this.attackCooldown > 0) {
          this.setState('idle');
        } else if (nearbyEnemies.length > 0) {
          // 準備下次攻擊，保持 idle 狀態直到下次攻擊觸發
          this.setState('idle');
        } else {
          this.setState('idle');
        }
      }
    }

    // 如果不在戰鬥中且不在攻擊動畫中，執行 AI 行為
    if (!inCombat && this.state !== 'atk') {
      if (this.aiType === 'patrol') {
        this.updatePatrol(dt);
      } else if (this.aiType === 'enemy-chase') {
        this.updateEnemyChaseMain(dt);
      } else {
        // 原本的簡易自動攻擊示例 (非巡邏單位使用)
        this.pendingAttackCooldown -= dt;
        if (this.pendingAttackCooldown <= 0) {
          this.setState('atk');
          this.pendingAttackCooldown = 2 + Math.random() * 3;
        }
      }
    }
  }

  draw(ctx, camera, worldToScreenFn) {
    const anim = this.animations[this.state];
    if (!anim) return;
    const screen = worldToScreenFn(this.position);
    ctx.save();
    ctx.translate(screen.x, screen.y);
    if (this.direction === -1) {
      ctx.scale(-1, 1);
    }
    anim.draw(ctx, 0, 0, this.scale * camera.scale);
    ctx.restore();
  }

  // --- Patrol AI ---
  setPatrolPath(points) {
    // 新版不再使用固定路徑，改為動態選擇鄰近節點
    this.patrolPath = Array.isArray(points) ? points.slice() : [];
    this.currentTarget = null; // 當前目標節點
    this.currentSubPath = []; // 當前子路徑（包含繞行）
    this.subPathIndex = 0;
    this.pathPhase = 'idle'; // 'idle' | 'to-center' | 'to-target'
  }

  // =============== Enemy Pathfinding AI ===============
  updateEnemyChaseMain(dt){
    // 敵軍使用友軍的巡邏系統，但目標偏向主建築
    
    // 初始化巡邏路徑（與友軍相同）- 每次都重新檢查
    this.patrolPath = friendlySpawnSystem.patrolNodes || [];
    
    if (!this.patrolPath.length) {
      // 沒有巡邏節點時，嘗試觸發節點重新計算
      if (typeof recomputePatrolNodes === 'function') {
        console.log('[EnemyDebug] 強制重新計算巡邏節點');
        
        // 臨時啟用節點顯示以確保節點被生成
        const originalShowNodes = friendlySpawnSystem.showNodes;
        friendlySpawnSystem.showNodes = true;
        
        recomputePatrolNodes();
        this.patrolPath = friendlySpawnSystem.patrolNodes || [];
        
        // 恢復原始設置
        friendlySpawnSystem.showNodes = originalShowNodes;
        
        console.log('[EnemyDebug] 重新計算後節點數量:', this.patrolPath.length);
      }
      
      if (!this.patrolPath.length) {
        // 仍然沒有節點，使用備用直接移動到主建築
        console.log('[EnemyDebug] 仍無節點，使用直接移動');
        this.useDirectMovementToMain(dt);
        return;
      } else {
        console.log('[EnemyDebug] 節點生成成功，節點數量:', this.patrolPath.length);
      }
    }
    
    // 設置敵軍特定的閾值和初始化
    if (!this.reachedThreshold) {
      this.reachedThreshold = 24;
    }
    if (!this.currentSubPath) {
      this.currentSubPath = [];
    }
    if (this.subPathIndex === undefined) {
      this.subPathIndex = 0;
    }
    
    // 若沒有目標或到達目標，選擇新目標（敵軍版本）
    if (!this.currentTarget || this.hasReachedTarget()) {
      console.log('[EnemyDebug] 需要新目標');
      this.selectNewTargetAsEnemy();
    }
    
    // 執行移動（與友軍相同）
    if (this.currentTarget) {
      console.log('[EnemyDebug] 執行移動到:', this.currentTarget.type, 'subPath長度:', this.currentSubPath.length);
      this.moveTowardsTarget(dt);
    } else {
      console.log('[EnemyDebug] 沒有目標，設為idle');
      this.setState('idle');
    }
  }
  
  // 初始化敵軍路徑系統

  
  // 敵軍目標選擇 - 基於友軍邏輯但偏向主建築
  selectNewTargetAsEnemy() {
    console.log('[EnemyDebug] 選擇新目標，總節點數:', this.patrolPath.length);
    
    // 獲取所有可用節點
    const availableNodes = this.patrolPath.filter(n => 
      Math.hypot(n.x - this.position.x, n.y - this.position.y) > this.reachedThreshold
    );
    
    console.log('[EnemyDebug] 可用節點數:', availableNodes.length);
    
    if (availableNodes.length === 0) {
      console.log('[EnemyDebug] 沒有可用節點');
      this.setState('idle');
      return;
    }
    
    // 找到主建築節點
    const mainNodes = availableNodes.filter(n => {
      if (!n.buildingId) return false;
      
      // 檢查是否是主建築
      if (typeof buildSystem !== 'undefined' && buildSystem.placements) {
        const placement = buildSystem.placements.find(p => p.id === n.buildingId);
        if (placement && placement.structure?.meta?.category === 'main') {
          // 只有在允許接近區域內才能將主建築作為目標
          return this.checkMainApproachZone(this.position, placement.position);
        }
      }
      
      // 後備：檢查名稱
      if (n.buildingId.toLowerCase().includes('main')) {
        // 對於名稱包含main的，也需要檢查位置
        return this.checkMainApproachZone(this.position, n);
      }
      
      return false;
    });
    
    // 計算每個節點的權重
    const weightedNodes = availableNodes.map(node => {
      let weight = 1.0;
      
      // 主建築節點權重大幅提升
      if (mainNodes.includes(node)) {
        weight *= 5.0; // 主建築權重提升5倍
      }
      
      // 距離因子：越近的節點權重稍高
      const distance = Math.hypot(node.x - this.position.x, node.y - this.position.y);
      weight *= Math.max(0.1, 1.0 / (1.0 + distance / 200)); // 距離權重
      
      // 中心節點權重稍高
      if (node.type === 'center') {
        weight *= 1.2;
      }
      
      return { node, weight };
    });
    
    // 加權隨機選擇
    const totalWeight = weightedNodes.reduce((sum, item) => sum + item.weight, 0);
    let random = Math.random() * totalWeight;
    
    for (const item of weightedNodes) {
      random -= item.weight;
      if (random <= 0) {
        this.currentTarget = item.node;
        console.log('[EnemyDebug] 選中目標:', item.node.type, '位於', item.node.buildingId);
        this.planPathToTarget();
        console.log('[EnemyDebug] 規劃路徑完成，subPath長度:', this.currentSubPath ? this.currentSubPath.length : 0);
        return;
      }
    }
    
    // 備用：直接選擇權重最高的
    const best = weightedNodes.reduce((max, item) => item.weight > max.weight ? item : max);
    this.currentTarget = best.node;
    console.log('[EnemyDebug] 備用選中目標:', best.node.type, '位於', best.node.buildingId);
    this.planPathToTarget();
    console.log('[EnemyDebug] 備用規劃路徑完成，subPath長度:', this.currentSubPath ? this.currentSubPath.length : 0);
  }

  // 敵軍備用移動：直接移動到主建築
  useDirectMovementToMain(dt) {
    // 找到主建築
    let mainBuilding = null;
    if (typeof buildSystem !== 'undefined' && buildSystem.placements) {
      mainBuilding = buildSystem.placements.find(p => p.structure?.meta?.category === 'main');
    }
    
    // 如果找不到主建築，嘗試使用 enemySystem
    if (!mainBuilding && typeof enemySystem !== 'undefined') {
      const mainCenter = enemySystem.getMainCenter && enemySystem.getMainCenter();
      if (mainCenter) {
        mainBuilding = { position: mainCenter };
      }
    }
    
    if (!mainBuilding) {
      console.log('[EnemyDebug] 找不到主建築');
      this.setState('idle');
      return;
    }
    
    const dx = mainBuilding.position.x - this.position.x;
    const dy = mainBuilding.position.y - this.position.y;
    const dist = Math.hypot(dx, dy);
    
    // 檢查是否在主建築正下方的允許區域內
    const isInMainApproachZone = this.checkMainApproachZone(this.position, mainBuilding.position);
    
    if (!isInMainApproachZone) {
      console.log('[EnemyDebug] 不在主建築接近區域，無法直接移動到主建築');
      this.setState('idle');
      return;
    }
    
    if (dist < 32) {
      this.setState('idle');
      return;
    }
    
    // 簡單的軸對齊移動
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    let vx = 0, vy = 0;
    
    if (absDx > absDy && absDx > 4) {
      vx = dx > 0 ? this.speed : -this.speed;
    } else if (absDy > 4) {
      vy = dy > 0 ? this.speed : -this.speed;
    } else {
      this.position.x = mainBuilding.position.x;
      this.position.y = mainBuilding.position.y;
      this.setState('idle');
      return;
    }
    
    let newX = this.position.x + vx * dt;
    let newY = this.position.y + vy * dt;
    
    // 防止超調
    if (vx > 0 && newX > mainBuilding.position.x) newX = mainBuilding.position.x;
    if (vx < 0 && newX < mainBuilding.position.x) newX = mainBuilding.position.x;
    if (vy > 0 && newY > mainBuilding.position.y) newY = mainBuilding.position.y;
    if (vy < 0 && newY < mainBuilding.position.y) newY = mainBuilding.position.y;
    
    const canMove = (typeof canOccupy === 'function') ? canOccupy(newX, newY) : true;
    
    if (canMove) {
      this.position.x = newX;
      this.position.y = newY;
      if (vx !== 0) this.direction = vx > 0 ? 1 : -1;
      this.setState('run');
      
      // 檢查陷阱傷害
      this.checkTraps();
    } else {
      // 被阻擋時嘗試另一個方向
      if (vx !== 0) {
        vy = dy > 0 ? this.speed : -this.speed;
        vx = 0;
      } else {
        vx = dx > 0 ? this.speed : -this.speed;
        vy = 0;
      }
      
      newX = this.position.x + vx * dt;
      newY = this.position.y + vy * dt;
      
      if ((typeof canOccupy === 'function') ? canOccupy(newX, newY) : true) {
        this.position.x = newX;
        this.position.y = newY;
        if (vx !== 0) this.direction = vx > 0 ? 1 : -1;
        this.setState('run');
      } else {
        this.setState('idle');
      }
    }
  }

  // 檢查是否在主建築的允許接近區域內
  checkMainApproachZone(currentPos, mainPos) {
    const dx = currentPos.x - mainPos.x;
    const dy = currentPos.y - mainPos.y;
    
    // 定義允許直接接近主建築的區域：
    // 1. 在主建築正下方（y > mainPos.y）且距離不遠
    // 2. 橫向偏移不能太大
    
    const verticalDistance = dy; // 正值表示在主建築下方
    const horizontalOffset = Math.abs(dx);
    
    // 必須在主建築下方
    if (verticalDistance <= 0) {
      console.log(`[MainApproach] 位置檢查失敗: 不在主建築下方 (dy=${verticalDistance.toFixed(1)})`);
      return false;
    }
    
    // 垂直距離不能太遠（最多300像素）
    if (verticalDistance > 300) {
      console.log(`[MainApproach] 位置檢查失敗: 距離太遠 (dy=${verticalDistance.toFixed(1)} > 300)`);
      return false;
    }
    
    // 橫向偏移不能太大（最多100像素）
    if (horizontalOffset > 100) {
      console.log(`[MainApproach] 位置檢查失敗: 橫向偏移太大 (|dx|=${horizontalOffset.toFixed(1)} > 100)`);
      return false;
    }
    
    console.log(`[MainApproach] 位置檢查: dy=${verticalDistance.toFixed(1)}, |dx|=${horizontalOffset.toFixed(1)} - 允許接近`);
    return true;
  }

  updatePatrol(dt) {
    if (!this.patrolPath.length) {
      this.setState('idle');
      return;
    }
    
    // 若沒有目標或到達目標，選擇新目標
    if (!this.currentTarget || this.hasReachedTarget()) {
      this.selectNewTarget();
    }
    
    // 執行移動
    if (this.currentTarget) {
      this.moveTowardsTarget(dt);
    } else {
      this.setState('idle');
    }
  }

  moveTowardsTarget(dt) {
    if (!this.currentSubPath || this.subPathIndex >= this.currentSubPath.length) {
      this.setState('idle');
      return;
    }

    const immediateTarget = this.currentSubPath[this.subPathIndex];
    if (!immediateTarget) {
      this.setState('idle');
      return;
    }

    const dx = immediateTarget.x - this.position.x;
    const dy = immediateTarget.y - this.position.y;
    const dist = Math.hypot(dx, dy);

    // 友軍的死路探索邏輯
    if (!this.deadEndExploring && this.currentTarget && typeof patrolWeightManager !== 'undefined') {
      if (patrolWeightManager.isDeadEnd(this.currentTarget) && this.currentTarget.type === 'edge') {
        const currentBuildingId = this.getCurrentBuildingId();
        const originCenter = currentBuildingId ? this.patrolPath.find(n => n.type === 'center' && n.buildingId === currentBuildingId) : null;
        if (originCenter) {
          this.deadEndExploring = true;
          this.deadEndOriginCenter = originCenter;
          this.deadEndTargetNode = this.currentTarget;
          const totalDx = this.deadEndTargetNode.x - originCenter.x;
          const totalDy = this.deadEndTargetNode.y - originCenter.y;
          this.deadEndTargetThreeQuarterPoint = {
            x: originCenter.x + totalDx * 0.75,
            y: originCenter.y + totalDy * 0.75,
            id: `deadEnd_3_4_${this.deadEndTargetNode.id}`,
            type: 'deadEnd-3/4',
            buildingId: originCenter.buildingId,
          };
          const targetIndex = this.currentSubPath.findIndex(n => n === this.deadEndTargetNode);
          if (targetIndex !== -1) {
            this.currentSubPath.splice(targetIndex, 0, this.deadEndTargetThreeQuarterPoint);
          } else {
            this.currentSubPath.push(this.deadEndTargetThreeQuarterPoint, this.deadEndTargetNode);
          }
          if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
            console.log(`[Patrol] 進入死路探索 3/4 模式 -> 目標 edge:${this.deadEndTargetNode.id}`);
          }
        }
      }
    }

    if (this.deadEndExploring && !this.deadEndReturnInserted && this.deadEndTargetThreeQuarterPoint && immediateTarget === this.deadEndTargetThreeQuarterPoint) {
      if (dist < this.reachedThreshold) {
        const idxDead = this.currentSubPath.findIndex(n => n === this.deadEndTargetNode);
        if (idxDead !== -1) {
          this.currentSubPath.splice(idxDead, 1);
        }
        const insertPos = this.subPathIndex + 1;
        if (this.deadEndOriginCenter) {
          this.currentSubPath.splice(insertPos, 0, this.deadEndOriginCenter);
        }
        this.deadEndReturnInserted = true;
        if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
          console.log('[Patrol] 已到達 3/4 點，插入返回中心並略過 dead-end 最終點');
        }
      }
    }

    // 路徑被阻擋檢測
    if (typeof isPathBlocked !== 'undefined' && isPathBlocked(this.position, immediateTarget)) {
      if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
        console.log(`[Patrol] 路徑被阻擋，重新規劃`);
      }
      this.currentTarget = null;
      this.currentSubPath = [];
      this.selectNewTarget();
      return;
    }

    // 到達目標檢測
    if (dist < this.reachedThreshold) {
      this.subPathIndex++;

      if (this.deadEndExploring && this.deadEndReturnInserted) {
        const atOrigin = immediateTarget === this.deadEndOriginCenter;
        if (atOrigin) {
          if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
            console.log('[Patrol] 完成死路 3/4 探索並返回中心，準備尋找下一條');
          }
          this.deadEndExploring = false;
          this.deadEndOriginCenter = null;
          this.deadEndTargetNode = null;
          this.deadEndTargetThreeQuarterPoint = null;
          this.deadEndReturnInserted = false;
          this.currentTarget = null;
        }
      }

      if (this.subPathIndex < this.currentSubPath.length) {
        const nextTarget = this.currentSubPath[this.subPathIndex];
        const currentBuildingId = this.getCurrentBuildingId();
        if (nextTarget.type === 'center') {
          this.pathPhase = nextTarget.buildingId === currentBuildingId ? 'to-current-center' : 'to-target-center';
        } else {
          this.pathPhase = 'to-target';
        }
      } else {
        this.pathPhase = 'idle';
      }
      this.setState('idle');
      return;
    }

    // 執行實際移動
    this.performMovement(dt, immediateTarget, dx, dy);
  }

  performMovement(dt, immediateTarget, dx, dy) {
    // 確保只能水平或垂直移動（不能斜線移動）
    let vx = 0, vy = 0;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    
    // 選擇主要移動方向（距離較大的軸）- 嚴格限制為水平或垂直
    if (absDx > absDy && absDx > 1) {
      // 純水平移動
      vx = dx > 0 ? this.speed : -this.speed;
      vy = 0;
    } else if (absDy > 1) {
      // 純垂直移動
      vx = 0;
      vy = dy > 0 ? this.speed : -this.speed;
    } else {
      // 距離太近，直接到達目標
      this.position.x = immediateTarget.x;
      this.position.y = immediateTarget.y;
      this.setState('idle');
      return;
    }
    
    // 計算下一步位置
    let nextX = this.position.x + vx * dt;
    let nextY = this.position.y + vy * dt;
    
    // 防止overshoot - 精確控制
    if (vx > 0 && nextX > immediateTarget.x) nextX = immediateTarget.x;
    if (vx < 0 && nextX < immediateTarget.x) nextX = immediateTarget.x;
    if (vy > 0 && nextY > immediateTarget.y) nextY = immediateTarget.y;
    if (vy < 0 && nextY < immediateTarget.y) nextY = immediateTarget.y;
    
    // 碰撞檢測
    const canMove = (typeof canOccupy === 'function') ? canOccupy(nextX, nextY) : true;
    
    // 調試信息：如果移動被阻擋，輸出詳細資訊
    if (!canMove && typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
      console.log(`[MoveDebug] ${this.aiType} 在 (${Math.round(this.position.x)}, ${Math.round(this.position.y)}) 無法移動到 (${Math.round(nextX)}, ${Math.round(nextY)})`);
      console.log(`[MoveDebug] 目標: (${Math.round(immediateTarget.x)}, ${Math.round(immediateTarget.y)}), 速度: (${Math.round(vx)}, ${Math.round(vy)})`);
    }
    
    if (canMove) {
      // 可以移動
      this.position.x = nextX;
      this.position.y = nextY;
      
      // 設定方向
      if (Math.abs(vx) > 0.1) {
        this.direction = vx > 0 ? 1 : -1;
      }
      
      // 檢查是否踩到陷阱
      this.checkTraps();
      
      this.setState('run');
    } else {
      // 被阻擋，嘗試另一個方向（90度轉向）
      let altVx = 0, altVy = 0;
      
      if (vx !== 0) {
        // 原本是水平移動，改為垂直移動
        altVx = 0;
        altVy = dy > 0 ? this.speed : (dy < 0 ? -this.speed : (Math.random() > 0.5 ? this.speed : -this.speed));
      } else if (vy !== 0) {
        // 原本是垂直移動，改為水平移動
        altVy = 0;
        altVx = dx > 0 ? this.speed : (dx < 0 ? -this.speed : (Math.random() > 0.5 ? this.speed : -this.speed));
      }
      
      let altNextX = this.position.x + altVx * dt;
      let altNextY = this.position.y + altVy * dt;
      
      // 防止alternative方向的overshoot
      if (altVx > 0 && altNextX > immediateTarget.x) altNextX = immediateTarget.x;
      if (altVx < 0 && altNextX < immediateTarget.x) altNextX = immediateTarget.x;
      if (altVy > 0 && altNextY > immediateTarget.y) altNextY = immediateTarget.y;
      if (altVy < 0 && altNextY < immediateTarget.y) altNextY = immediateTarget.y;
      
      if ((typeof canOccupy === 'function') ? canOccupy(altNextX, altNextY) : true) {
        // 替代方向可以移動
        this.position.x = altNextX;
        this.position.y = altNextY;
        
        if (Math.abs(altVx) > 0.1) {
          this.direction = altVx > 0 ? 1 : -1;
        }
        
        // 檢查是否踩到陷阱
        this.checkTraps();
        
        this.setState('run');
      } else {
        // 完全被阻擋
        if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
          console.log('[Patrol] 移動被完全阻擋，重新選目標');
        }
        this.currentTarget = null;
        this.currentSubPath = [];
        this.setState('idle');
      }
    }
  }
  
  hasReachedTarget() {
    if (!this.currentTarget) return false;
    const dist = Math.hypot(this.currentTarget.x - this.position.x, this.currentTarget.y - this.position.y);
    return dist < this.reachedThreshold;
  }
  
  selectNewTarget() {
    // 清理可能殘留的 dead-end 狀態（如果上一段已經完成）
    if (this.deadEndExploring && this.subPathIndex >= this.currentSubPath.length) {
      this.deadEndExploring = false;
      this.deadEndOriginCenter = null;
      this.deadEndTargetNode = null;
      this.deadEndTargetThreeQuarterPoint = null;
      this.deadEndReturnInserted = false;
    }
    
    // 獲取當前所在建築ID
    const currentBuildingId = this.getCurrentBuildingId();
    // 初始化最近建築記憶
    if (!this.recentBuildings) this.recentBuildings = [];
    const RECENT_LIMIT = 5;
    
    // 嘗試 5 次找到合適的目標
    let attempts = 0;
    const maxAttempts = 5;
    
    while (attempts < maxAttempts) {
      attempts++;
      
      // 使用權重管理器隨機選擇鄰近節點（優先跨建築）
      if (typeof patrolWeightManager !== 'undefined') {
        let potentialTarget = patrolWeightManager.selectRandomNeighbor(this.position, currentBuildingId);
        // 若選到的仍在同建築且有其他建築可去，嘗試強制跨建築一次
        if (potentialTarget && potentialTarget.buildingId === currentBuildingId) {
          const otherCenters = this.patrolPath.filter(n => n.type === 'center' && n.buildingId !== currentBuildingId);
          if (otherCenters.length) {
            // 選擇一個最近且不在 recentBuildings 裡的中心
            const alt = otherCenters
              .map(n => ({ n, d: Math.hypot(n.x - this.position.x, n.y - this.position.y) }))
              .sort((a,b)=>a.d - b.d)
              .find(item => !this.recentBuildings.includes(item.n.buildingId));
            if (alt) potentialTarget = alt.n;
          }
        }
        
        if (!potentialTarget) {
          // 如果找不到鄰近節點，選擇任意可用節點
          const availableNodes = this.patrolPath.filter(n => 
            !patrolWeightManager.isDeadEnd(n) && 
            Math.hypot(n.x - this.position.x, n.y - this.position.y) > this.reachedThreshold
          );
          
          if (availableNodes.length > 0) {
            const randomIndex = Math.floor(Math.random() * availableNodes.length);
            this.currentTarget = availableNodes[randomIndex];
            this.planPathToTarget();
            
            if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
              console.log(`[Patrol] 緊急選擇隨機目標: ${this.currentTarget.type} (${this.currentTarget.buildingId})`);
            }
            return;
          }
          break; // 沒有可用節點
        }
        
        // 檢查是否為同一目標
        if (potentialTarget === this.currentTarget) {
          continue; // 重試
        }
        
        // 檢查建築連通性（只針對跨建築移動）
        if (currentBuildingId && potentialTarget.buildingId !== currentBuildingId) {
          if (!this.canBuildingsConnect(currentBuildingId, potentialTarget.buildingId)) {
            if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
              console.log(`[Patrol] 建築不相交，嘗試其他目標: ${currentBuildingId} <-> ${potentialTarget.buildingId}`);
            }
            continue; // 重試
          }
        }
        
        // 找到合適的目標
        // 降低舊目標權重
        if (this.currentTarget && this.currentTarget.id !== undefined) {
          patrolWeightManager.decreaseNodeWeight(this.currentTarget.id);
        }
        
        this.currentTarget = potentialTarget;
        this.planPathToTarget();
        // 記錄建築記憶（目標建築）
        if (potentialTarget.buildingId) {
          this.recentBuildings.push(potentialTarget.buildingId);
          if (this.recentBuildings.length > RECENT_LIMIT) this.recentBuildings.shift();
        }
        
        // 檢查是否成功規劃了路徑
        if (this.currentSubPath.length > 0) {
          if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
            const crossBuilding = currentBuildingId && potentialTarget.buildingId !== currentBuildingId ? ' [跨建築]' : '';
            console.log(`[Patrol] 選擇新目標: ${potentialTarget.type} (${potentialTarget.buildingId}) weight=${(potentialTarget.weight * potentialTarget.currentMultiplier).toFixed(2)}${crossBuilding}`);
          }
          return; // 成功
        }
      }
    }
    
    // 所有嘗試都失敗，強制選擇最近的可用節點
    if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
      console.log(`[Patrol] 所有嘗試失敗，強制選擇最近節點`);
    }
    
    const nearestNode = this.patrolPath
      .filter(n => n !== this.currentTarget)
      .reduce((closest, node) => {
        const dist = Math.hypot(node.x - this.position.x, node.y - this.position.y);
        return (!closest || dist < closest.distance) ? { node, distance: dist } : closest;
      }, null);
    
    if (nearestNode) {
      this.currentTarget = nearestNode.node;
      // 對於同建築的目標，使用簡化路徑
      if (nearestNode.node.buildingId === currentBuildingId) {
        this.currentSubPath = [nearestNode.node];
        this.subPathIndex = 0;
        this.pathPhase = 'to-target';
      } else {
        this.planPathToTarget();
      }
    }
  }
  
  planPathToTarget() {
    if (!this.currentTarget) return;
    
    const currentBuildingId = this.getCurrentBuildingId();
    const targetBuildingId = this.currentTarget.buildingId;
    // 統一策略：任何節點移動都必須經過中心點（同建築也一樣）
    this.currentSubPath = [];

    // 取得出發與目標的中心節點
    const currentCenterNode = currentBuildingId ? this.patrolPath.find(n => n.type === 'center' && n.buildingId === currentBuildingId) : null;
    const targetCenterNode = targetBuildingId ? this.patrolPath.find(n => n.type === 'center' && n.buildingId === targetBuildingId) : null;

    // 若無法找到任何一個中心，回退為直接目標（理論上不應發生）
    if (!currentCenterNode || !targetCenterNode) {
      if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
        console.warn('[Patrol] 中心節點缺失，回退直接移動', { currentBuildingId, targetBuildingId, hasCurrentCenter: !!currentCenterNode, hasTargetCenter: !!targetCenterNode });
      }
      this.currentSubPath = [this.currentTarget];
      this.subPathIndex = 0;
      return;
    }

    // 檢查跨建築連通性（不同建築才檢查）
    if (currentBuildingId && targetBuildingId && currentBuildingId !== targetBuildingId) {
      if (!this.canBuildingsConnect(currentBuildingId, targetBuildingId)) {
        if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
          console.log(`[Patrol] 建築不相交，無法通行（放棄目標）: ${currentBuildingId} <-> ${targetBuildingId}`);
        }
        this.currentTarget = null;
        return;
      }
    }

    // 子路徑組合：當前中心 -> 目標中心 -> 目標（若目標不是中心）
    // 若角色目前並不在當前中心點附近，先加 currentCenterNode
    const distToCurrentCenter = Math.hypot(this.position.x - currentCenterNode.x, this.position.y - currentCenterNode.y);
    if (distToCurrentCenter > this.reachedThreshold) {
      this.currentSubPath.push(currentCenterNode);
    }
    // 若是不同建築或（同建築但目標不是中心），需要再加入 targetCenterNode
    if (targetCenterNode && (currentCenterNode.id !== targetCenterNode.id)) {
      this.currentSubPath.push(targetCenterNode);
    }
    // 最後加入真正的目標（若不是目標中心）
    if (this.currentTarget.id !== targetCenterNode.id) {
      this.currentSubPath.push(this.currentTarget);
    }

    // 去重（避免連續兩個相同中心）
    this.currentSubPath = this.currentSubPath.filter((n, idx, arr) => idx === 0 || arr[idx - 1].id !== n.id);

    this.subPathIndex = 0;
    this.pathPhase = 'via-centers';
    if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug) {
      const pathDesc = this.currentSubPath.map(n => `${n.type}(${n.buildingId})`).join(' → ');
      console.log(`[Patrol] 規劃中心路徑: ${pathDesc}`);
    }
  }
  
  // 輔助函數：獲取當前所在建築ID
  getCurrentBuildingId() {
    if (!this.patrolPath.length) return null;
    
    // 首先嘗試找到角色實際位置所在的建築
    // 檢查角色是否在任何建築的 overlayZones 內
    if (typeof buildSystem !== 'undefined') {
      for (const placement of buildSystem.placements) {
        const cat = placement.structure.meta?.category;
        if (cat === 'room' || cat === 'corridor' || cat === 'main') {
          // 檢查是否在建築的可行走區域內
          const zones = placement.structure.meta?.overlayZones;
          if (Array.isArray(zones) && zones.length > 0) {
            const rotatedZones = buildSystem.computeOverlayZoneAABBs(placement, zones);
            for (const zone of rotatedZones) {
              if (this.position.x >= zone.minX && this.position.x <= zone.maxX &&
                  this.position.y >= zone.minY && this.position.y <= zone.maxY) {
                return placement.id;
              }
            }
          } else {
            // 沒有 overlayZones，使用建築的 AABB 邊界
            const aabb = placement.aabb;
            if (this.position.x >= aabb.minX && this.position.x <= aabb.maxX &&
                this.position.y >= aabb.minY && this.position.y <= aabb.maxY) {
              return placement.id;
            }
          }
        }
      }
    }
    
    // 如果沒有在任何建築內，找最近的中心點（放寬距離限制）
    const nearestCenter = this.patrolPath
      .filter(n => n.type === 'center')
      .reduce((closest, node) => {
        const dist = Math.hypot(node.x - this.position.x, node.y - this.position.y);
        return (!closest || dist < closest.distance) ? { node, distance: dist } : closest;
      }, null);
    
    // 放寬距離限制到 200，並在debug模式下記錄
    if (nearestCenter) {
      if (typeof friendlySpawnSystem !== 'undefined' && friendlySpawnSystem.debug && typeof LOG !== 'undefined') {
        LOG.rate('patrol','nearest-center',5000,'trace',`角色距離最近中心點 ${nearestCenter.distance.toFixed(1)}px (${nearestCenter.node.buildingId})`);
      }
      return nearestCenter.distance < 200 ? nearestCenter.node.buildingId : null;
    }
    
    return null;
  }
  
  // 輔助函數：找到建築的最佳出口節點（距離目標建築最近的entrance節點）
  findBestExitNode(currentBuildingId, targetBuildingId) {
    if (!currentBuildingId) return null;
    
    // 找到目標建築的中心點作為參考
    const targetCenter = this.patrolPath.find(n => 
      n.type === 'center' && n.buildingId === targetBuildingId
    );
    if (!targetCenter) return null;
    
    // 找到當前建築的所有出口節點
    const exitNodes = this.patrolPath.filter(n => 
      n.buildingId === currentBuildingId && n.type === 'entrance'
    );
    
    if (!exitNodes.length) return null;
    
    // 選擇距離目標建築中心最近的出口
    return exitNodes.reduce((closest, node) => {
      const dist = Math.hypot(node.x - targetCenter.x, node.y - targetCenter.y);
      return (!closest || dist < closest.distance) ? { node, distance: dist } : closest;
    }, null)?.node;
  }
  
  // 輔助函數：找到建築的最佳入口節點（從源建築方向進入的entrance節點）
  findBestEntryNode(targetBuildingId, sourceBuildingId) {
    if (!targetBuildingId) return null;
    
    // 找到源建築的中心點作為參考
    const sourceCenter = this.patrolPath.find(n => 
      n.type === 'center' && n.buildingId === sourceBuildingId
    );
    if (!sourceCenter) return null;
    
    // 找到目標建築的所有入口節點
    const entryNodes = this.patrolPath.filter(n => 
      n.buildingId === targetBuildingId && n.type === 'entrance'
    );
    
    if (!entryNodes.length) return null;
    
    // 選擇距離源建築中心最近的入口
    return entryNodes.reduce((closest, node) => {
      const dist = Math.hypot(node.x - sourceCenter.x, node.y - sourceCenter.y);
      return (!closest || dist < closest.distance) ? { node, distance: dist } : closest;
    }, null)?.node;
  }
  
  // 輔助函數：檢查兩個建築是否相交（可以通行）
  canBuildingsConnect(buildingId1, buildingId2) {
    if (!buildingId1 || !buildingId2) return false;
    if (buildingId1 === buildingId2) return true;
    if (typeof buildingConnectivityGraph === 'undefined') return false;
    return buildingConnectivityGraph.canReach(buildingId1, buildingId2);
  }
}
