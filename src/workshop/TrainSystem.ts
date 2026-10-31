import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PrintTask } from '../printing/PrintTask';
import { ArrivalGift } from './ArrivalGift';
import { advanceTripTime, ENGINE_AHEAD, GIFT_LOAD_START, GIFT_LOAD_END, GIFT_LOADING_SECONDS, GIFT_RECEIVE_DISTANCE, GIFT_TRIP_SECONDS, railPose, smooth, STATION, STATION_ENTRY_START, STATION_OPEN_START, STATION_ROOF, TAIL_BEHIND, TAIL_COUPLING_SECONDS, TAIL_PARK_DISTANCE, tailLoadingDistance, TRACK, TRACK_LENGTH, TRAIN_DOCK, TRAIN_TRIP_SECONDS, tripPose, UNLOAD_DISTANCE, type RailPose, type TripPose } from './trainMotion';

export { TRAIN_DOCK } from './trainMotion';

/** A retained miniature railway, with a single bounded cargo handoff. */
export class TrainSystem {
  readonly root = new THREE.Group();
  private readonly engine = new THREE.Group();
  private readonly wagon = new THREE.Group();
  private readonly tail = new THREE.Group();
  private readonly cargoPivot = new THREE.Group();
  private readonly engineWheels: THREE.Mesh[] = [];
  private readonly wagonWheels: THREE.Mesh[] = [];
  private readonly tailWheels: THREE.Mesh[] = [];
  private readonly warehouseDoors: THREE.Mesh[] = [];
  private readonly arrivalGift: ArrivalGift;
  private readonly connectingRods: THREE.Mesh[] = [];
  private readonly wheelPins: THREE.Mesh[] = [];
  private readonly geometryCache = new Map<string, THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly pine = this.material('#234f46', 0.42, 0.5);
  private readonly pineDark = this.material('#12362f', 0.5, 0.43);
  private readonly cream = this.material('#d9d1b8', 0.4, 0.35);
  private readonly brass = this.material('#bca36c', 0.26, 0.85);
  private readonly iron = this.material('#292d2c', 0.52, 0.68);
  private readonly wheelMetal = this.material('#727672', 0.35, 0.85);
  private readonly timber = this.material('#5e4736', 0.92, 0.02);
  private readonly glass = this.material('#142a2c', 0.18, 0.55);
  private readonly lamp = this.material('#fff1b7', 0.32, 0.1, '#f6cd6f', 1.6);
  private readonly ballast = this.material('#665e50', 0.98, 0);
  private readonly pose: RailPose = { x: 0, z: 0, tangentX: 1, tangentZ: 0, yaw: 0 };
  private readonly trip: TripPose = { distance: 0, phase: 'docked', progress: 0 };
  private elapsed = 0;
  private moving = false;
  private preparedGift = false;
  private couplingElapsed = TAIL_COUPLING_SECONDS;
  private frontDoor = 0;
  private backDoor = 0;
  private serviceExited = true;
  private avatarReceived = false;
  private giftReceived = false;
  private roofStarted = false;
  private cargo: { group: THREE.Group; release: () => void } | null = null;
  private destroyed = false;
  private arrivals = 0;
  private coupler!: THREE.Mesh;
  private tailCoupler!: THREE.Mesh;
  private readonly couplingA = new THREE.Vector3();
  private readonly couplingB = new THREE.Vector3();
  private readonly couplingDirection = new THREE.Vector3();
  private readonly couplingUp = new THREE.Vector3(0, 1, 0);

