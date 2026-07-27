import * as THREE from 'three';
import { sfx } from './audio.js';

/* ============================================================
   Living world: an AI convoy that drives the ring road on its own.
     * leader follows the waypoint loop, followers keep formation
       spacing behind it (simple leader/follower column)
     * slows down in turns, brakes when the vehicle ahead is close,
       stops completely when a threat (explosion) is very near
     * headlights at night, destructible (score reward + wreck)
   ============================================================ */

function makeTruckMesh(kind) {
  const g = new THREE.Group();
  const paint = kind === 'apc' ? 0x4a5240 : 0x53603f;
  const bodyMat = new THREE.MeshStandardMaterial({ color: paint, roughness: 0.75, metalness: 0.25 });

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.6, 6.2), bodyMat);
  chassis.position.y = 0.85;
  chassis.castShadow = true; chassis.receiveShadow = true;
  g.add(chassis);

  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.4, 1.9), bodyMat);
  cab.position.set(0, 1.6, -1.9);
  cab.castShadow = true;
  g.add(cab);

  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(2.0, 0.6, 0.1),
    new THREE.MeshStandardMaterial({ color: 0x1d2a30, roughness: 0.2, metalness: 0.5 })
  );
  glass.position.set(0, 1.85, -2.86);
  g.add(glass);

  if (kind === 'apc') {
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.62, 0.5, 10), bodyMat);
    turret.position.set(0, 2.05, 0.6);
    turret.castShadow = true;
    g.add(turret);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.8, 8), new THREE.MeshStandardMaterial({ color: 0x25281f }));
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 2.1, 1.6);
    g.add(barrel);
    g.userData.turret = turret;
  } else {
    // canvas-covered cargo bed
    const tilt = new THREE.Mesh(
      new THREE.BoxGeometry(2.35, 1.7, 3.6),
      new THREE.MeshStandardMaterial({ color: 0x6d6a4a, roughness: 1 })
    );
    tilt.position.set(0, 2.0, 0.9);
    tilt.castShadow = true;
    g.add(tilt);
  }

  const wheelGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.42, 12);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x101010, roughness: 0.9 });
  const wheels = [];
  [[-1.2, -2.0], [1.2, -2.0], [-1.2, 0.6], [1.2, 0.6], [-1.2, 2.2], [1.2, 2.2]].forEach(([x, z]) => {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.rotation.z = Math.PI / 2;
    w.position.set(x, 0.55, z);
    w.castShadow = true;
    g.add(w);
    wheels.push(w);
  });
  g.userData.wheels = wheels;

  const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff3cc, emissive: 0xfff0c0, emissiveIntensity: 0.3 });
  [[-0.85, -2.95], [0.85, -2.95]].forEach(([x, z]) => {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.06), lampMat);
    l.position.set(x, 1.0, z);
    g.add(l);
  });
  g.userData.lampMat = lampMat;

  const spot = new THREE.SpotLight(0xfff0c8, 0, 55, 0.55, 0.5, 1.3);
  spot.position.set(0, 1.4, -3.0);
  const tgt = new THREE.Object3D();
  tgt.position.set(0, 0.2, -20);
  g.add(tgt);
  spot.target = tgt;
  g.add(spot);
  g.userData.spot = spot;

  g.userData.bodyMat = bodyMat;
  g.userData.hitParts = [chassis, cab];
  return g;
}

