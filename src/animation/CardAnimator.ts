import * as THREE from 'three';
import { BED_Y, CARD_WIDTH, STANDEE_SCALE, SCAN_START, transferPosition, type PrinterModel } from '../scene/PrinterModel';
import { CardRenderer, type CardTextures } from '../printing/CardRenderer';
import type { PrintTask } from '../printing/PrintTask';
import { printStyle } from '../printing/PrintStyle';
import { HOME_X, HOME_Y, homeHeight, scanPosition, ease, lerp } from './PrintHeadAnimator';

interface AnimationState { phase: string; phaseProgress: number; printProgress: number; paused: boolean }
interface Standee {
  group: THREE.Group; textures: CardTextures; materials: THREE.Material[]; clip: THREE.Plane;
  task: PrintTask; scale: number; crowned: boolean;
  decorations: THREE.Group;
  border?: { orbit: THREE.Group; light: THREE.MeshStandardMaterial; halo: THREE.MeshBasicMaterial; elapsed: number };
}
export interface CardDelivery { deliver: (card: THREE.Group, release: () => void, task: PrintTask) => void }

// Keep the complete crown above the portrait, including its bevel and front rim.
const CROWN_BASE_Y = 1.94;

export class CardAnimator {
  private readonly renderer = new CardRenderer();
  private readonly discGeometry = new THREE.CylinderGeometry(0.72, 0.72, 0.045, 64);
  private readonly portraitGeometry = new THREE.CircleGeometry(0.716, 64);
  private readonly rimGeometry = new THREE.TorusGeometry(0.72, 0.009, 8, 64);
  // The complete frame remains inside the same 1.85-unit build envelope.
  private readonly borderGeometry = new THREE.TorusGeometry(0.724, 0.016, 10, 80);
  private readonly lightRingGeometry = new THREE.TorusGeometry(0.728, 0.004, 6, 80);
  private readonly glintGeometry = new THREE.TorusGeometry(0.728, 0.007, 6, 20, Math.PI * .2);
  private readonly jewelGeometry = new THREE.OctahedronGeometry(0.017, 0);
  private readonly trimGeometry = new THREE.BoxGeometry(1.69, 0.012, 0.015);
  private readonly haloGeometry = new THREE.PlaneGeometry(1.68, 1.68);
  private readonly haloTexture = this.createHaloTexture();
  private readonly crownShape = this.createCrownShape();
  private readonly crownGeometry = this.createCrownGeometry();
  private readonly crownBandGeometry = this.createCrownBand();
  private readonly crownGemGeometry = new THREE.OctahedronGeometry(.024, 0);
  private readonly crownPearlGeometry = new THREE.SphereGeometry(.012, 12, 8);
  private readonly crownSupportGeometry = new THREE.BoxGeometry(.045, .17, .035);
  private readonly nameGeometry = new THREE.PlaneGeometry(1.64, 0.85);
  private readonly supportGeometry = new THREE.BoxGeometry(0.16, 0.54, 0.12);
  private readonly baseGeometry = this.createBase();
  private readonly footGeometry = new THREE.BoxGeometry(1.72, 0.035, 0.81);
  private readonly capGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly grain = this.createGrain();
  private readonly capMaterial = new THREE.MeshStandardMaterial({ color: '#e7e6dc', roughness: 0.78, bumpMap: this.grain, bumpScale: 0.002 });
  private readonly buildCaps = new THREE.Group();
  private readonly caps: THREE.Mesh[] = [];
  private active: Standee | null = null;
  private history: Standee[] = [];
  private delivered = new Set<Standee>();
  private readonly clippingPoint = new THREE.Vector3();
  private generation = 0;
  private disposed = false;
  private transferScale = 1;
  private transferCrowned = false;
  readonly maxHistory = 3;

