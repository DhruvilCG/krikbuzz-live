/**
 * Procedural cricketer built from shared low-poly parts. Original geometry, no external
 * assets. One rig supports every clip in Animations/poses.
 */
import * as THREE from 'three';
import { blendPose, newPose, samplePose, type ClipName } from '../Animations/poses';

export type Outfit = 'fielder' | 'bowler' | 'keeper' | 'batter' | 'umpire';
const SKIN = ['#8d5a3a', '#a56b46', '#74472c', '#b97f58'];

/** Geometry and materials shared by every figure in a scene. */
export class FigureKit {
  private geometries: THREE.BufferGeometry[] = [];
  private materials = new Map<string, THREE.MeshStandardMaterial>();
  private g = <T extends THREE.BufferGeometry>(x: T) => { this.geometries.push(x); return x; };

  readonly torso = this.g(torsoGeometry());
  readonly hips = this.g(new THREE.SphereGeometry(0.155, 14, 10).scale(1.08, 0.6, 0.76));
  readonly head = this.g(new THREE.SphereGeometry(0.108, 16, 12).scale(0.92, 1.14, 1));
  readonly neck = this.g(new THREE.CylinderGeometry(0.05, 0.058, 0.1, 8));
  readonly upperArm = this.g(limb(0.062, 0.05, 0.29));
  readonly sleeve = this.g(limb(0.08, 0.071, 0.19));
  readonly shoulder = this.g(new THREE.SphereGeometry(0.083, 12, 9));
  readonly joint = this.g(new THREE.SphereGeometry(0.05, 10, 8));
  readonly knee = this.g(new THREE.SphereGeometry(0.072, 10, 8));
  readonly collar = this.g(new THREE.TorusGeometry(0.066, 0.016, 6, 16).rotateX(Math.PI / 2));
  readonly foreArm = this.g(limb(0.048, 0.036, 0.26));
  readonly thigh = this.g(limb(0.095, 0.072, 0.44));
  readonly shin = this.g(limb(0.07, 0.05, 0.43));
  readonly shoe = this.g(new THREE.BoxGeometry(0.095, 0.075, 0.27).translate(0, -0.45, 0.055));
  readonly hand = this.g(new THREE.SphereGeometry(0.045, 8, 6).scale(1, 1.25, 0.8));
  readonly glove = this.g(new THREE.SphereGeometry(0.064, 8, 6).scale(1, 1.25, 1));
  readonly keeperGlove = this.g(new THREE.SphereGeometry(0.095, 8, 6).scale(1, 1.3, 0.6));
  readonly cap = this.g(new THREE.SphereGeometry(0.118, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.96, 0.95, 1.05));
  readonly peak = this.g(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 14, 1, false, -Math.PI / 2, Math.PI).scale(0.95, 1, 1.25));
  readonly brim = this.g(new THREE.CylinderGeometry(0.21, 0.22, 0.015, 18));
  readonly helmet = this.g(new THREE.SphereGeometry(0.138, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62));
  readonly grille = this.g(new THREE.TorusGeometry(0.108, 0.007, 5, 14, Math.PI).rotateX(Math.PI / 2));
  readonly pad = this.g(new THREE.CapsuleGeometry(0.085, 0.42, 4, 10).scale(1, 1, 0.6).translate(0, -0.16, 0.045));
  readonly blade = this.g(new THREE.BoxGeometry(0.108, 0.56, 0.05).translate(0, -0.5, 0));
  readonly handle = this.g(new THREE.CylinderGeometry(0.018, 0.018, 0.32, 8).translate(0, -0.08, 0));

  material(color: string, roughness = 0.75): THREE.MeshStandardMaterial {
    const key = `${color}|${roughness}`;
    let m = this.materials.get(key);
    if (!m) this.materials.set(key, (m = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 })));
    return m;
  }
  dispose() {
    this.geometries.forEach((x) => x.dispose());
    this.materials.forEach((x) => x.dispose());
  }
}

/** Tapered limb hanging down from its joint. */
function limb(top: number, bottom: number, length: number) {
  return new THREE.CylinderGeometry(top, bottom, length, 10).translate(0, -length / 2, 0);
}
function torsoGeometry() {
  const profile = [[0.001, 0], [0.135, 0], [0.14, 0.1], [0.155, 0.24], [0.185, 0.38], [0.19, 0.47], [0.15, 0.54], [0.06, 0.575], [0.001, 0.58]].map(([r, y]) => new THREE.Vector2(r, y));
  return new THREE.LatheGeometry(profile, 16).scale(1.08, 1, 0.68);
}

export class Figure {
  readonly root = new THREE.Group();
  private body = new THREE.Group();
  private torso = new THREE.Group();
  private head = new THREE.Group();
  private arms: Record<'l' | 'r', { shoulder: THREE.Group; elbow: THREE.Group }>;
  private legs: Record<'l' | 'r', { hip: THREE.Group; knee: THREE.Group }>;
  private bat: THREE.Group | null = null;
  private pose = newPose();
  private target = newPose();
  private fresh = true;
  private stride = 0;
  private pace = 0;