export class Convoy {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.Vector3[]} waypoints closed loop
   * @param {Function} getGroundHeight
   * @param {object} opts { count, speed, spacing }
   */
  constructor(scene, waypoints, getGroundHeight, opts = {}) {
    this.scene = scene;
    this.getGroundHeight = getGroundHeight;
    this.waypoints = waypoints;
    this.spacing = opts.spacing ?? 11;
    this.cruise = opts.speed ?? 11;
    this.units = [];
    this.smoke = [];
    this.onKillfeed = null;
    this.onScore = null;

    // total path length lookup for distance-based placement
    this.segments = [];
    this.pathLength = 0;
    for (let i = 0; i < waypoints.length; i++) {
      const a = waypoints[i], b = waypoints[(i + 1) % waypoints.length];
      const len = a.distanceTo(b);
      this.segments.push({ a, b, len, start: this.pathLength });
      this.pathLength += len;
    }

    const count = opts.count ?? 4;
    for (let i = 0; i < count; i++) {
      const kind = i === 0 || i === count - 1 ? 'apc' : 'truck';
      const mesh = makeTruckMesh(kind);
      scene.add(mesh);
      const unit = {
        mesh, kind,
        s: (this.pathLength - i * this.spacing + this.pathLength) % this.pathLength, // distance along the path
        speed: this.cruise,
        hp: kind === 'apc' ? 220 : 150,
        maxHp: kind === 'apc' ? 220 : 150,
        alive: true,
        respawnAt: 0,
        halted: 0,
      };
      mesh.userData.convoyRef = unit;
      mesh.userData.hitParts.forEach(p => (p.userData.convoyRef = unit));
      this.units.push(unit);
      this._place(unit, 0);
    }
  }

  /** World position + heading at distance s along the loop. */
  sample(s) {
    let d = ((s % this.pathLength) + this.pathLength) % this.pathLength;
    for (const seg of this.segments) {
      if (d <= seg.start + seg.len) {
        const t = (d - seg.start) / seg.len;
        const p = seg.a.clone().lerp(seg.b, t);
        const heading = Math.atan2(seg.b.x - seg.a.x, seg.b.z - seg.a.z);
        return { pos: p, heading };
      }
    }
    const seg = this.segments[this.segments.length - 1];
    return { pos: seg.b.clone(), heading: Math.atan2(seg.b.x - seg.a.x, seg.b.z - seg.a.z) };
  }

  _place(unit, dt) {
    const cur = this.sample(unit.s);
    const ahead = this.sample(unit.s + 6);
    const pos = cur.pos;
    unit.mesh.position.set(pos.x, this.getGroundHeight(pos.x, pos.z) + 0.15, pos.z);

    // smooth heading towards the road direction (also gives banking in turns)
    const desired = Math.atan2(ahead.pos.x - pos.x, ahead.pos.z - pos.z);
    let diff = desired - unit.mesh.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    unit.mesh.rotation.y += diff * Math.min(1, (dt || 0) * 3.2 + (dt ? 0 : 1));
    unit.mesh.rotation.z = THREE.MathUtils.clamp(-diff * 0.25, -0.12, 0.12);
    unit.turnSharpness = Math.abs(diff);

    // pitch with the terrain slope
    const behind = this.sample(unit.s - 4).pos;
    const hA = this.getGroundHeight(behind.x, behind.z);
    const hB = this.getGroundHeight(ahead.pos.x, ahead.pos.z);
    unit.mesh.rotation.x = THREE.MathUtils.clamp(-(hB - hA) / 10, -0.2, 0.2);
  }

  /** Damage from player bullets / explosions. */
  damage(unit, amount, onDestroy) {
    if (!unit || !unit.alive) return;
    unit.hp -= amount;
    unit.halted = 2.2; // brake when hit
    sfx.metalHit();
    const t = 1 - Math.max(0, unit.hp / unit.maxHp);
    unit.mesh.userData.bodyMat.color.setRGB(0.32 - t * 0.18, 0.37 - t * 0.22, 0.25 - t * 0.14);
    if (unit.hp <= 0) {
      unit.alive = false;
      unit.mesh.userData.bodyMat.emissive.setHex(0x330a00);
      unit.mesh.userData.bodyMat.emissiveIntensity = 0.8;
      unit.mesh.rotation.z = (Math.random() - 0.5) * 0.5;
      unit.respawnAt = 26;
      sfx.explosion();
      if (this.onScore) this.onScore(unit.kind === 'apc' ? 300 : 200);
      if (this.onKillfeed) this.onKillfeed(unit.kind === 'apc' ? 'Конвой: БТР уничтожен' : 'Конвой: грузовик уничтожен');
      if (onDestroy) onDestroy(unit);
    }
  }

  damageByExplosion(position, radius, damage, onDestroy) {
    for (const u of this.units) {
      if (!u.alive) continue;
      const d = u.mesh.position.distanceTo(position);
      if (d < radius) this.damage(u, damage * (1 - d / radius), onDestroy);
    }
  }

  getHitMeshes() {
    const out = [];
    for (const u of this.units) if (u.alive) out.push(...u.mesh.userData.hitParts);
    return out;
  }

  _spawnSmoke(unit, dt) {
    if (unit.alive && unit.hp / unit.maxHp > 0.5) return;
    unit._smokeT = (unit._smokeT ?? 0) - dt;
    if (unit._smokeT > 0) return;
    unit._smokeT = unit.alive ? 0.25 : 0.07;
    const mat = new THREE.MeshBasicMaterial({
      color: !unit.alive && Math.random() < 0.45 ? 0xff7a22 : 0x4a4a4a,
      transparent: true, opacity: 0.5, depthWrite: false,
    });
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.4, 6, 6), mat);
    puff.position.copy(unit.mesh.position).add(new THREE.Vector3((Math.random() - 0.5) * 1.2, 1.8, (Math.random() - 0.5) * 1.2));
    this.scene.add(puff);
    this.smoke.push({ mesh: puff, life: 2.0 });
  }

  _updateSmoke(dt) {
    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const s = this.smoke[i];
      s.life -= dt;
      s.mesh.position.y += dt * 1.7;
      s.mesh.scale.multiplyScalar(1 + dt * 0.9);
      s.mesh.material.opacity = Math.max(0, s.life / 2.0) * 0.5;
      if (s.life <= 0) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose(); s.mesh.material.dispose();
        this.smoke.splice(i, 1);
      }
    }
  }

  /**
   * @param {number} dt
   * @param {number} dayFactor 0 = night, 1 = day
   * @param {THREE.Vector3|null} threatPos player position (convoy slows when a wreck blocks the road)
   */
  update(dt, dayFactor, threatPos = null) {
    this._updateSmoke(dt);
    const night = 1 - dayFactor;

    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      this._spawnSmoke(u, dt);

      // lights
      u.mesh.userData.spot.intensity = u.alive ? night * 3.0 : 0;
      u.mesh.userData.lampMat.emissiveIntensity = u.alive ? 0.25 + night * 1.5 : 0.0;

      if (!u.alive) {
        u.respawnAt -= dt;
        if (u.respawnAt <= 0) {
          // a fresh vehicle joins the loop at the tail of the column
          u.alive = true;
          u.hp = u.maxHp;
          u.mesh.userData.bodyMat.emissiveIntensity = 0;
          u.mesh.userData.bodyMat.color.setHex(u.kind === 'apc' ? 0x4a5240 : 0x53603f);
          u.mesh.rotation.z = 0;
          const last = this.units.reduce((m, x) => (x.alive && x !== u ? Math.min(m, x.s) : m), Infinity);
          u.s = (Number.isFinite(last) ? last : 0) - this.spacing;
          u.speed = 0;
        }
        continue;
      }

      // --- desired speed ---
      let desired = this.cruise;
      // slow in sharp turns
      desired *= 1 - Math.min(0.55, (u.turnSharpness || 0) * 1.4);
      // keep distance from the unit ahead
      const ahead = this.units[i - 1];
      if (ahead && ahead.alive) {
        let gap = ahead.s - u.s;
        if (gap < -this.pathLength / 2) gap += this.pathLength;
        if (gap < this.spacing * 0.6) desired *= 0.35;
        else if (gap < this.spacing) desired *= 0.75;
        else if (gap > this.spacing * 1.6) desired *= 1.25;
      } else if (ahead && !ahead.alive) {
        // drive around a destroyed leader: keep going but slower
        desired *= 0.8;
      }
      // stop if something exploded right next to the column
      if (u.halted > 0) { u.halted -= dt; desired *= 0.15; }
      // do not run the player over: brake if the player stands on the road
      if (threatPos) {
        const d = u.mesh.position.distanceTo(threatPos);
        if (d < 9) desired *= 0.15;
        else if (d < 16) desired *= 0.6;
      }

      u.speed += (desired - u.speed) * Math.min(1, dt * 1.6);
      u.s += u.speed * dt;
      this._place(u, dt);
      u.mesh.userData.wheels.forEach(w => { w.rotation.x -= u.speed * dt * 1.7; });
      if (u.kind === 'apc' && u.mesh.userData.turret) {
        // turret scans the surroundings, snaps towards the player when close
        const turret = u.mesh.userData.turret;
        if (threatPos && u.mesh.position.distanceTo(threatPos) < 45) {
          const world = new THREE.Vector3();
          turret.getWorldPosition(world);
          const ang = Math.atan2(threatPos.x - world.x, threatPos.z - world.z) - u.mesh.rotation.y;
          turret.rotation.y += (ang - turret.rotation.y) * Math.min(1, dt * 2.2);
        } else {
          turret.rotation.y = Math.sin(performance.now() * 0.0004 + u.s * 0.05) * 0.9;
        }
      }
    }
  }

  /** Positions for the minimap. */
  minimapPoints() {
    return this.units.map(u => ({ x: u.mesh.position.x, z: u.mesh.position.z, alive: u.alive }));
  }
}
