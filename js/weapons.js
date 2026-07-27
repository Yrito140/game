import * as THREE from 'three';
import { sfx } from './audio.js';

/* ============================================================
   Оружие игрока. Стрельба идёт НЕ рейкастом, а реальными
   пулями через BallisticsSystem (скорость, падение, ветер,
   сопротивление воздуха, рикошет, пробитие материалов).
   ============================================================ */
const WEAPON_DEFS = {
  rifle: {
    name: 'AR-15 · 5.56×45', cartridge: '5.56x45', magSize: 30, reserveMax: 150,
    fireDelay: 0.095, spread: 0.0055, auto: true, recoil: 0.9,
  },
  pistol: {
    name: 'M9 · 9×19', cartridge: '9x19', magSize: 12, reserveMax: 72,
    fireDelay: 0.2, spread: 0.011, auto: false, recoil: 0.7,
  },
  dmr: {
    name: 'СВД · 7.62×54', cartridge: '7.62x54', magSize: 10, reserveMax: 60,
    fireDelay: 0.55, spread: 0.0016, auto: false, recoil: 2.1,
  },
};

export class WeaponSystem {
  /**
   * @param {THREE.Camera} camera
   * @param {THREE.Scene} scene
   * @param {object} ballistics BallisticsSystem instance
   */
  constructor(camera, scene, ballistics) {
    this.camera = camera;
    this.scene = scene;
    this.ballistics = ballistics;

    this.ammo = {
      rifle: { mag: 30, reserve: 120 },
      pistol: { mag: 12, reserve: 48 },
      dmr: { mag: 10, reserve: 40 },
    };
    this.grenades = 3;
    this.current = 'rifle';
    this.reloading = false;
    this.fireCooldown = 0;

    // отдача (камера подкидывается, возвращается плавно)
    this.recoilPitch = 0;
    this.recoilYaw = 0;

    this.viewGroup = new THREE.Group();
    camera.add(this.viewGroup);

    this.gunMeshes = {
      rifle: this._buildRifleMesh(),
      pistol: this._buildPistolMesh(),
      dmr: this._buildDmrMesh(),
    };
    Object.values(this.gunMeshes).forEach(m => this.viewGroup.add(m));
    this._applyVisibility();

    this.muzzleFlash = new THREE.PointLight(0xffcc77, 0, 9);
    scene.add(this.muzzleFlash);

    this.grenadesActive = [];

    this.onHitmarker = null;    // (headshot)
    this.onShotFired = null;    // (worldPos) -> подавление ИИ
  }