  constructor(private readonly scene: THREE.Object3D, private readonly model: PrinterModel, private readonly delivery?: CardDelivery) {
    for (let i = 0; i < 3; i++) {
      const cap = new THREE.Mesh(this.capGeometry, this.capMaterial);
      cap.receiveShadow = true;
      this.buildCaps.add(cap); this.caps.push(cap);
    }
    this.buildCaps.visible = false;
    this.buildCaps.position.y = BED_Y;
    this.buildCaps.scale.setScalar(STANDEE_SCALE);
    scene.add(this.buildCaps);
  }

  async begin(task: PrintTask, sequence: number) {
    const generation = ++this.generation;
    const textures = await this.renderer.render(task, sequence);
    if (generation !== this.generation || this.disposed) { this.releaseTextures(textures); return; }
    if (this.active) this.release(this.active);
    const style = printStyle(task);
    this.transferScale = style.scale;
    this.transferCrowned = style.crowned;
    const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), this.clippingHeight(BED_Y - 0.01));
    const white = new THREE.MeshStandardMaterial({ color: '#eeede5', roughness: 0.67, bumpMap: this.grain, bumpScale: 0.003, clippingPlanes: [clip], clipShadows: true });
    const avatar = new THREE.MeshPhysicalMaterial({ map: textures.avatar, roughness: 0.55, clearcoat: 0.16, clearcoatRoughness: 0.4, clippingPlanes: [clip], clipShadows: true });
    const score = new THREE.MeshStandardMaterial({ map: textures.score, roughness: 0.7, bumpMap: this.grain, bumpScale: 0.0015, clippingPlanes: [clip], clipShadows: true });
    const rim = new THREE.MeshStandardMaterial({ color: '#bdbfb6', metalness: 0.55, roughness: 0.35, clippingPlanes: [clip], clipShadows: true });
    const group = new THREE.Group();
    group.scale.setScalar(STANDEE_SCALE * style.scale);
    group.name = `头像立牌 · ${style.label}`;
    const base = new THREE.Mesh(this.baseGeometry, white); group.add(base);
    const foot = new THREE.Mesh(this.footGeometry, white); foot.position.set(0, 0.014, 0.075); group.add(foot);
    const support = new THREE.Mesh(this.supportGeometry, white); support.position.set(0, 0.48, -0.06); group.add(support);
    const disc = new THREE.Mesh(this.discGeometry, white); disc.rotation.x = Math.PI / 2; disc.position.set(0, 1.11, 0); group.add(disc);
    const face = new THREE.Mesh(this.portraitGeometry, avatar); face.name = '头像照片'; face.position.set(0, 1.11, 0.027); group.add(face);
    const edge = new THREE.Mesh(this.rimGeometry, rim); edge.position.set(0, 1.11, 0.025); group.add(edge);
    const label = new THREE.Mesh(this.nameGeometry, score); label.rotation.x = -Math.PI / 2 + Math.atan(0.4 / 0.75); label.position.set(0, 0.278, 0.075); group.add(label);
    const materials: THREE.Material[] = [white, avatar, score, rim];
    const decorations = new THREE.Group(); decorations.name = '皇冠与外圈光效'; decorations.visible = false; group.add(decorations);
    const border = style.bordered ? this.createBorder(decorations, clip, materials) : undefined;
    if (style.crowned) this.createCrown(decorations, clip, materials);
    group.traverse(o => { if (o instanceof THREE.Mesh) { o.castShadow = !o.userData.preservePortrait; o.receiveShadow = true; } });
    group.position.set(0, BED_Y, 0); this.scene.add(group);
    this.active = { group, textures, materials, clip, task, scale: style.scale, crowned: style.crowned, border, decorations };
  }

  update(state: AnimationState, deltaSeconds = 0) {
    const p = ease(state.phaseProgress);
    const standee = this.active;
    const scale = standee?.scale ?? this.transferScale;
    const crowned = standee?.crowned ?? this.transferCrowned;
    // Print the portrait first. The crown and halo are one finishing effect.
    const buildHeight = 1.85;
    const scanStart = BED_Y + (SCAN_START - BED_Y) * scale;
    const scanEnd = BED_Y + buildHeight * STANDEE_SCALE * scale;
    const homeY = homeHeight(scale, crowned);
    const dt = !state.paused && Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? Math.min(deltaSeconds, .1) : 0;
    if (standee) {
      if (standee.decorations.visible || state.printProgress >= 1 || state.phase === 'ejecting' || state.phase === 'returning') this.revealDecorations(standee);
      else standee.clip.constant = this.clippingHeight(state.printProgress <= 0 ? BED_Y - 0.01 : lerp(BED_Y, scanEnd, state.printProgress));
      this.updateBorder(standee, dt);
    }
    // Delivered cards remain owned here until the train invokes their release callback.
    this.history.forEach(item => this.updateBorder(item, dt));
    this.delivered.forEach(item => this.updateBorder(item, dt));
    this.buildCaps.scale.setScalar(STANDEE_SCALE * scale);
    this.updateBuildSurface(state.phase === 'printing' && !!standee, state.printProgress * buildHeight);
    switch (state.phase) {
      case 'feeding':
        this.model.setHead(lerp(HOME_X, -CARD_WIDTH * STANDEE_SCALE * scale / 2, p), lerp(homeY, scanStart, p), false);
        this.model.setTransfer(-1);
        break;
      case 'printing': {
        const head = scanPosition(state.printProgress, scale);
        this.model.setHead(head.x, head.y, !state.paused);
        this.model.setTransfer(-1);
        break;
      }
      case 'ejecting': {
        if (standee) {
          standee.clip.constant = 100;
          const pose = transferPosition(state.phaseProgress);
          standee.group.position.set(pose.x, pose.y, pose.z);
        }
        const clear = ease(state.phaseProgress / 0.16);
        this.model.setHead(lerp(-CARD_WIDTH * STANDEE_SCALE * scale / 2, HOME_X, clear), lerp(scanEnd, homeY, clear), false);
        this.model.setTransfer(state.phaseProgress, scale, crowned);
        this.positionHistory(ease(state.phaseProgress / 0.82), scale);
        break;
      }
      case 'returning':
        this.model.setHead(HOME_X, homeY, false);
        this.model.setTransfer(1 + state.phaseProgress, scale, crowned);
        break;
      case 'idle':
      case 'loading': this.model.setHead(HOME_X, HOME_Y, false); this.model.setTransfer(-1); break;
    }
  }

  complete() {
    if (!this.active) return;
    this.revealDecorations(this.active);
    if (this.delivery) {
      const item = this.active;
      // The render frame can jump across the boundary, so settle explicitly
      // before reparenting to the wagon. The completed card is fully unclipped.
      const pose = transferPosition(1);
      item.group.position.set(pose.x, pose.y, pose.z);
      this.scene.updateWorldMatrix(true, true);
      this.active = null;
      this.delivered.add(item);
      const release = () => { if (this.delivered.delete(item)) this.release(item); };
      try { this.delivery.deliver(item.group, release, item.task); } catch { release(); }
      return;
    }
    this.history.push(this.active); this.active = null;
    while (this.history.length > this.maxHistory || this.historyWidth() > 6) this.release(this.history.shift()!);
    this.positionHistory();
  }

  reset() {
    this.generation++;
    if (this.active) this.release(this.active); this.active = null;
    this.history.forEach(item => this.release(item)); this.history = [];
    this.delivered.forEach(item => this.release(item)); this.delivered.clear();
    this.transferScale = 1;
    this.transferCrowned = false;
    this.buildCaps.visible = false;
    this.model.setHead(HOME_X, HOME_Y, false); this.model.setTransfer(-1);
  }

  get cardCount() { return this.history.length + this.delivered.size + (this.active ? 1 : 0); }
  dispose() {
    this.disposed = true; this.reset();
    this.scene.remove(this.buildCaps); this.capMaterial.dispose(); this.grain.dispose(); this.haloTexture.dispose();
    for (const geometry of [this.discGeometry, this.portraitGeometry, this.rimGeometry, this.nameGeometry, this.supportGeometry, this.baseGeometry, this.footGeometry, this.capGeometry,
      this.borderGeometry, this.lightRingGeometry, this.glintGeometry, this.jewelGeometry, this.trimGeometry, this.haloGeometry,
      this.crownGeometry, this.crownBandGeometry, this.crownGemGeometry, this.crownPearlGeometry, this.crownSupportGeometry]) geometry.dispose();
  }

  private release(item: Standee) {
    item.group.removeFromParent(); this.releaseTextures(item.textures); item.materials.forEach(m => m.dispose()); item.group.clear();
  }

  private historyGap(leftScale: number, rightScale: number) {
    return Math.max(2, .86 * STANDEE_SCALE * (leftScale + rightScale) + .25);
  }

  private historyWidth() {
    if (!this.history.length) return 0;
    let width = .86 * STANDEE_SCALE * (this.history[0].scale + this.history[this.history.length - 1].scale);
    for (let index = 1; index < this.history.length; index++) width += this.historyGap(this.history[index - 1].scale, this.history[index].scale);
    return width;
  }

  private positionHistory(progress = 0, incomingScale = 1) {
    const last = this.history.length - 1;
    if (last < 0) return;
    let x = -2 + progress * this.historyGap(incomingScale, this.history[last].scale);
    for (let index = last; index >= 0; index--) {
      if (index < last) x += this.historyGap(this.history[index].scale, this.history[index + 1].scale);
      this.history[index].group.position.set(x, .34, 3.35);
    }
  }

  private revealDecorations(item: Standee) {
    item.clip.constant = 100;
    item.decorations.visible = true;
  }

  private createBorder(group: THREE.Group, clip: THREE.Plane, materials: THREE.Material[]): NonNullable<Standee['border']> {
    const metal = new THREE.MeshStandardMaterial({ color: '#d9b85d', metalness: .9, roughness: .24, clippingPlanes: [clip], clipShadows: true });
    const light = new THREE.MeshStandardMaterial({ color: '#ffdfa0', emissive: '#f9c35c', emissiveIntensity: .97,
      metalness: .38, roughness: .26, clippingPlanes: [clip], clipShadows: true });
    const halo = new THREE.MeshBasicMaterial({ color: '#ffd180', map: this.haloTexture, transparent: true,
      opacity: .48, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, clippingPlanes: [clip] });
    materials.push(metal, light, halo);
    const glow = new THREE.Mesh(this.haloGeometry, halo); glow.name = '头像外圈柔光'; glow.position.set(0, 1.11, .044);
    glow.userData.preservePortrait = true; group.add(glow);
    const bezel = new THREE.Mesh(this.borderGeometry, metal); bezel.name = '金属头像边框'; bezel.position.set(0, 1.11, .028); group.add(bezel);
    const ring = new THREE.Mesh(this.lightRingGeometry, light); ring.position.set(0, 1.11, .046); group.add(ring);
    const trim = new THREE.Mesh(this.trimGeometry, metal); trim.position.set(0, .032, .474); group.add(trim);
    const orbit = new THREE.Group(); orbit.name = '边框流光'; orbit.position.set(0, 1.11, .052); group.add(orbit);
    for (let index = 0; index < 2; index++) {
      const glint = new THREE.Mesh(this.glintGeometry, light); glint.rotation.z = index * Math.PI; orbit.add(glint);
    }
    for (let index = 0; index < 4; index++) {
      const angle = index * Math.PI / 2 + Math.PI / 4;
      const jewel = new THREE.Mesh(this.jewelGeometry, light); jewel.position.set(Math.cos(angle) * .719, Math.sin(angle) * .719, 0);
      jewel.rotation.z = angle; orbit.add(jewel);
    }
    return { orbit, light, halo, elapsed: 0 };
  }

  private updateBorder(item: Standee, dt: number) {
    if (!item.border || !item.decorations.visible) return;
    const border = item.border;
    // Both the orbit and the breathing light finish whole cycles at this wrap.
    border.elapsed = (border.elapsed + dt) % (Math.PI * 50);
    border.orbit.rotation.z = border.elapsed * .28;
    border.light.emissiveIntensity = .65 + (Math.sin(border.elapsed * 1.8) + 1) * .32;
    border.halo.opacity = .40 + (Math.sin(border.elapsed * 1.8) + 1) * .10;
  }

  private createHaloTexture() {
    const size = 128, pixels = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const radius = Math.hypot((x + .5) / size - .5, (y + .5) / size - .5) * 1.68;
      // All light lies outside the photo; the center remains fully transparent.
      const alpha = radius < .736 || radius > .83 ? 0 : Math.sin(Math.PI * (radius - .736) / .094) ** 2;
      const index = (y * size + x) * 4;
      pixels[index] = pixels[index + 1] = pixels[index + 2] = 255; pixels[index + 3] = Math.round(alpha * 160);
    }
    const texture = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
    texture.colorSpace = THREE.SRGBColorSpace; texture.magFilter = texture.minFilter = THREE.LinearFilter; texture.needsUpdate = true;
    return texture;
  }

  private createCrownShape() {
    const shape = new THREE.Shape();
    shape.moveTo(-.39, 0); shape.quadraticCurveTo(0, -.008, .39, 0);
    shape.lineTo(.42, .17); shape.quadraticCurveTo(.36, .155, .315, .08);
    shape.quadraticCurveTo(.28, .095, .235, .185); shape.quadraticCurveTo(.19, .16, .13, .095);
    shape.quadraticCurveTo(.07, .14, 0, .20); shape.quadraticCurveTo(-.07, .14, -.13, .095);
    shape.quadraticCurveTo(-.19, .16, -.235, .185); shape.quadraticCurveTo(-.28, .095, -.315, .08);
    shape.quadraticCurveTo(-.36, .155, -.42, .17); shape.closePath();
    return shape;
  }

  private createCrownGeometry() {
    return new THREE.ExtrudeGeometry(this.crownShape, { depth: .09, bevelEnabled: true,
      bevelSize: .004, bevelThickness: .004, bevelSegments: 3, curveSegments: 12, steps: 1 });
  }

  private createCrownBand() {
    const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(-.39, .012, .12),
      new THREE.Vector3(0, -.004, .132), new THREE.Vector3(.39, .012, .12));
    return new THREE.TubeGeometry(curve, 32, .008, 8, false);
  }

  private createCrown(group: THREE.Group, clip: THREE.Plane, materials: THREE.Material[]) {
    const gold = new THREE.MeshStandardMaterial({ color: '#dcb365', metalness: .88, roughness: .26,
      clippingPlanes: [clip], clipShadows: true });
    const trim = new THREE.MeshStandardMaterial({ color: '#ffe1a0', metalness: .78, roughness: .18,
      clippingPlanes: [clip], clipShadows: true });
    const gems = new THREE.MeshPhysicalMaterial({ color: '#a92440', metalness: .18, roughness: .15,
      clearcoat: .85, clearcoatRoughness: .12, clippingPlanes: [clip], clipShadows: true });
    materials.push(gold, trim, gems);
    const crown = new THREE.Group(); crown.name = '立体金皇冠'; group.add(crown);
    const support = new THREE.Mesh(this.crownSupportGeometry, gold);
    support.name = '皇冠后侧连接片'; support.position.set(0, 1.875, -.045); crown.add(support);
    const ornament = new THREE.Group(); ornament.name = '皇冠装饰主体'; crown.add(ornament);
    const peaks = new THREE.Mesh(this.crownGeometry, gold); peaks.position.set(0, CROWN_BASE_Y, .025); ornament.add(peaks);
    for (const offset of [0, .026]) {
      const band = new THREE.Mesh(this.crownBandGeometry, trim); band.position.y = CROWN_BASE_Y + offset; ornament.add(band);
    }
    for (const [x, y] of [[-.42, .17], [-.235, .185], [0, .20], [.235, .185], [.42, .17]]) {
      const pearl = new THREE.Mesh(this.crownPearlGeometry, trim); pearl.position.set(x, CROWN_BASE_Y + y, .07); ornament.add(pearl);
    }
    // Keep the central gripping surface smooth; gems sit clear of both pads.
    for (const x of [-.255, .255]) {
      const bezel = new THREE.Mesh(this.crownGemGeometry, trim); bezel.scale.set(1.18, 1.12, .5);
      bezel.position.set(x, CROWN_BASE_Y + .059, .12); ornament.add(bezel);
      const gem = new THREE.Mesh(this.crownGemGeometry, gems); gem.scale.set(.72, .85, .42);
      gem.position.set(x, CROWN_BASE_Y + .059, .133); ornament.add(gem);
    }
    // The decorative badge must not cast a dark strip over the photograph.
    crown.traverse(object => { if (object instanceof THREE.Mesh) object.userData.preservePortrait = true; });
  }

  private clippingHeight(height: number) {
    return this.scene.localToWorld(this.clippingPoint.set(0, height, 0)).y;
  }

  private releaseTextures(textures: CardTextures) {
    for (const texture of Object.values(textures)) {
      texture.dispose(); const canvas = texture.image as HTMLCanvasElement; canvas.width = canvas.height = 1;
    }
  }

  private createBase() {
    const shape = new THREE.Shape();
    shape.moveTo(-0.3, 0); shape.lineTo(0.45, 0); shape.lineTo(0.45, 0.06); shape.lineTo(-0.3, 0.46); shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: CARD_WIDTH, bevelEnabled: true, bevelSegments: 1, steps: 1, bevelSize: 0.008, bevelThickness: 0.008 });
    geometry.rotateY(-Math.PI / 2); geometry.translate(CARD_WIDTH / 2, 0, 0);
    return geometry;
  }

  /** Fill the freshly cut horizontal surfaces so a growing object never looks hollow. */
  private updateBuildSurface(visible: boolean, height: number) {
    this.buildCaps.visible = visible && height > 0.002 && height < 1.83;
    if (!this.buildCaps.visible) return;
    const baseFront = height <= 0.06 ? 0.45 : -0.3 + (0.46 - height) / 0.4 * 0.75;
    this.caps[0].visible = height < 0.46;
    this.caps[0].position.set(0, height + 0.001, (baseFront - 0.3) / 2);
    this.caps[0].scale.set(CARD_WIDTH, 0.002, Math.max(0.002, baseFront + 0.3));
    this.caps[1].visible = height > 0.21 && height < 0.75;
    this.caps[1].position.set(0, height + 0.001, -0.06);
    this.caps[1].scale.set(0.16, 0.002, 0.12);
    const offset = height - 1.11;
    this.caps[2].visible = Math.abs(offset) < 0.72;
    this.caps[2].position.set(0, height + 0.001, 0);
    this.caps[2].scale.set(2 * Math.sqrt(Math.max(0.000001, 0.72 * 0.72 - offset * offset)), 0.002, 0.045);
  }

  private createGrain() {
    const values = new Uint8Array(64 * 64 * 4);
    let random = 3217;
    for (let i = 0; i < 64 * 64; i++) {
      random = (random * 1664525 + 1013904223) >>> 0;
      const gray = 125 + (random >>> 28);
      values[i * 4] = values[i * 4 + 1] = values[i * 4 + 2] = gray; values[i * 4 + 3] = 255;
    }
    const texture = new THREE.DataTexture(values, 64, 64);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.repeat.set(6, 6);
    texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true; texture.needsUpdate = true;
    return texture;
  }
}
