import * as THREE from 'three';
import { sfx, engineLoop } from './audio.js';
import { WATER_LEVEL, pondFactor } from './utils.js';

/* ============================================================
   Player-drivable vehicle with fuel, damage and repair.
     * fuel is consumed by throttle/idle; empty tank = no engine
     * hull HP drops from explosions, gunfire, collisions and
       high-speed impacts; at 0 the vehicle burns and is unusable
       until repaired with a repair kit
     * headlights turn on at night, smoke/fire particles show damage
   ============================================================ */
export class Vehicle {
  constructor(scene, x, z, getGroundHeight, opts = {}) {
    this.scene = scene;
    this.getGroundHeight = getGroundHeight;
    this.name = opts.name || 'ВНЕДОРОЖНИК';
    this.speed = 0;
    this.maxSpeed = 22;
    this.accel = 12;
    this.brake = 18;
    this.turnRate = 1.8;
    this.heading = 0;
    this.occupied = false;

    // --- economy / damage model ---
    this.maxHp = 100;
    this.hp = 100;
    this.destroyed = false;
    this.maxFuel = 100;
    this.fuel = opts.fuel ?? 62;
    this.idleBurn = 0.35;    // fuel units per second at idle
    this.driveBurn = 2.4;    // extra per second at full throttle
    this.engineOn = false;

    this.mesh = this._buildMesh();
    const y0 = getGroundHeight(x, z);
    this.mesh.position.set(x, y0 + 0.5, z);
    scene.add(this.mesh);

    this._cameraOffset = new THREE.Vector3(0, 2.4, 6.5);
    this._smoke = [];
    this._smokeTimer = 0;
    this._impactCooldown = 0;
  }