  constructor(parent: THREE.Object3D) {
    this.root.name = '头像运输小火车';
    parent.add(this.root);
    this.buildRailway(); this.buildWarehouse(); this.buildStation();
    this.buildEngine(); this.buildWagon(); this.buildTail();
    this.root.add(this.engine, this.wagon, this.tail);
    this.arrivalGift = new ArrivalGift(this.root, STATION_ROOF);
    this.coupler = new THREE.Mesh(this.geometry('coupler', () => new THREE.CylinderGeometry(.023, .023, 1, 8)), this.iron);
    this.coupler.castShadow = true; this.root.add(this.coupler);
    this.tailCoupler = new THREE.Mesh(this.coupler.geometry, this.iron);
    this.tailCoupler.castShadow = true; this.tailCoupler.visible = false; this.root.add(this.tailCoupler);
    this.tail.visible = false;
    this.positionVehicles(0);
  }

  get docked() { return !this.moving; }
  get hasCargo() { return this.cargo !== null; }
  get loadingProgress() { return this.preparedGift ? Math.max(0, Math.min(1, (this.elapsed - GIFT_LOAD_START) / GIFT_LOADING_SECONDS)) : 1; }
  get giftLoadingElapsed() { return this.preparedGift && this.moving && this.elapsed >= GIFT_LOAD_START && this.elapsed < GIFT_LOAD_END ? this.elapsed - GIFT_LOAD_START : -1; }
  private get stationElapsed() { return this.elapsed - (this.preparedGift ? GIFT_LOADING_SECONDS : 0); }
  get readyToDepart() { return !this.preparedGift || this.couplingElapsed >= TAIL_COUPLING_SECONDS; }
  get presentation() { return this.arrivalGift.presentation; }
  get phase() {
    if (this.roofStarted && !this.arrivalGift.completed) {
      const phase = this.arrivalGift.diagnostics().phase;
      return phase === 'rising' ? 'roof-rising' : phase === 'opening' ? 'roof-opening' : 'gift-display';
    }
    if (this.moving) {
      if ((this.giftReceived || this.trip.phase === 'docked') && (this.frontDoor > 0 || this.backDoor > 0)) return 'closing';
      return this.trip.phase;
    }
    return this.preparedGift && !this.readyToDepart ? 'coupling' : this.cargo ? 'boarding' : 'docked';
  }
  get progress() { return this.moving ? this.trip.progress : 0; }

  carryLoadingGift(position: THREE.Vector3) {
    if (!this.destroyed && this.giftLoadingElapsed >= 0 && this.giftLoadingElapsed < 2) {
      this.arrivalGift.positionCargo(position.x, position.y, position.z);
    }
  }

  prepare(task: PrintTask) {
    if (this.destroyed || !this.docked || this.cargo) return;
    this.preparedGift = task.tier === 4; this.couplingElapsed = this.preparedGift ? 0 : TAIL_COUPLING_SECONDS;
    this.elapsed = 0; tripPose(0, this.trip, this.preparedGift);
    this.arrivalGift.prepare(task); this.tail.visible = this.preparedGift; this.tailCoupler.visible = false;
    this.avatarReceived = this.giftReceived = this.roofStarted = false;
    this.serviceExited = !this.preparedGift; this.setDoors(0, 0);
    if (this.preparedGift) this.positionTail(TAIL_PARK_DISTANCE);
  }

  load(group: THREE.Group, release: () => void): boolean {
    if (this.destroyed || !this.docked || this.cargo) return false;
    this.root.updateWorldMatrix(true, true);
    group.updateWorldMatrix(true, false);
    this.cargoPivot.attach(group);
    group.position.set(0, 0, 0);
    this.cargo = { group, release };
    return true;
  }

  depart() {
    if (this.destroyed || !this.docked || !this.cargo || !this.readyToDepart) return;
    this.elapsed = 0; this.moving = true;
    tripPose(0, this.trip, this.preparedGift);
  }

