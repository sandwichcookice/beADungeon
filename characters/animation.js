// SpriteAnimation 支援多幀動畫或單幀靜態圖片
// - frames=1 或未指定時：靜態顯示，不進行幀更新
// - frames>1：按 fps 循環播放幀動畫
export class SpriteAnimation {
  constructor({ image, frameWidth, frameHeight, frames = 1, fps = 8, loop = true }) {
    this.image = image; // HTMLImageElement
    this.frameWidth = frameWidth;
    this.frameHeight = frameHeight;
    this.frames = frames || 1; // 預設 1 幀（靜態）
    this.fps = fps;
    this.loop = loop;
    this.currentFrame = 0;
    this.elapsed = 0;
  }

  update(dt) {
    if (!this.image || this.frames <= 1 || this.fps <= 0) return;
    this.elapsed += dt;
    const frameTime = 1 / this.fps;
    while (this.elapsed >= frameTime) {
      this.elapsed -= frameTime;
      this.currentFrame++;
      if (this.currentFrame >= this.frames) {
        if (this.loop) {
          this.currentFrame = 0;
        } else {
          this.currentFrame = this.frames - 1; // stay on last frame
        }
      }
    }
  }

  draw(ctx, x, y, scale = 1) {
    if (!this.image || !this.image.complete) return;
    const fw = this.frameWidth;
    const fh = this.frameHeight;
    const sx = this.currentFrame * fw;
    try {
      ctx.drawImage(this.image, sx, 0, fw, fh, x - fw / 2 * scale, y - fh / 2 * scale, fw * scale, fh * scale);
    } catch (e) {
      // swallow draw errors
    }
  }
}
