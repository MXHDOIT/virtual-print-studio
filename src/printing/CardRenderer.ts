import * as THREE from 'three';
import type { PrintTask } from './PrintTask';
import { printStyle } from './PrintStyle';

export interface CardTextures { avatar: THREE.CanvasTexture; score: THREE.CanvasTexture }

/** Texture creation is bounded to one avatar and one score face per live standee. */
export class CardRenderer {
  async render(task: PrintTask, sequence: number): Promise<CardTextures> {
    const style = printStyle(task);
    const image = await this.loadAvatar(task.avatarUrl);
    const portrait = document.createElement('canvas'); portrait.width = portrait.height = 512;
    const context = portrait.getContext('2d')!;
    context.fillStyle = '#e7e5dc'; context.fillRect(0, 0, 512, 512);
    context.save(); context.beginPath(); context.arc(256, 256, 249, 0, Math.PI * 2); context.clip();
    if (image) {
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 7, 7, 498, 498);
    } else {
      context.fillStyle = '#d5ddc8'; context.fillRect(0, 0, 512, 512);
      context.fillStyle = '#566b4d'; context.font = '600 190px "PingFang SC", sans-serif';
      context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(Array.from(task.nickname)[0] ?? '印', 256, 254);
    }
    context.restore();
    context.strokeStyle = '#b4b5ad'; context.lineWidth = 2; context.beginPath(); context.arc(256, 256, 252, 0, Math.PI * 2); context.stroke();
    const score = document.createElement('canvas'); score.width = 640; score.height = 320;
    const ink = score.getContext('2d')!;
    ink.fillStyle = '#f3f1e9'; ink.fillRect(0, 0, 640, 320);
    ink.strokeStyle = '#bdbdb2'; ink.lineWidth = 2; ink.strokeRect(12, 8, 616, 304);
    ink.strokeStyle = '#ffffff'; ink.strokeRect(16, 12, 608, 296);
    if (style.bordered) {
      ink.strokeStyle = '#b38a3f'; ink.lineWidth = 4; ink.strokeRect(13, 9, 614, 302);
      ink.fillStyle = '#987438'; ink.font = '600 25px "PingFang SC", sans-serif'; ink.textAlign = 'center'; ink.textBaseline = 'middle';
      ink.fillText(style.label, 320, 49);
      ink.fillStyle = '#c0a262'; ink.fillRect(245, 72, 150, 2);
    }
    ink.textAlign = 'center'; ink.textBaseline = 'middle'; ink.fillStyle = '#090b08';
    const nickname = task.nickname;
    let fontSize = 42;
    do { ink.font = `700 ${fontSize--}px "PingFang SC", "Microsoft YaHei", sans-serif`; } while (ink.measureText(nickname).width > 570 && fontSize > 14);
    ink.fillText(nickname, 320, 280, 570);
    ink.font = 'bold 128px Arial, sans-serif'; ink.fillStyle = '#131611';
    ink.fillText(String(task.score), 288, 206);
    ink.font = '600 40px "PingFang SC", sans-serif'; ink.fillText('分', 425, 230);
    ink.fillStyle = '#848774'; ink.font = '12px monospace'; ink.fillText(`No. ${String(sequence).padStart(4, '0')}`, 320, 310);
    const avatarTexture = new THREE.CanvasTexture(portrait);
    const scoreTexture = new THREE.CanvasTexture(score);
    for (const texture of [avatarTexture, scoreTexture]) { texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4; }
    return { avatar: avatarTexture, score: scoreTexture };
  }

  private loadAvatar(url: string): Promise<HTMLImageElement | null> {
    return new Promise(resolve => {
      if (!url) { resolve(null); return; }
      const image = new Image(); image.crossOrigin = 'anonymous'; image.decoding = 'async';
      let settled = false;
      const finish = (result: HTMLImageElement | null) => {
        if (settled) return;
        settled = true; clearTimeout(timeout); image.onload = image.onerror = null;
        if (!result) image.src = '';
        resolve(result);
      };
      const timeout = window.setTimeout(() => finish(null), 1800);
      image.onload = () => finish(image.naturalWidth && image.naturalHeight ? image : null);
      image.onerror = () => finish(null); image.src = url;
    });
  }
}