  update(deltaSeconds: number, paused: boolean) {
    if (this.destroyed) return;
    const dt = paused || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0 ? 0 : Math.min(.1, deltaSeconds);
    this.arrivalGift.update(dt, paused);
    if (!this.moving) {
      if (this.preparedGift) {
        this.couplingElapsed = advanceTripTime(this.couplingElapsed, dt, paused, TAIL_COUPLING_SECONDS);
        if (this.couplingElapsed > TAIL_COUPLING_SECONDS - 1e-9) this.couplingElapsed = TAIL_COUPLING_SECONDS;
        this.updateTailCoupling();
      }
      return;
    }
    const duration = this.preparedGift ? GIFT_TRIP_SECONDS : TRAIN_TRIP_SECONDS;
    this.elapsed = advanceTripTime(this.elapsed, dt, paused, duration);
    if (this.elapsed > duration - 1e-9) this.elapsed = duration;
    tripPose(this.elapsed, this.trip, this.preparedGift);
    this.positionVehicles(this.trip.distance);
    if (this.preparedGift && this.elapsed >= GIFT_LOAD_START + 2) {
      this.arrivalGift.positionCargo(this.tail.position.x, TRAIN_DOCK.y, this.tail.position.z);
    }
    if (!this.avatarReceived && this.trip.distance >= UNLOAD_DISTANCE) { this.avatarReceived = true; this.unload(); }
    if (this.preparedGift && !this.giftReceived && this.trip.distance >= GIFT_RECEIVE_DISTANCE - 1e-9) {
      this.giftReceived = true; this.tailCoupler.visible = false; this.arrivalGift.receiveAtStation();
    }
    this.updateDoors(dt);
    if (this.giftReceived && this.frontDoor === 0 && this.backDoor === 0 && !this.roofStarted) {
      this.tail.visible = false; this.roofStarted = this.arrivalGift.startRoofPresentation();
    }
    if (this.elapsed >= duration && this.frontDoor === 0 && this.backDoor === 0 && (!this.preparedGift || this.roofStarted && this.arrivalGift.completed)) {
      this.moving = false; this.preparedGift = false; this.arrivals++; this.positionVehicles(0);
    }
  }

  reset() {
    this.unload(); this.moving = false; this.elapsed = 0; this.arrivals = 0;
    this.preparedGift = false; this.couplingElapsed = TAIL_COUPLING_SECONDS;
    this.avatarReceived = this.giftReceived = this.roofStarted = false; this.serviceExited = true;
    this.tail.visible = false; this.tailCoupler.visible = false;
    this.setDoors(0, 0); this.arrivalGift.reset();
    tripPose(0, this.trip); this.trip.phase = 'docked'; this.positionVehicles(0);
  }

  diagnostics() { return { docked: this.docked, hasCargo: this.hasCargo, phase: this.phase, progress: this.progress, completedTrips: this.arrivals, cargoLimit: 1, tripSeconds: this.preparedGift ? GIFT_TRIP_SECONDS : TRAIN_TRIP_SECONDS,
    loadingProgress: this.loadingProgress, giftLoadingElapsed: this.giftLoadingElapsed, couplingProgress: this.couplingElapsed / TAIL_COUPLING_SECONDS, readyToDepart: this.readyToDepart, tailVisible: this.tail.visible,
    frontDoor: this.frontDoor, backDoor: this.backDoor, distance: this.trip.distance,
    entry: { arrived: this.stationElapsed >= STATION_OPEN_START, avatarReceived: this.avatarReceived, giftReceived: this.giftReceived, cargoYaw: this.wagon.rotation.y + this.cargoPivot.rotation.y },
    roof: { started: this.roofStarted, phase: this.arrivalGift.diagnostics().phase, completed: this.arrivalGift.completed }, gift: this.arrivalGift.diagnostics() }; }

  dispose() {
    if (this.destroyed) return;
    this.reset(); this.destroyed = true; this.root.removeFromParent();
    this.arrivalGift.dispose();
    // Instance attributes belong to each mesh, independently of shared geometry.
    this.root.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
    this.geometryCache.forEach(geometry => geometry.dispose());
    this.materials.forEach(material => material.dispose()); this.textures.forEach(texture => texture.dispose());
    this.root.clear();
  }

