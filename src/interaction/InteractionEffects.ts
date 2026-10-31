import * as THREE from 'three';
import { INTERACTION_RULES, type InteractionEffect, type InteractionSnapshot } from './InteractionController';

/** Construct once. Event feedback only changes retained transforms/materials/buffers. */
export class InteractionEffects {
  readonly root = new THREE.Group();
  private readonly strips = new THREE.Group();
  private readonly halo = new THREE.Group();
  private readonly bloom = new THREE.Group();
  private readonly green = new THREE.MeshStandardMaterial({ color: '#75d7b9', emissive: '#39c99d', emissiveIntensity: 1.2, roughness: .38, transparent: true, opacity: 0 });
  private readonly ringGold = new THREE.MeshStandardMaterial({ color: '#f5cb73', emissive: '#d89428', emissiveIntensity: .8, metalness: .8, roughness: .2, transparent: true });
  private readonly bloomGold = new THREE.MeshStandardMaterial({ color: '#ffdc86', emissive: '#c68b26', emissiveIntensity: 1, metalness: .65, roughness: .28, transparent: true });
  private readonly particleMaterial = new THREE.PointsMaterial({ color: '#ffe4a0', size: .07, transparent: true, depthWrite: false, sizeAttenuation: true });
  private readonly particleGeometry = new THREE.BufferGeometry();
  private readonly particlePositions = new Float32Array(48 * 3);
  private readonly particleDirections = new Float32Array(48 * 3);
  private readonly particles: THREE.Points;

  constructor(parent: THREE.Object3D) {
    this.root.name = '观众互动装饰'; parent.add(this.root);
    this.root.add(this.strips, this.halo, this.bloom);
    const box = new THREE.BoxGeometry(1, 1, 1);
    for (const x of [-2.45, 2.45]) {
      const strip = new THREE.Mesh(box, this.green); strip.scale.set(.055, 4.45, .025); strip.position.set(x, 3.05, -.925); this.strips.add(strip);
    }
    const beam = new THREE.Mesh(box, this.green); beam.scale.set(4.55, .035, .025); beam.position.set(0, 5.48, -.923); this.strips.add(beam);
    const belt = new THREE.Mesh(box, this.green); belt.scale.set(5.9, .032, .025); belt.position.set(0, .285, 4.265); this.strips.add(belt);
    const ring = new THREE.TorusGeometry(.58, .035, 10, 56);
    for (let i = 0; i < 3; i++) {
      const mesh = new THREE.Mesh(ring, this.ringGold); mesh.rotation.y = (i - 1) * .55; mesh.rotation.x = i * .22; mesh.scale.setScalar(1 - i * .15); this.halo.add(mesh);
    }
    this.halo.position.set(0, 4.8, -.65);
    const petal = new THREE.SphereGeometry(.2, 12, 8);
    for (let i = 0; i < 12; i++) {
      const angle = i / 12 * Math.PI * 2;
      const mesh = new THREE.Mesh(petal, this.bloomGold); mesh.position.set(Math.sin(angle) * .36, Math.cos(angle) * .36, 0); mesh.rotation.z = -angle; mesh.scale.set(.46, 1.5, .32); this.bloom.add(mesh);
    }
    this.bloom.position.set(0, 4.82, -.64);
    for (let i = 0; i < 48; i++) {
      const angle = i * 2.399963229728653; const radius = .6 + (i % 7) / 10;
      this.particleDirections[i * 3] = Math.sin(angle) * radius;
      this.particleDirections[i * 3 + 1] = Math.cos(angle) * radius;
      this.particleDirections[i * 3 + 2] = ((i % 5) - 2) * .12;
    }
    this.particleGeometry.setAttribute('position', new THREE.BufferAttribute(this.particlePositions, 3));
    this.particles = new THREE.Points(this.particleGeometry, this.particleMaterial); this.particles.frustumCulled = false; this.root.add(this.particles);
    this.update({ likes: 0, gifts: 0, effects: [] });
  }

  update(snapshot: InteractionSnapshot) {
    const get = (kind: InteractionEffect['kind']) => snapshot.effects.find(effect => effect.kind === kind);
    const like = get('like'); this.strips.visible = !!like;
    if (like) {
      const breath = .28 + .72 * Math.sin(Math.PI * Math.min(1, like.elapsed / INTERACTION_RULES.like.seconds));
      this.green.opacity = breath; this.green.emissiveIntensity = .5 + breath * 1.4;
    }
    // The retained sparkle protocol channel is a text-only acknowledgment.
    const halo = get('halo'); this.halo.visible = !!halo;
    if (halo) { this.ringGold.opacity = this.envelope(halo); this.halo.rotation.z = halo.elapsed * .5; this.halo.scale.setScalar(.9 + .1 * Math.sin(halo.elapsed * Math.PI)); }
    const celebration = get('celebration'); this.bloom.visible = this.particles.visible = !!celebration;
    if (celebration) {
      const t = celebration.elapsed / INTERACTION_RULES.celebration.seconds;
      const radius = .3 + 1.1 * Math.min(1, t * 2.2);
      this.bloomGold.opacity = this.envelope(celebration); this.bloom.rotation.z = t * .6; this.bloom.scale.setScalar(.4 + .65 * Math.sin(Math.min(1, t * 2) * Math.PI / 2));
      this.particleMaterial.opacity = Math.min(1, t * 12) * Math.max(0, 1 - t);
      for (let i = 0; i < 48; i++) {
        this.particlePositions[i * 3] = this.particleDirections[i * 3] * radius;
        this.particlePositions[i * 3 + 1] = 4.82 + this.particleDirections[i * 3 + 1] * radius - t * t * .25;
        this.particlePositions[i * 3 + 2] = -.62 + this.particleDirections[i * 3 + 2] * radius;
      }
      this.particleGeometry.attributes.position.needsUpdate = true;
    }
  }

  dispose() {
    const geometries = new Set<THREE.BufferGeometry>(); const materials = new Set<THREE.Material>();
    this.root.traverse(object => { if (object instanceof THREE.Mesh || object instanceof THREE.Points) { geometries.add(object.geometry); for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material); } });
    geometries.forEach(item => item.dispose()); materials.forEach(item => item.dispose()); this.root.removeFromParent();
  }

  private envelope(effect: Readonly<InteractionEffect>) { return Math.min(1, effect.elapsed * 12) * Math.min(1, effect.remaining * 5); }
}
