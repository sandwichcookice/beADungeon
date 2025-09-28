import { getStructureRotationStep, computeRotatedSockets, computeRotatedAABB } from "./geometry.js";

export class StructureRegistry {
  constructor(structureDefs = []) {
    this.structures = new Map();
    structureDefs.forEach((def) => this.register(def));
    this.spriteCache = new Map();
  }

  register(definition) {
    if (!definition || !definition.id) return;
    const normalized = {
      grid: 24,
      rotationSteps: 4,
      snapDistance: 16,
      cost: { psy: 0, reserve: 0 },
      rules: { allowOverlap: false, allowedNeighbors: [], forbiddenNeighbors: [] },
      sockets: [],
      meta: {},
      ...definition,
      cost: { psy: 0, reserve: 0, ...(definition.cost ?? {}) },
      rules: {
        allowOverlap: false,
        allowedNeighbors: [],
        forbiddenNeighbors: [],
        ...(definition.rules ?? {})
      }
    };
    this.structures.set(normalized.id, normalized);
  }

  get(id) {
    return this.structures.get(id) ?? null;
  }

  all() {
    return Array.from(this.structures.values()).sort((a, b) => {
      const orderA = a.meta?.order ?? 0;
      const orderB = b.meta?.order ?? 0;
      if (orderA !== orderB) return orderA - orderB;
      return a.id.localeCompare(b.id);
    });
  }

  ensureSprite(structure) {
    if (!structure?.sprite) return null;
    if (this.spriteCache.has(structure.sprite)) {
      return this.spriteCache.get(structure.sprite);
    }
    const img = new Image();
    // attach handlers to produce a safe placeholder if loading fails
    img.onload = () => {
      // successful load
    };
    img.onerror = () => {
      console.warn(`Failed to load image: ${structure.sprite}. Creating placeholder.`);
      try {
        const size = structure.size ?? { w: structure.grid ?? 24, h: structure.grid ?? 24 };
        const canvas = document.createElement("canvas");
        canvas.width = size.w;
        canvas.height = size.h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#b91c1c"; // visible red placeholder
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "#fff";
        ctx.font = "12px sans-serif";
        ctx.fillText(structure.id ?? "img", 4, 14);
        img.src = canvas.toDataURL();
        img.__placeholder = true;
      } catch (e) {
        console.error("Failed to create placeholder image", e);
      }
    };
    img.src = structure.sprite;
    this.spriteCache.set(structure.sprite, img);
    return img;
  }

  buildPlacement(structureId, { position, rotationIndex }) {
    const structure = this.get(structureId);
    if (!structure) return null;
    const socketsData = computeRotatedSockets(structure, rotationIndex, position);
    const aabb = computeRotatedAABB(structure, rotationIndex, position);
    return {
      id: structureId,
      structure,
      position,
      rotationIndex,
      rotationDeg: getStructureRotationStep(structure, rotationIndex),
      sockets: socketsData.sockets,
      aabb
    };
  }
}