  private unload() {
    const cargo = this.cargo; this.cargo = null;
    if (!cargo) return;
    cargo.group.removeFromParent();
    cargo.release();
  }

  private positionVehicles(distance: number) {
    railPose(distance, this.pose);
    this.wagon.position.set(this.pose.x, 0, this.pose.z); this.wagon.rotation.y = this.pose.yaw;
    // The visible brass turntable counters the wagon heading, presenting the portrait forward.
    this.cargoPivot.rotation.y = -this.pose.yaw;
    railPose(distance + ENGINE_AHEAD, this.pose);
    this.engine.position.set(this.pose.x, 0, this.pose.z); this.engine.rotation.y = this.pose.yaw;
    const rotation = -distance / .116;
    this.engineWheels.forEach(wheel => { wheel.rotation.z = rotation; });
    this.wagonWheels.forEach(wheel => { wheel.rotation.z = -distance / .084; });
    this.connectingRods.forEach(rod => { rod.position.x = Math.cos(rotation) * .061; rod.position.y = .176 + Math.sin(rotation) * .061; });
    this.wheelPins.forEach(pin => { pin.position.x = Number(pin.userData.axle) + Math.cos(rotation) * .061; pin.position.y = .176 + Math.sin(rotation) * .061; });
    this.wagon.updateMatrixWorld(true); this.engine.updateMatrixWorld(true);
    this.couplingA.set(.72, .19, 0); this.wagon.localToWorld(this.couplingA); this.root.worldToLocal(this.couplingA);
    this.couplingB.set(-.76, .19, 0); this.engine.localToWorld(this.couplingB); this.root.worldToLocal(this.couplingB);
    this.coupler.position.copy(this.couplingA).add(this.couplingB).multiplyScalar(.5);
    this.couplingDirection.subVectors(this.couplingB, this.couplingA);
    this.coupler.scale.y = this.couplingDirection.length();
    if (this.coupler.scale.y > 1e-5) this.coupler.quaternion.setFromUnitVectors(this.couplingUp, this.couplingDirection.normalize());
    if (this.preparedGift && this.moving) this.positionTail(Math.min(distance - TAIL_BEHIND, UNLOAD_DISTANCE));
  }

  private positionTail(distance: number) {
    railPose(distance, this.pose); this.tail.position.set(this.pose.x, 0, this.pose.z); this.tail.rotation.y = this.pose.yaw;
    this.tailWheels.forEach(wheel => { wheel.rotation.z = -distance / .084; });
    this.tail.updateMatrixWorld(true); this.wagon.updateMatrixWorld(true);
    this.couplingA.set(-.72, .19, 0); this.wagon.localToWorld(this.couplingA); this.root.worldToLocal(this.couplingA);
    this.couplingB.set(.72, .19, 0); this.tail.localToWorld(this.couplingB); this.root.worldToLocal(this.couplingB);
    this.tailCoupler.position.copy(this.couplingA).add(this.couplingB).multiplyScalar(.5);
    this.couplingDirection.subVectors(this.couplingB, this.couplingA); this.tailCoupler.scale.y = this.couplingDirection.length();
    if (this.tailCoupler.scale.y > 1e-5) this.tailCoupler.quaternion.setFromUnitVectors(this.couplingUp, this.couplingDirection.normalize());
  }

  private setDoors(front: number, back: number) {
    this.frontDoor = THREE.MathUtils.clamp(front, 0, 1); this.backDoor = THREE.MathUtils.clamp(back, 0, 1);
    for (let i = 0; i < this.warehouseDoors.length; i++) {
      const closed = 1 - (i === 0 ? this.backDoor : this.frontDoor), door = this.warehouseDoors[i];
      door.scale.y = Math.max(.001, closed); door.position.y = STATION.clearHeight - (STATION.clearHeight - .07) / 2 * closed; door.visible = closed > .001;
    }
  }