  _buildRifleMesh() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 0.65), new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.4, metalness: 0.6 }));
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.22, 0.1), new THREE.MeshStandardMaterial({ color: 0x101010 }));
    mag.position.set(0, -0.16, 0.08);
    const sight = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.12), new THREE.MeshStandardMaterial({ color: 0x0a0a0a }));
    sight.position.set(0, 0.1, -0.05);
    g.add(body, mag, sight);
    g.position.set(0.28, -0.24, -0.55);
    return g;
  }

  _buildPistolMesh() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.16, 0.32), new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.4, metalness: 0.7 }));
    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.09), new THREE.MeshStandardMaterial({ color: 0x151515 }));
    grip.position.set(0, -0.16, 0.09);
    g.add(body, grip);
    g.position.set(0.24, -0.22, -0.42);
    return g;
  }

  _buildDmrMesh() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.13, 0.95), new THREE.MeshStandardMaterial({ color: 0x2b2119, roughness: 0.5, metalness: 0.4 }));
    const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.3, 10), new THREE.MeshStandardMaterial({ color: 0x0c0c0c, metalness: 0.6 }));
    scope.rotation.x = Math.PI / 2;
    scope.position.set(0, 0.12, -0.1);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.1), new THREE.MeshStandardMaterial({ color: 0x1a140f }));
    mag.position.set(0, -0.15, 0.05);
    g.add(body, scope, mag);
    g.position.set(0.26, -0.23, -0.62);
    return g;
  }

  _applyVisibility() {
    for (const key in this.gunMeshes) this.gunMeshes[key].visible = (key === this.current);
  }

  /** ПЗРК выбирается в main.js: там скрываем всё стрелковое оружие. */
  setViewVisible(v) { this.viewGroup.visible = v; }

  switchWeapon(key) {
    if (!WEAPON_DEFS[key] || this.reloading) return;
    this.current = key;
    this._applyVisibility();
  }

  get def() { return WEAPON_DEFS[this.current]; }
  get ammoState() { return this.ammo[this.current]; }

  reload() {
    if (this.reloading) return;
    const a = this.ammoState, d = this.def;
    if (a.mag === d.magSize || a.reserve === 0) return;
    this.reloading = true;
    sfx.reload();
    setTimeout(() => {
      const need = d.magSize - a.mag;
      const take = Math.min(need, a.reserve);
      a.mag += take; a.reserve -= take;
      this.reloading = false;
    }, 1000);
  }

  addAmmo() {
    const a = this.ammoState, d = this.def;
    a.reserve = Math.min(d.reserveMax, a.reserve + Math.floor(d.reserveMax * 0.4));
  }

  /**
   * Выстрел реальной пулей.
   * @param {boolean} alive
   * @param {object} opts { moving: boolean, crouching: boolean, inVehicle: boolean }
   */
  shoot(alive, opts = {}) {
    if (!alive || this.reloading || this.fireCooldown > 0) return;
    const a = this.ammoState, d = this.def;
    if (a.mag <= 0) { this.reload(); return; }
    a.mag--;
    this.fireCooldown = d.fireDelay;

    this.current === 'pistol' ? sfx.shootPistol() : sfx.shootRifle();

    const gunMesh = this.gunMeshes[this.current];
    gunMesh.position.z += 0.05;

    const origin = new THREE.Vector3();
    this.camera.getWorldPosition(origin);
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    origin.addScaledVector(dir, 0.45);

    this.muzzleFlash.position.copy(origin);
    this.muzzleFlash.intensity = 3.4;

    // разброс: стоя/присед точнее, в движении и из машины — хуже
    let spread = d.spread;
    if (opts.crouching) spread *= 0.6;
    if (opts.moving) spread *= 1.9;
    if (opts.inVehicle) spread *= 2.6;

    this.ballistics.fire({
      origin, direction: dir,
      cartridge: d.cartridge,
      faction: 'blue',
      owner: 'player',
      isPlayerShot: true,
      spreadRad: spread,
      tracer: this.current === 'dmr' ? 0.9 : 0.35,
    });

    // отдача
    this.recoilPitch += d.recoil * 0.0075;
    this.recoilYaw += (Math.random() - 0.5) * d.recoil * 0.005;

    if (this.onShotFired) this.onShotFired(origin.clone().addScaledVector(dir, 18));
  }

  /** возвращает и гасит текущую отдачу (применяется к углам обзора) */
  consumeRecoil() {
    const out = { pitch: this.recoilPitch, yaw: this.recoilYaw };
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    return out;
  }

  throwGrenade() {
    if (this.grenades <= 0) return;
    this.grenades--;
    sfx.grenadeThrow();

    const geo = new THREE.SphereGeometry(0.1, 8, 8);
    const mat = new THREE.MeshStandardMaterial({ color: 0x2f3a2a });
    const mesh = new THREE.Mesh(geo, mat);
    const start = new THREE.Vector3();
    this.camera.getWorldPosition(start);
    mesh.position.copy(start);
    mesh.castShadow = true;
    this.scene.add(mesh);

    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const velocity = dir.multiplyScalar(18).add(new THREE.Vector3(0, 5, 0));

    this.grenadesActive.push({ mesh, velocity, life: 0, fuse: 1.8 });
  }

  update(dt, groundHeightFn, onExplode) {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    for (const key in this.gunMeshes) {
      const base = key === 'pistol' ? -0.42 : (key === 'dmr' ? -0.62 : -0.55);
      this.gunMeshes[key].position.z += (base - this.gunMeshes[key].position.z) * dt * 12;
    }
    this.muzzleFlash.intensity += (0 - this.muzzleFlash.intensity) * dt * 20;

    // гранаты: физика + замедлитель
    for (let i = this.grenadesActive.length - 1; i >= 0; i--) {
      const g = this.grenadesActive[i];
      g.velocity.y -= 18 * dt;
      g.mesh.position.addScaledVector(g.velocity, dt);
      const gh = groundHeightFn ? groundHeightFn(g.mesh.position.x, g.mesh.position.z) : 0;
      if (g.mesh.position.y <= gh + 0.1) {
        g.mesh.position.y = gh + 0.1;
        g.velocity.multiplyScalar(0.4);
        g.velocity.y = Math.abs(g.velocity.y) * 0.3;
      }
      g.fuse -= dt;
      if (g.fuse <= 0) {
        sfx.explosion();
        if (onExplode) onExplode(g.mesh.position.clone());
        this.scene.remove(g.mesh);
        g.mesh.geometry.dispose(); g.mesh.material.dispose();
        this.grenadesActive.splice(i, 1);
      }
    }
  }
}

export { WEAPON_DEFS };
