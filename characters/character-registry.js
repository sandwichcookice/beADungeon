import { Character } from './character.js';
import { SpriteAnimation } from './animation.js';

export class CharacterRegistry {
  constructor() {
    this.definitions = new Map(); // id -> json def
  }

  async loadFromUrls(urls = []) {
    const loaded = [];
    for (const url of urls) {
      try {
        const res = await fetch(url);
        const json = await res.json();
        this.definitions.set(json.id, json);
        loaded.push(json.id);
      } catch (e) {
        console.error('Failed loading character json', url, e);
      }
    }
    return loaded;
  }

  getDefinition(id) { return this.definitions.get(id); }

  createCharacter(id) {
    const def = this.definitions.get(id);
    if (!def) return null;
    const c = new Character(def);
    // 建立動畫物件，支援簡化定義
    const anims = {};
    for (const [state, info] of Object.entries(def.animations)) {
      const img = new Image();
      img.src = info.sprite;
      
      // 支援簡化定義：若未提供 frameWidth/Height，載入後使用圖片尺寸
      const createAnimation = () => {
        const frameWidth = info.frameWidth || img.naturalWidth;
        const frameHeight = info.frameHeight || img.naturalHeight;
        const frames = info.frames || 1; // 預設靜態單幀
        const fps = info.fps || 8;
        const loop = info.loop !== undefined ? info.loop : (frames > 1); // 多幀預設循環，單幀不循環
        
        return new SpriteAnimation({
          image: img,
          frameWidth,
          frameHeight,
          frames,
          fps,
          loop
        });
      };
      
      if (info.frameWidth && info.frameHeight) {
        // 已提供尺寸，立即建立
        anims[state] = createAnimation();
      } else {
        // 等待圖片載入完成後設定尺寸
        anims[state] = createAnimation(); // 先建立（尺寸可能為 0）
        img.onload = () => {
          anims[state] = createAnimation(); // 重新建立使用實際尺寸
        };
      }
    }
    c.attachAnimations(anims);
    return c;
  }
}