  private rearExtent(vehicle: THREE.Group, halfLength: number, halfWidth: number) {
    return vehicle.position.z + Math.abs(Math.sin(vehicle.rotation.y)) * halfLength + Math.abs(Math.cos(vehicle.rotation.y)) * halfWidth;
  }

  private updateDoors(dt: number) {
    if (this.stationElapsed < STATION_OPEN_START) {
      if (this.preparedGift && !this.serviceExited && this.rearExtent(this.tail, .74, .44) < STATION.back - .04) this.serviceExited = true;
      this.setDoors(0, this.serviceExited ? Math.max(0, this.backDoor - dt / .5) : 1);
    } else if (this.stationElapsed < STATION_ENTRY_START) {
      const open = smooth((this.stationElapsed - STATION_OPEN_START) / (STATION_ENTRY_START - STATION_OPEN_START)); this.setDoors(open, open);
    } else {
      const lastCargoReceived = this.preparedGift ? this.giftReceived : this.avatarReceived;
      const exitClear = lastCargoReceived && this.rearExtent(this.wagon, .74, .44) < STATION.back - .04 && this.rearExtent(this.engine, .92, .44) < STATION.back - .04;
      this.setDoors(lastCargoReceived ? Math.max(0, this.frontDoor - dt / .6) : 1, exitClear ? Math.max(0, this.backDoor - dt / .6) : 1);
    }
  }

  private updateTailCoupling() {
    this.positionTail(tailLoadingDistance(this.couplingElapsed));
    this.setDoors(0, smooth(this.couplingElapsed / .5));
    this.tailCoupler.visible = this.couplingElapsed >= TAIL_COUPLING_SECONDS;
  }


  private buildRailway() {
    const system = this;
    class RailCurve extends THREE.Curve<THREE.Vector3> {
      private readonly p: RailPose = { x: 0, z: 0, tangentX: 1, tangentZ: 0, yaw: 0 };
      constructor(private readonly side: number) { super(); }
      getPoint(t: number, target = new THREE.Vector3()) {
        railPose(t * TRACK_LENGTH, this.p);
        return target.set(this.p.x - this.p.tangentZ * this.side, .044, this.p.z + this.p.tangentX * this.side);
      }
    }
    for (const side of [-TRACK.gauge / 2, TRACK.gauge / 2]) {
      const rail = new THREE.Mesh(system.geometry(`rail-${side}`, () => new THREE.TubeGeometry(new RailCurve(side), 240, .017, 5, true)), this.wheelMetal);
      rail.receiveShadow = true; this.root.add(rail);
    }
    const ties = new THREE.InstancedMesh(this.geometry('ties', () => new THREE.BoxGeometry(.075, .024, .72)), this.timber, 108);
    const shoe = new THREE.Object3D();
    for (let i = 0; i < 108; i++) {
      railPose(i / 108 * TRACK_LENGTH, this.pose);
      shoe.position.set(this.pose.x, .014, this.pose.z); shoe.rotation.y = this.pose.yaw; shoe.updateMatrix(); ties.setMatrixAt(i, shoe.matrix);
    }
    ties.receiveShadow = true; ties.instanceMatrix.needsUpdate = true; this.root.add(ties);
  }