  constructor(kit: FigureKit, readonly outfit: Outfit, colors: { shirt: string; trim: string }, index: number) {
    const umpire = outfit === 'umpire';
    const shirt = kit.material(umpire ? '#e9edf2' : colors.shirt);
    const trousers = kit.material(umpire ? '#1c2230' : colors.shirt);
    const trim = kit.material(umpire ? '#1c2230' : colors.trim, 0.6);
    const skin = kit.material(SKIN[index % SKIN.length], 0.6);
    const white = kit.material('#f1f3f5', 0.6);
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D, y = 0, z = 0) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(0, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    this.root.add(this.body);
    this.torso.position.y = 0.92;
    this.body.add(this.torso);
    mesh(kit.hips, trousers, this.torso, 0.02);
    mesh(kit.torso, shirt, this.torso, 0.02);
    mesh(kit.neck, skin, this.torso, 0.62);
    mesh(kit.collar, trim, this.torso, 0.585);
    this.head.position.y = 0.76;
    this.torso.add(this.head);
    mesh(kit.head, skin, this.head);
    if (outfit === 'batter') {
      mesh(kit.helmet, trim, this.head, 0.02);
      for (const y of [-0.035, -0.07]) mesh(kit.grille, kit.material('#aeb7c4', 0.35), this.head, y, 0.02);
      mesh(kit.peak, trim, this.head, 0.03, 0.1);
    } else {
      mesh(kit.cap, trim, this.head, 0.028);
      if (umpire) mesh(kit.brim, kit.material('#e9edf2'), this.head, 0.035);
      else mesh(kit.peak, trim, this.head, 0.035, 0.07);
    }

    const arm = (side: 1 | -1) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(0.205 * side, 0.505, 0);
      this.torso.add(shoulder);
      mesh(kit.upperArm, skin, shoulder);
      mesh(kit.shoulder, shirt, shoulder);
      mesh(kit.sleeve, shirt, shoulder);
      const elbow = new THREE.Group();
      elbow.position.y = -0.28;
      shoulder.add(elbow);
      mesh(kit.joint, skin, elbow);
      mesh(kit.foreArm, skin, elbow);
      if (outfit === 'keeper') mesh(kit.keeperGlove, trim, elbow, -0.31);
      else if (outfit === 'batter') mesh(kit.glove, white, elbow, -0.29);
      else mesh(kit.hand, skin, elbow, -0.29);
      return { shoulder, elbow };
    };
    // The figure faces +Z, so its left side is +X.
    this.arms = { l: arm(1), r: arm(-1) };

    const leg = (side: 1 | -1) => {
      const hip = new THREE.Group();
      hip.position.set(0.095 * side, 0.92, 0);
      this.body.add(hip);
      mesh(kit.shoulder, trousers, hip).scale.setScalar(1.13);
      mesh(kit.thigh, trousers, hip);
      const knee = new THREE.Group();
      knee.position.y = -0.43;
      hip.add(knee);
      mesh(kit.knee, trousers, knee);
      mesh(kit.shin, trousers, knee);
      mesh(kit.shoe, white, knee);
      if (outfit === 'batter' || outfit === 'keeper') mesh(kit.pad, white, knee);
      return { hip, knee };
    };
    this.legs = { l: leg(1), r: leg(-1) };

    if (outfit === 'batter') {
      this.bat = new THREE.Group();
      this.bat.position.y = -0.29;
      mesh(kit.handle, kit.material('#20242c'), this.bat);
      mesh(kit.blade, kit.material('#d9b98a', 0.55), this.bat);
      this.arms.r.elbow.add(this.bat);
    }
  }

  setMirror(mirror: number) { this.body.scale.x = mirror; }

  /** Teleports, for entrances. The next update eases in from here. */
  place(x: number, z: number) { this.root.position.set(x, 0, z); this.stride = 0; }
  set visible(v: boolean) { this.root.visible = v; }

  get x() { return this.root.position.x; }
  get z() { return this.root.position.z; }

  /**
   * Between balls: walks (or jogs, if far) to a mark instead of jumping there, then settles
   * into the given clip.
   */
  settle(x: number, z: number, heading: number, clip: ClipName, u: number, dt: number) {
    const dx = x - this.x;
    const dz = z - this.z;
    const left = Math.hypot(dx, dz);
    if (this.fresh || left < 0.12) return this.update(x, z, heading, clip, u, dt);
    if (this.stride === 0) this.pace = Math.min(7, Math.max(1.7, left / 3, left / 10));
    const step = Math.min(left, this.pace * dt);
    this.stride += step / (this.pace > 3 ? 2.6 : 1.7);
    this.update(this.x + (dx / left) * step, this.z + (dz / left) * step, Math.atan2(dx, dz), this.pace > 3 ? 'run' : 'walk', this.stride, dt, true);
  }

  update(x: number, z: number, heading: number, clip: ClipName, u: number, dt: number, moving = false) {
    if (!moving) this.stride = 0;
    this.root.position.set(x, 0, z);
    samplePose(clip, u, this.target);
    blendPose(this.pose, this.target, this.fresh ? 1 : 1 - Math.exp(-dt * 16));
    // Turn the short way round.
    const turn = Math.atan2(Math.sin(heading - this.root.rotation.y), Math.cos(heading - this.root.rotation.y));
    this.root.rotation.y += this.fresh ? turn : turn * (1 - Math.exp(-dt * 12));
    this.fresh = false;

    const p = this.pose;
    this.body.position.y = p.y * (p.tip > 0.6 ? 0 : 1) + (p.tip > 0.6 ? 0.12 : 0);
    this.body.rotation.x = p.tip;
    this.torso.rotation.set(p.pitch, p.yaw, p.roll);
    this.head.rotation.set(p.headPitch, p.headYaw - p.yaw * 0.5, 0);
    this.arms.l.shoulder.rotation.set(-p.alf, 0, p.alo);
    this.arms.r.shoulder.rotation.set(-p.arf, 0, -p.aro);
    this.arms.l.elbow.rotation.x = -p.ale;
    this.arms.r.elbow.rotation.x = -p.are;
    this.legs.l.hip.rotation.set(-p.llf, 0, p.llo);
    this.legs.r.hip.rotation.set(-p.lrf, 0, -p.lro);
    this.legs.l.knee.rotation.x = p.llk;
    this.legs.r.knee.rotation.x = p.lrk;
    if (this.bat) this.bat.rotation.x = p.bat;
  }
}