  _buildMesh() {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3b5a3f, roughness: 0.6, metalness: 0.2 });
    this.bodyMat = bodyMat;
    const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.9, 4), bodyMat);
    body.position.y = 0.55; body.castShadow = true; body.receiveShadow = true;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.7, 2), new THREE.MeshStandardMaterial({ color: 0x2a3a2c }));
    cabin.position.set(0, 1.15, -0.2); cabin.castShadow = true;
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.25, 0.2), new THREE.MeshStandardMaterial({ color: 0x22271f, metalness: 0.4 }));
    bumper.position.set(0, 0.45, 2.05);
    g.add(body, cabin, bumper);
    this.body = body;

    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.35, 12);
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111111 });
    const wheelPositions = [[-1.05, 0.42, 1.3], [1.05, 0.42, 1.3], [-1.05, 0.42, -1.3], [1.05, 0.42, -1.3]];
    this.wheels = wheelPositions.map(([x, y, z]) => {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, y, z);
      wheel.castShadow = true;
      g.add(wheel);
      return wheel;
    });

    this.lightMat = new THREE.MeshStandardMaterial({ color: 0xfff4c2, emissive: 0xfff4c2, emissiveIntensity: 0.6 });
    [[-0.7, 0.6, 2.02], [0.7, 0.6, 2.02]].forEach(([x, y, z]) => {
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.15, 0.05), this.lightMat);
      l.position.set(x, y, z);
      g.add(l);
    });

    // real headlight spots (used at night)
    this.headlights = [-0.7, 0.7].map((ox) => {
      const sl = new THREE.SpotLight(0xfff0c8, 0, 46, 0.5, 0.45, 1.4);
      sl.position.set(ox, 0.75, 2.0);
      const target = new THREE.Object3D();
      target.position.set(ox, 0.2, 16);
      g.add(target);
      sl.target = target;
      g.add(sl);
      return sl;
    });

    return g;
  }

  distanceTo(pos) { return this.mesh.position.distanceTo(pos); }

  get fuelPct() { return this.fuel / this.maxFuel; }
  get hpPct() { return this.hp / this.maxHp; }

  enter() {
    if (this.destroyed) return false;
    this.occupied = true;
    sfx.engineStart();
    return true;
  }
  exit() { this.occupied = false; this.speed = 0; engineLoop.stop(); }

  refuel(amount) {
    const before = this.fuel;
    this.fuel = Math.min(this.maxFuel, this.fuel + amount);
    if (this.fuel > before) sfx.refuel();
    return this.fuel - before;
  }

  repair(amount) {
    const before = this.hp;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    if (this.hp > 0) {
      this.destroyed = false;
      this.bodyMat.color.setHex(0x3b5a3f);
      this.bodyMat.emissive.setHex(0x000000);
    }
    if (this.hp > before) sfx.repair();
    return this.hp - before;
  }

  damage(amount, onDestroyed) {
    if (this.destroyed) return;
    this.hp = Math.max(0, this.hp - amount);
    sfx.metalHit();
    // paint darkens as the hull takes damage
    const t = 1 - this.hpPct;
    this.bodyMat.color.setRGB(0.23 - t * 0.12, 0.35 - t * 0.2, 0.25 - t * 0.13);
    if (this.hp <= 0) {
      this.destroyed = true;
      this.speed = 0;
      this.bodyMat.emissive.setHex(0x220800);
      this.bodyMat.emissiveIntensity = 0.6;
      sfx.explosion();
      engineLoop.stop();
      if (onDestroyed) onDestroyed(this);
      return true;
    }
    return false;
  }

  _spawnSmoke(dt) {
    // smoke when damaged, fire when destroyed
    const damaged = this.hpPct < 0.55 || this.destroyed;
    if (damaged) {
      this._smokeTimer -= dt;
      if (this._smokeTimer <= 0) {
        this._smokeTimer = this.destroyed ? 0.05 : 0.22;
        const mat = new THREE.MeshBasicMaterial({
          color: this.destroyed && Math.random() < 0.4 ? 0xff7722 : 0x555555,
          transparent: true, opacity: 0.55, depthWrite: false,
        });
        const puff = new THREE.Mesh(new THREE.SphereGeometry(0.3, 6, 6), mat);
        puff.position.copy(this.mesh.position).add(new THREE.Vector3((Math.random() - 0.5) * 0.9, 1.2, -0.4 + (Math.random() - 0.5) * 0.9));
        this.scene.add(puff);
        this._smoke.push({ mesh: puff, life: 1.6 });
      }
    }
    for (let i = this._smoke.length - 1; i >= 0; i--) {
      const s = this._smoke[i];
      s.life -= dt;
      s.mesh.position.y += dt * 1.5;
      s.mesh.scale.multiplyScalar(1 + dt * 1.1);
      s.mesh.material.opacity = Math.max(0, s.life / 1.6) * 0.55;
      if (s.life <= 0) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose(); s.mesh.material.dispose();
        this._smoke.splice(i, 1);
      }
    }
  }

  /** Called every frame regardless of whether the player is inside. */
  updateAmbient(dt, dayFactor) {
    this._spawnSmoke(dt);
    const night = 1 - dayFactor;
    const on = this.occupied && !this.destroyed && this.fuel > 0;
    const intensity = on ? night * 3.2 + 0.15 : 0;
    this.headlights.forEach(h => { h.intensity = intensity; });
    this.lightMat.emissiveIntensity = on ? 0.4 + night * 1.6 : 0.15;
  }

  /**
   * @param {number} dt
   * @param {object} move player input flags
   * @param {THREE.Camera} camera
   * @param {number} worldHalf
   * @param {object} opts { colliders, onCrash }
   */
  update(dt, move, camera, worldHalf, opts = {}) {
    if (!this.occupied) return;
    this._impactCooldown = Math.max(0, this._impactCooldown - dt);

    const hasFuel = this.fuel > 0 && !this.destroyed;
    this.engineOn = hasFuel;

    let throttle = 0;
    if (hasFuel) {
      if (move.f) throttle = 1;
      else if (move.b) throttle = -1;
    }

    // damaged engine loses power
    const powerFactor = this.destroyed ? 0 : (0.45 + 0.55 * this.hpPct);

    this.speed += throttle * this.accel * powerFactor * dt;
    if (throttle === 0) {
      const decel = this.brake * dt;
      if (Math.abs(this.speed) < decel) this.speed = 0;
      else this.speed -= Math.sign(this.speed) * decel;
    }
    const maxS = this.maxSpeed * powerFactor;
    this.speed = THREE.MathUtils.clamp(this.speed, -maxS * 0.5, maxS);

    // fuel burn
    if (hasFuel) {
      this.fuel = Math.max(0, this.fuel - (this.idleBurn + Math.abs(throttle) * this.driveBurn) * dt);
    }

    const steerInput = (move.l ? 1 : 0) - (move.r ? 1 : 0);
    if (Math.abs(this.speed) > 0.2) {
      this.heading += steerInput * this.turnRate * dt * Math.sign(this.speed);
    }

    const prevX = this.mesh.position.x, prevZ = this.mesh.position.z;
    this.mesh.position.x += Math.sin(this.heading) * this.speed * dt;
    this.mesh.position.z += Math.cos(this.heading) * this.speed * dt;
    this.mesh.position.x = THREE.MathUtils.clamp(this.mesh.position.x, -worldHalf, worldHalf);
    this.mesh.position.z = THREE.MathUtils.clamp(this.mesh.position.z, -worldHalf, worldHalf);
    this.mesh.rotation.y = this.heading;

    // ---- collisions with world geometry: bounce + crash damage ----
    if (opts.colliders) {
      const box = new THREE.Box3().setFromCenterAndSize(
        this.mesh.position.clone().add(new THREE.Vector3(0, 0.7, 0)),
        new THREE.Vector3(2.2, 1.6, 4.2)
      );
      for (const c of opts.colliders) {
        if (box.intersectsBox(c.box)) {
          this.mesh.position.x = prevX; this.mesh.position.z = prevZ;
          const impact = Math.abs(this.speed);
          if (impact > 6 && this._impactCooldown <= 0) {
            this._impactCooldown = 0.6;
            this.damage(impact * 0.9, opts.onDestroyed);
            if (opts.onCrash) opts.onCrash(impact);
          }
          this.speed *= -0.18;
          break;
        }
      }
    }

    const groundY = this.getGroundHeight(this.mesh.position.x, this.mesh.position.z);
    this.mesh.position.y = groundY + 0.5;

    // driving into deep water stalls and damages the engine
    if (pondFactor(this.mesh.position.x, this.mesh.position.z) > 0.15 && groundY < WATER_LEVEL - 0.6) {
      this.speed *= 0.9;
      if (this._impactCooldown <= 0) {
        this._impactCooldown = 1.0;
        this.damage(4, opts.onDestroyed);
        sfx.splash();
      }
    }

    this.wheels.forEach(w => { w.rotation.x -= this.speed * dt * 2; });

    // engine audio
    const rpm = Math.min(1, Math.abs(this.speed) / Math.max(1, this.maxSpeed) + (throttle ? 0.2 : 0));
    engineLoop.set(hasFuel ? rpm : 0, hasFuel ? 1 : 0);

    // ---- камера: свободный обзор мышью вокруг машины ----
    const look = opts.look || null;
    const camYaw = look ? look.yaw : this.heading + Math.PI;
    const camPitch = look ? THREE.MathUtils.clamp(look.pitch, -1.0, 0.55) : -0.15;
    const camDist = look && look.firstPerson ? 0.05 : (opts.camDist ?? 7.2);
    const viewDir = new THREE.Vector3(
      -Math.sin(camYaw) * Math.cos(camPitch),
      Math.sin(camPitch),
      -Math.cos(camYaw) * Math.cos(camPitch)
    );
    const camTarget = this.mesh.position.clone().add(new THREE.Vector3(0, look && look.firstPerson ? 1.35 : 1.6, 0));
    const desiredPos = camTarget.clone().addScaledVector(viewDir, -camDist);
    const camGroundY = this.getGroundHeight(desiredPos.x, desiredPos.z) + 0.7;
    if (desiredPos.y < camGroundY) desiredPos.y = camGroundY;
    camera.position.lerp(desiredPos, look && look.firstPerson ? 1 : 1 - Math.pow(0.0006, dt));
    camera.rotation.order = 'YXZ';
    camera.rotation.y = camYaw;
    camera.rotation.x = camPitch;
    camera.rotation.z = 0;
  }
}