  private buildEngine() {
    const r = this.engine;
    this.box(r, [1.46, .12, .64], [0, .23, 0], this.pineDark, .035);
    this.box(r, [1.43, .035, .72], [0, .303, 0], this.brass, .014);
    this.cylinder(r, .235, .235, .79, [.2, .55, 0], 'x', this.pine);
    this.cylinder(r, .243, .243, .05, [.59, .55, 0], 'x', this.iron);
    this.cylinder(r, .19, .19, .025, [.622, .55, 0], 'x', this.pineDark);
    for (const x of [-.07, .31, .49]) this.cylinder(r, .241, .241, .018, [x, .55, 0], 'x', this.brass);
    this.box(r, [.55, .64, .64], [-.48, .625, 0], this.pine, .045);
    this.box(r, [.68, .07, .79], [-.48, .978, 0], this.cream, .035);
    for (const z of [-.329, .329]) {
      this.box(r, [.36, .27, .025], [-.48, .76, z], this.brass, .012);
      this.box(r, [.30, .215, .029], [-.48, .76, z * 1.017], this.glass, .014);
      this.box(r, [.025, .23, .034], [-.48, .76, z * 1.025], this.cream, .003);
      this.box(r, [.43, .025, .025], [-.48, .45, z * 1.08], this.brass, .005);
    }
    this.cylinder(r, .09, .11, .28, [.43, .86, 0], 'y', this.iron);
    this.cylinder(r, .125, .095, .065, [.43, 1.022, 0], 'y', this.brass);
    this.cylinder(r, .08, .10, .10, [.03, .84, 0], 'y', this.brass);
    this.cylinder(r, .11, .11, .055, [.665, .63, 0], 'x', this.brass);
    this.cylinder(r, .077, .077, .014, [.701, .63, 0], 'x', this.lamp);
    this.box(r, [.18, .11, .7], [.77, .215, 0], this.iron, .012);
    for (const z of [-.29, -.145, 0, .145, .29]) {
      const bar = this.box(r, [.25, .025, .025], [.78, .145, z], this.brass, .005); bar.rotation.z = .45;
    }
    for (const z of [-.347, .347]) {
      this.box(r, [.94, .035, .11], [.03, .306, z], this.cream, .007);
      for (const x of [-.46, 0, .46]) {
        const wheel = this.wheel(r, .116, [x, .176, z], this.pineDark); this.engineWheels.push(wheel);
        const pin = this.cylinder(r, .024, .024, .028, [x + .061, .176, z * 1.12], 'z', this.brass); pin.userData.axle = x; this.wheelPins.push(pin);
      }
      this.connectingRods.push(this.box(r, [.99, .03, .035], [0, .176, z * 1.14], this.brass, .012));
      const plate = this.label('印 象 01', '#d6bc79', '#24463c', 256, 96);
      const mesh = new THREE.Mesh(this.geometry('engine-label', () => new THREE.PlaneGeometry(.35, .13)), plate);
      mesh.position.set(-.48, .52, z * .955); if (z < 0) mesh.rotation.y = Math.PI; r.add(mesh);
    }
  }

  private buildWagon() {
    const r = this.wagon;
    this.box(r, [1.42, .075, .77], [0, .173, 0], this.pineDark, .018);
    this.box(r, [1.42, .035, .83], [0, .2173, 0], this.timber, .013);
    for (const x of [-.52, -.26, 0, .26, .52]) this.box(r, [.012, .003, .81], [x, .236, 0], this.iron, 0);
    for (const z of [-.405, .405]) this.box(r, [1.44, .035, .025], [0, .231, z], this.brass, .004);
    for (const z of [-.315, .315]) for (const x of [-.48, .48]) this.wagonWheels.push(this.wheel(r, .084, [x, .144, z], this.iron));
    this.cylinder(r, .28, .28, .01, [0, TRAIN_DOCK.y - .005, 0], 'y', this.brass);
    this.cargoPivot.position.y = TRAIN_DOCK.y; r.add(this.cargoPivot);
    // Small retaining stops leave the transfer gripper and the portrait unobstructed.
    for (const x of [-.6, .6]) for (const z of [-.32, .32]) this.box(r, [.045, .09, .045], [x, .272, z], this.brass, .006);
  }

