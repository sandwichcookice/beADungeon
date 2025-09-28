export class BuildUI {
  constructor(rootElement, buildSystem, registry) {
    try {
      this.root = rootElement;
      this.buildSystem = buildSystem;
      this.registry = registry;
  this.template = document.getElementById("build-ui-template");
  this.elements = {};
  this.ensureContainers();
  this.activeCategory = 'basic'; // basic | trap | resource | spawn
  this.render();
  this.attachEvents();

      this.buildSystem.addEventListener("statechange", (event) => {
        this.update(event.detail);
      });
      this.update(this.buildSystem.getSnapshot());
    } catch (err) {
      console.error("BuildUI initialization failed", err);
      const diag = document.getElementById("diagnostics");
      if (diag) {
        const pre = document.createElement("pre");
        pre.style.background = "rgba(255,0,0,0.06)";
        pre.style.border = "1px solid rgba(255,0,0,0.15)";
        pre.style.padding = "8px";
        pre.style.borderRadius = "6px";
        pre.style.color = "#fff";
        pre.textContent = `BuildUI init error:\n${err?.stack ?? err}`;
        diag.replaceChildren(pre);
      }
      throw err;
    }
  }

  render() {
    // Build a single toggle button for 'build' mode in toolbox
    this.elements.toolbox.replaceChildren();
    const buildBtn = document.createElement('button');
    buildBtn.className = 'mode-btn';
    buildBtn.dataset.mode = 'build';
    buildBtn.textContent = '建造';
    buildBtn.setAttribute('aria-pressed', 'false');
    buildBtn.setAttribute('title', '切換建造模式 (點一下切換)');
    this.elements.toolbox.appendChild(buildBtn);

    // Tools (left section of bottom bar)
    this.renderTools();

    // Ensure tabs + grid containers inside structures section
    if (!this.elements.structuresTabs) {
      const tabsBar = document.createElement('div');
      tabsBar.className = 'structure-tabs';
      this.elements.structures.prepend(tabsBar);
      this.elements.structuresTabs = tabsBar;
    }
    if (!this.elements.structureGrid) {
      const grid = document.createElement('div');
      grid.className = 'structure-grid';
      this.elements.structures.appendChild(grid);
      this.elements.structureGrid = grid;
    }
    this.renderTabs();

    // Flattened list filtered by activeCategory
    const all = this.registry.all().slice().sort((a,b)=> (a.meta?.order ?? 0) - (b.meta?.order ?? 0));
    const filterMap = {
      basic: (s)=> ['room','corridor','utility'].includes(s.meta?.category),
      trap: (s)=> s.meta?.category === 'functional-trap',
      resource: (s)=> s.meta?.category === 'functional-resource',
      spawn: (s)=> s.meta?.category === 'functional-spawn'
    };
    const predicate = filterMap[this.activeCategory] || (()=>true);
  const structures = all.filter(s => predicate(s) && !(s.meta?.hidden || s.meta?.autoCap));
    this.elements.structureGrid.replaceChildren();
    structures.forEach((structure) => {
      const btn = document.createElement('button');
      btn.className = 'structure-btn';
      btn.dataset.id = structure.id;
      btn.title = structure.meta?.description ?? structure.displayName ?? structure.id;
      btn.setAttribute('aria-pressed','false');
      btn.setAttribute('aria-label', `選擇結構 ${structure.displayName ?? structure.id}`);
      const img = document.createElement('img');
      img.className = 'preview';
      img.src = structure.sprite || '';
      img.onerror = () => {
        const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='56' height='56'><rect width='100%' height='100%' fill='%23314152'/><text x='50%' y='50%' fill='%23fff' font-size='10' text-anchor='middle' dominant-baseline='central'>${structure.id}</text></svg>`;
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      };
      const badge = document.createElement('span');
      badge.className = 'cat-badge';
      const cat = structure.meta?.category || 'other';
      badge.dataset.cat = cat;
      badge.textContent = this.categoryShortLabel(cat);
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = structure.displayName ?? structure.id;
      btn.append(img, badge, label);
      this.elements.structureGrid.appendChild(btn);
    });

    // status handled separately in updateStatus
  }

  attachEvents() {
    // toolbox buttons
    this.elements.toolbox.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.matches(".mode-btn")) {
        // toggle build mode on/off
        const current = this.buildSystem.mode;
        if (current === 'build') {
          this.buildSystem.setMode('view');
        } else {
          this.buildSystem.setMode('build');
        }
        return;
      }
    });

    // bottom tools (delete/move) - placeholder for future functionality
    this.elements.bottomTools.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const btn = target.closest('.tool-btn');
      if (!btn) return;
      const tool = btn.dataset.tool;
      if (btn.disabled) return;
      if (tool === 'delete') {
        this.buildSystem.setMode('delete');
      } else if (tool === 'move') {
        this.buildSystem.setMode('move');
      }
      // immediate visual feedback: mark clicked tool active (by tool id) and clear others
      this.elements.bottomTools.querySelectorAll('.tool-btn').forEach(b => {
        const isActiveNow = b.dataset.tool === tool;
        b.classList.toggle('active', isActiveNow);
        b.setAttribute('aria-pressed', String(isActiveNow));
      });
      // also update structure button highlights (will remove highlight since not build mode)
      this.updateStructureButtons(this.buildSystem.selectedStructureId);
    });

    // structures bar
    this.elements.structures.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const btn = target.closest('.structure-btn');
      if (btn && btn.dataset && btn.dataset.id) {
        const id = btn.dataset.id;
        this.buildSystem.selectStructure(id);
      }
    });

    // tabs events (event delegation)
    this.elements.structures.parentElement.addEventListener('click', (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const tab = el.closest('.structure-tab');
      if (!tab) return;
      const cat = tab.dataset.cat;
      if (!cat || cat === this.activeCategory) return;
      this.activeCategory = cat;
      this.render();
      this.update(this.buildSystem.getSnapshot());
    });
  }

  update(snapshot) {
    this.updateModeButtons(snapshot.mode);
    this.updateStructureButtons(snapshot.selectedStructureId);
    this.updateStatus(snapshot);
    // show structures section in any non-view mode (build, delete, move)
    if (this.elements.structures) {
      const showStructures = snapshot.mode !== 'view';
      this.elements.structures.style.display = showStructures ? 'flex' : 'none';
    }
    // tabs only in build mode
    if (this.elements.structuresTabs) {
      this.elements.structuresTabs.style.display = snapshot.mode !== 'view' ? 'flex' : 'none';
    }
    // show bottom tools when not in view mode (so delete/move won't hide the bar)
    if (this.elements.bottomTools) {
      const showTools = snapshot.mode !== 'view';
      this.elements.bottomTools.style.display = showTools ? 'flex' : 'none';
      this.elements.bottomTools.querySelectorAll('.tool-btn').forEach(btn => {
        btn.disabled = false;
        const shouldBeActive = btn.dataset.tool === snapshot.mode;
        btn.classList.toggle('active', shouldBeActive);
        btn.setAttribute('aria-pressed', String(shouldBeActive));
      });
    }
  }

  updateModeButtons(mode) {
    const btn = this.elements.toolbox.querySelector('.mode-btn');
    if (!btn) return;
    // Highlight for all build-related modes (build/delete/move)
    const isActive = (mode === 'build' || mode === 'delete' || mode === 'move');
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
    // Update button text based on mode
    const modeText = {
      'view': '建造',
      'build': '建造',
      'delete': '刪除',
      'move': '移動'
    };
    btn.textContent = modeText[mode] || '建造';
  }

  updateStructureButtons(selectedId) {
    const buttons = this.elements.structures.querySelectorAll('.structure-btn');
    buttons.forEach((btn) => {
      // Only show active highlight when in build mode. In delete/move/view
      // modes the structure selection shouldn't appear highlighted.
      const inBuildMode = this.buildSystem.mode === 'build';
      const isActive = inBuildMode && btn.dataset.id === selectedId;
      btn.classList.toggle("active", isActive);
      btn.setAttribute('aria-pressed', String(isActive));
      const hotkey = btn.dataset.hotkey;
      if (hotkey) {
        btn.dataset.hotkeyLabel = hotkey;
      }
    });
  }

  updateStatus(snapshot) {
    // render into status panel
    const panel = this.elements.statusPanel;
    if (!panel) return;
    const rows = [];
  const modeLabelMap = { view: '檢視', build: '建造', delete: '刪除', move: '移動' };
  rows.push(this.renderStatusLine(`模式：${modeLabelMap[snapshot.mode] || snapshot.mode}`));
    const resources = snapshot.resources ?? {};
    rows.push(
      this.renderStatusLine(
        `資源 | 靈能 ${resources.psy ?? 0} / 人力 ${resources.manpower ?? 0}`
      )
    );
    if (snapshot.ghost?.structure) {
      const ghost = snapshot.ghost;
      const costInfo = ghost.structure.cost 
        ? `成本: ${ghost.structure.cost.psy}靈能${ghost.structure.cost.reserve > 0 ? ` ${ghost.structure.cost.reserve}人力` : ''}` 
        : '';
      rows.push(
        this.renderStatusLine(
          `選擇：${ghost.structure.displayName ?? ghost.structure.id} | 旋轉 ${ghost.rotationDeg}° | ${costInfo}`
        )
      );
      const statusClass = ghost.valid ? "legal" : "illegal";
      rows.push(
        this.renderStatusLine(`${snapshot.statusMessage}`, statusClass)
      );
      if (!ghost.valid && ghost.reasons?.length) {
        rows.push(this.renderStatusLine(`原因：${ghost.reasons.join("、")}`, "illegal"));
      }
    } else {
      // if there's an explicit status message use it; else show hover hints when available
      if (snapshot.statusMessage) {
        rows.push(this.renderStatusLine(snapshot.statusMessage, snapshot.statusLevel));
      } else if (snapshot.hoveredPlacement) {
        const p = snapshot.hoveredPlacement;
        if (snapshot.mode === 'delete') {
          if (p.structure?.meta?.category === 'main' || p.structureId === 'main') {
            rows.push(this.renderStatusLine('無法刪除：主建築無法被刪除', 'illegal'));
          } else if (!(this.buildSystem.isLeaf(p))) {
            rows.push(this.renderStatusLine('無法刪除：含有子項，請先刪除子項', 'illegal'));
          } else {
            rows.push(this.renderStatusLine('可刪除：點擊以刪除此 leaf 結構（資源將返還）', 'info'));
          }
        } else if (snapshot.mode === 'move') {
          if (p.structure?.meta?.category === 'main' || p.structureId === 'main') {
            rows.push(this.renderStatusLine('無法移動：主建築無法被移動', 'illegal'));
          } else if (!(this.buildSystem.isLeaf(p))) {
            rows.push(this.renderStatusLine('無法移動：含有子項，請先移除子項或選其他結構', 'illegal'));
          } else {
            rows.push(this.renderStatusLine('可移動：點擊以拾取並移動此結構', 'info'));
          }
        } else {
          rows.push(this.renderStatusLine(''));
        }
      } else {
        rows.push(this.renderStatusLine(snapshot.statusMessage, snapshot.statusLevel));
      }
    }
    panel.replaceChildren(...rows);
    // show legal/illegal visual on panel to reduce confusion
    panel.classList.toggle('legal', Boolean(snapshot.ghost && snapshot.ghost.valid));
    panel.classList.toggle('illegal', Boolean(snapshot.ghost && !snapshot.ghost.valid));

    // HUD hints (top-left)
    this.updateHudHints(snapshot);
  }

  ensureContainers() {
    // toolbox on left
    let toolbox = document.getElementById('toolbox');
    if (!toolbox) {
      toolbox = document.createElement('div');
      toolbox.id = 'toolbox';
      document.body.appendChild(toolbox);
    }
    this.elements.toolbox = toolbox;

    // structures bar (now a composite bottom bar with tools + structures)
    let structuresBar = document.getElementById('structures-bar');
    if (!structuresBar) {
      structuresBar = document.createElement('div');
      structuresBar.id = 'structures-bar';
      document.body.appendChild(structuresBar);
    }
    // Ensure sections inside the bar
    if (!structuresBar.querySelector('.bottom-tools')) {
      const toolsSection = document.createElement('div');
      toolsSection.className = 'bottom-tools';
      structuresBar.appendChild(toolsSection);

      const divider = document.createElement('div');
      divider.className = 'bar-divider';
      structuresBar.appendChild(divider);

      const structuresSection = document.createElement('div');
      structuresSection.className = 'bottom-structures';
      structuresBar.appendChild(structuresSection);
    }
    this.elements.bottomTools = structuresBar.querySelector('.bottom-tools');
    this.elements.structures = structuresBar.querySelector('.bottom-structures');

    // Restore original horizontal layout (tools | divider | structures)
    structuresBar.style.flexDirection = 'row';
    const dividerEl = structuresBar.querySelector('.bar-divider');
    if (dividerEl) dividerEl.style.display = 'block';

    // status panel on top-right
    let statusPanel = document.getElementById('status-panel');
    if (!statusPanel) {
      statusPanel = document.createElement('div');
      statusPanel.id = 'status-panel';
      statusPanel.className = 'status panel';
      document.body.appendChild(statusPanel);
    }
    this.elements.statusPanel = statusPanel;

    // HUD container (replaces plain #hud-hints text)
    let hud = document.getElementById('hud-hints');
    if (!hud) {
      hud = document.createElement('div');
      hud.id = 'hud-hints';
      document.body.appendChild(hud);
    }
    // inner container for cards
    if (!hud.querySelector('.hud-container')) {
      const inner = document.createElement('div');
      inner.className = 'hud-container';
      hud.appendChild(inner);
    }
    this.elements.hudContainer = hud.querySelector('.hud-container');
  }

  renderStatusLine(text, cls) {
    const span = document.createElement("span");
    span.textContent = text;
    if (cls) span.classList.add(cls);
    return span;
  }

  renderTools() {
    if (!this.elements.bottomTools) return;
    this.elements.bottomTools.replaceChildren();
    const tools = [
      { id: 'delete', label: '刪除', title: '刪除結構 (僅 leaf)', disabled: false },
      { id: 'move', label: '移動', title: '移動結構 (僅 leaf)', disabled: false }
    ];
    tools.forEach(t => {
      const btn = document.createElement('button');
      btn.className = 'tool-btn';
      btn.dataset.tool = t.id;
      btn.textContent = t.label;
      btn.title = t.title;
      if (t.disabled) btn.disabled = true;
      this.elements.bottomTools.appendChild(btn);
    });
  }

  renderTabs() {
    const tabs = [
      { cat: 'basic', label: '基本架構' },
      { cat: 'trap', label: '陷阱' },
      { cat: 'resource', label: '資源點' },
      { cat: 'spawn', label: '生成點' }
    ];
    this.elements.structuresTabs.replaceChildren();
    tabs.forEach(t => {
      const b = document.createElement('button');
      b.className = 'structure-tab';
      b.dataset.cat = t.cat;
      b.textContent = t.label;
      if (t.cat === this.activeCategory) b.classList.add('active');
      this.elements.structuresTabs.appendChild(b);
    });
  }

  categoryShortLabel(cat) {
    switch (cat) {
      case 'room': return '房';
      case 'corridor': return '道';
      case 'utility': return '工';
      case 'functional-trap': return '陷';
      case 'functional-spawn': return '生';
      case 'functional-resource': return '資';
      default: return '其';
    }
  }

  updateHudHints(snapshot) {
    const container = this.elements.hudContainer;
    if (!container) return;
    container.replaceChildren();
    const items = [];
    const add = (label, key) => items.push({ label, key });

    switch (snapshot.mode) {
      case 'build':
        add('旋轉', 'R');
        add('放置', 'Enter / 左鍵');
        add('取消', 'Esc');
        add('平移', '拖曳 / 中鍵 / 右鍵');
        add('縮放', '滾輪');
        break;
      case 'delete':
        add('刪除 leaf', '左鍵');
        add('退出', 'Esc');
        add('平移', '拖曳 / 中鍵 / 右鍵');
        add('縮放', '滾輪');
        break;
      case 'move': {
        if (this.buildSystem?.movingPlacement) {
          add('放置', 'Enter / 左鍵');
          add('取消移動', 'Esc');
        } else {
          add('選取 leaf', '左鍵');
          add('退出', 'Esc');
        }
        add('平移', '拖曳 / 中鍵 / 右鍵');
        add('縮放', '滾輪');
        break;
      }
      default: // view
        add('進入建造', '建造按鈕');
        add('平移', '拖曳 / 中鍵 / 右鍵');
        add('縮放', '滾輪');
        break;
    }

    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'hud-item';
      const label = document.createElement('span');
      label.className = 'hud-label';
      label.textContent = it.label + '：';
      const key = document.createElement('span');
      key.className = 'hud-key';
      key.textContent = it.key;
      card.append(label, key);
      container.appendChild(card);
    }
  }
}
