import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PrinterModel } from './PrinterModel';

export class PrinterScene {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  readonly model = new PrinterModel();
  readonly printRoot = new THREE.Group();
  readonly camera = new THREE.PerspectiveCamera(39, 9 / 16, 0.1, 80);
  private readonly resizeObserver: ResizeObserver;
  private readonly environment: THREE.WebGLRenderTarget;
  private disposed = false;

  constructor(private readonly host: HTMLElement, workshop = false) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.9;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.setAttribute('aria-label', '9:16 虚拟打印场景');
    this.host.append(this.renderer.domElement);
    this.scene.background = new THREE.Color('#8e7c68');
    this.scene.fog = new THREE.Fog('#8e7c68', 32, 55);
    this.camera.position.set(-2.5, 8.4, 18.8);
    this.camera.lookAt(-0.5, 2.1, 0.65);
    if (workshop) {
      // Keep enlarged crowned portraits inside the vertical capture throughout the loop.
      this.camera.position.set(-2.441, 9.757, 24.565);
      this.camera.lookAt(0.174, 1.65, 0.819);
      this.camera.fov = 39;
      this.printRoot.scale.setScalar(0.72);
      this.printRoot.position.z = -1.1;
      this.model.conveyor.visible = false;
      this.renderer.toneMappingExposure = 1.05;
    }

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, 0.04);
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.45;
    room.dispose(); pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight('#f2e8dd', '#514337', 0.45));
    const key = new THREE.DirectionalLight('#fff0dc', 2.7);
    key.position.set(-3.5, 8, 4.8); key.castShadow = true;
    key.target.position.set(0, 1.4, 0); this.scene.add(key.target);
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 24 });
    key.shadow.normalBias = 0.012; key.shadow.bias = -0.00008;
    key.shadow.radius = 4.5;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight('#edf1f4', 0.65); rim.position.set(4, 5, -4); this.scene.add(rim);
    const fill = new THREE.DirectionalLight('#f9e6d4', 0.15); fill.position.set(2, 3, 7); this.scene.add(fill);
    const wallWash = new THREE.SpotLight('#ffedcf', 26, 22, Math.PI / 3, 1, 1.3);
    wallWash.position.set(-4.5, 5.5, 1);
    wallWash.target.position.set(-1.5, 2.6, -7);
    this.scene.add(wallWash, wallWash.target);
    this.createRoom();
    this.printRoot.add(this.model.root); this.scene.add(this.printRoot);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.host);
    this.resize();
  }

  render() { if (!this.disposed) this.renderer.render(this.scene, this.camera); }

  getDiagnostics() {
    const { memory, render } = this.renderer.info;
    return { geometries: memory.geometries, textures: memory.textures, drawCalls: render.calls, triangles: render.triangles };
  }

  dispose() {
    this.disposed = true;
    this.resizeObserver.disconnect();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    this.scene.traverse(object => {
      if (object instanceof THREE.DirectionalLight || object instanceof THREE.SpotLight) object.shadow.dispose();
      if (!(object instanceof THREE.Mesh || object instanceof THREE.LineSegments)) return;
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      }
    });
    geometries.forEach(g => g.dispose()); materials.forEach(m => m.dispose()); textures.forEach(t => t.dispose());
    this.environment.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }

  private resize() {
    const { width, height } = this.host.getBoundingClientRect();
    if (!width || !height) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75, 1080 / width));
    this.renderer.setSize(width, height, false);
    // The host always retains the capture aspect ratio, even in the debug layout.
    this.camera.aspect = 9 / 16; this.camera.updateProjectionMatrix();
  }

  private createRoom() {
    const loader = new THREE.TextureLoader();
    const color = loader.load('/textures/wood-table-color.jpg'); color.colorSpace = THREE.SRGBColorSpace;
    const normal = loader.load('/textures/wood-table-normal.jpg');
    const roughness = loader.load('/textures/wood-table-roughness.jpg');
    for (const texture of [color, normal, roughness]) {
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(2.2, 4.2);
      texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    }
    const table = new THREE.Mesh(new THREE.BoxGeometry(18, 0.3, 20), new THREE.MeshStandardMaterial({ map: color, normalMap: normal, normalScale: new THREE.Vector2(0.075, 0.075), roughnessMap: roughness, roughness: 0.74, color: '#b08c71' }));
    table.position.set(0, -0.16, 0); table.receiveShadow = true; this.scene.add(table);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(30, 16), new THREE.MeshStandardMaterial({ color: '#9b8a76', roughness: 1 }));
    wall.position.set(0, 6, -7); wall.receiveShadow = true; this.scene.add(wall);
  }
}