  private buildTail() {
    const r = this.tail; r.name = '第4档礼物尾车';
    this.box(r, [1.42, .075, .77], [0, .173, 0], this.pineDark, .018);
    this.box(r, [1.42, .035, .83], [0, .2173, 0], this.cream, .013);
    this.box(r, [.64, .01, .64], [0, TRAIN_DOCK.y - .005, 0], this.brass, .014);
    for (const z of [-.405, .405]) this.box(r, [1.44, .035, .025], [0, .231, z], this.brass, .004);
    for (const z of [-.315, .315]) for (const x of [-.48, .48]) this.tailWheels.push(this.wheel(r, .084, [x, .144, z], this.iron));
    for (const x of [-.60, .60]) for (const z of [-.32, .32]) this.box(r, [.045, .09, .045], [x, .272, z], this.brass, .006);
    const plaque = new THREE.Mesh(this.geometry('gift-wagon-label', () => new THREE.PlaneGeometry(.58, .095)), this.label('好 运 专 车', '#234f46', '#d9d1b8', 256, 64));
    plaque.position.set(0, .185, .421); r.add(plaque);
  }

  private buildWarehouse() {
    const r = new THREE.Group(); r.name = '门控到站车站'; r.position.set(STATION.x, 0, STATION.z); this.root.add(r);
    for (const x of [-.975, .975]) this.box(r, [.3, .055, 1.98], [x, .0275, 0], this.iron, .012);
    // Track remains open beneath the cargo-height roof. Side walls obscure the unload point.
    for (const x of [-1.06, 1.06]) {
      this.box(r, [.12, 2.54, 1.90], [x, 1.32, 0], this.pineDark, .018);
      for (const z of [-.82, -.41, 0, .41, .82]) this.box(r, [.018, 2.47, .026], [x + Math.sign(x) * .069, 1.32, z], this.brass, .004);
    }
    // Four frame panels leave an actual .8 × .8 lift opening through the roof.
    for (const z of [-.735, .735]) this.box(r, [2.39, .1, .67], [0, 2.64, z], this.pine, .012);
    for (const x of [-.7975, .7975]) this.box(r, [.795, .1, .8], [x, 2.64, 0], this.pine, .012);
    for (const z of [-.95, .95]) this.box(r, [2.13, .14, .08], [0, 2.52, z], this.cream, .012);
    for (const z of [-.95, .95]) {
      const door = this.box(r, [STATION.clearWidth, STATION.clearHeight - .07, .035], [0, (STATION.clearHeight + .07) / 2, z], this.iron, .004);
      door.name = z > 0 ? '正面到站卷帘门' : '背面服务卷帘门';
      const ribs = new THREE.InstancedMesh(this.geometry('door-ribs', () => new THREE.BoxGeometry(1.96, .012, .009)), this.wheelMetal, 15);
      const placement = new THREE.Object3D();
      for (let i = 0; i < 15; i++) { placement.position.set(0, -1.05 + i * .15, Math.sign(z) * .023); placement.updateMatrix(); ribs.setMatrixAt(i, placement.matrix); }
      ribs.receiveShadow = true; door.add(ribs);
      this.box(door, [1.97, .055, .045], [0, -1.14, 0], this.wheelMetal, .005);
      this.box(door, [.43, .045, .035], [0, -.99, Math.sign(z) * .043], this.brass, .009);
      this.warehouseDoors.push(door);
    }
    const sign = new THREE.Mesh(this.geometry('warehouse-sign', () => new THREE.PlaneGeometry(1.09, .16)), this.label('作品归档 · 02', '#394438', '#ddd4bc', 512, 96));
    sign.position.set(0, 2.52, 1.0); r.add(sign);
    for (const x of [-.78, .78]) this.box(r, [.04, .035, .04], [x, 2.30, 1.0], this.lamp, .01);
    const roofRibs = new THREE.InstancedMesh(this.geometry('roof-rib', () => new THREE.BoxGeometry(2.37, .018, .035)), this.pineDark, 12);
    const placement = new THREE.Object3D();
    for (let i = 0; i < 12; i++) { placement.position.set(0, 2.702, (i < 6 ? -1 : 1) * (.47 + (i % 6) * .11)); placement.updateMatrix(); roofRibs.setMatrixAt(i, placement.matrix); }
    roofRibs.receiveShadow = true; roofRibs.castShadow = true; r.add(roofRibs);
  }

  private buildStation() {
    const r = new THREE.Group(); this.root.add(r);
    this.box(r, [1.52, .1, .35], [TRAIN_DOCK.x, .06, .72], this.ballast, .025);
    this.box(r, [1.52, .022, .36], [TRAIN_DOCK.x, .124, .72], this.cream, .012);
    const stripe = new THREE.InstancedMesh(this.geometry('platform-stripe', () => new THREE.BoxGeometry(.058, .005, .10)), this.brass, 12);
    const p = new THREE.Object3D();
    for (let i = 0; i < 12; i++) { p.position.set(TRAIN_DOCK.x - .66 + i * .12, .138, .84); p.updateMatrix(); stripe.setMatrixAt(i, p.matrix); }
    r.add(stripe);
    // Deliberately short: the station sign never enters the card/gripper flight path.
    const sign = new THREE.Mesh(this.geometry('station-sign', () => new THREE.PlaneGeometry(1.10, .14)), this.label('印 象 发 车 站', '#ece4cc', '#294d43', 512, 80));
    sign.position.set(TRAIN_DOCK.x, .17, .914); r.add(sign);
  }

  private material(color: string, roughness: number, metalness: number, emissive = '#000000', emissiveIntensity = 0) {
    const value = new THREE.MeshStandardMaterial({ color, roughness, metalness, emissive, emissiveIntensity }); this.materials.add(value); return value;
  }

  private geometry(key: string, create: () => THREE.BufferGeometry) {
    let value = this.geometryCache.get(key); if (!value) { value = create(); this.geometryCache.set(key, value); } return value;
  }

  private box(parent: THREE.Object3D, size: [number, number, number], position: [number, number, number], material: THREE.Material, radius = .01) {
    const key = `box-${size.join(',')}-${radius}`;
    const mesh = new THREE.Mesh(this.geometry(key, () => radius ? new RoundedBoxGeometry(...size, 1, Math.min(radius, Math.min(...size) / 2)) : new THREE.BoxGeometry(...size)), material);
    mesh.position.set(...position); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }

  private cylinder(parent: THREE.Object3D, top: number, bottom: number, height: number, position: [number, number, number], axis: 'x' | 'y' | 'z', material: THREE.Material) {
    const mesh = new THREE.Mesh(this.geometry(`cyl-${top}-${bottom}-${height}`, () => new THREE.CylinderGeometry(top, bottom, height, 20)), material);
    if (axis === 'x') mesh.rotation.z = -Math.PI / 2; if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    mesh.position.set(...position); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }

  private wheel(parent: THREE.Object3D, radius: number, position: [number, number, number], centerMaterial: THREE.Material) {
    const wheel = new THREE.Mesh(this.geometry(`wheel-${radius}`, () => { const value = new THREE.CylinderGeometry(radius, radius, .055, 20); value.rotateX(Math.PI / 2); return value; }), this.wheelMetal);
    wheel.position.set(...position); parent.add(wheel); wheel.castShadow = true; wheel.receiveShadow = true;
    const hub = new THREE.Mesh(this.geometry(`hub-${radius}`, () => { const value = new THREE.CylinderGeometry(radius * .72, radius * .72, .06, 12); value.rotateX(Math.PI / 2); return value; }), centerMaterial); wheel.add(hub);
    return wheel;
  }

  private label(text: string, foreground: string, background: string, width: number, height: number) {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d')!; context.fillStyle = background; context.fillRect(0, 0, width, height);
    context.strokeStyle = foreground; context.lineWidth = 2; context.strokeRect(7, 7, width - 14, height - 14);
    context.fillStyle = foreground; context.textAlign = 'center'; context.textBaseline = 'middle'; context.font = `600 ${height * .47}px "PingFang SC", sans-serif`; context.fillText(text, width / 2, height / 2);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; this.textures.add(texture);
    const material = new THREE.MeshStandardMaterial({ map: texture, roughness: .58, metalness: .18 }); this.materials.add(material); return material;
  }
}
