import * as THREE from 'three';
import { BallisticsSystem } from './ballistics.js';
import { sfx } from './audio.js';
import { clamp, randRange, choice } from './utils.js';

/* ============================================================
   НАСТОЯШАЯ СИСТЕМА ПВО
   Полный цикл работы комплекса:
     обзорный радар → поиск целей → запрос «свой/чужой» →
     сопровождение → захват → пуск → наведение → перезарядка.
   Цели имеют СПО (предупреждение пилота), тепловые ловушки
   и дипольные отражатели, выполняют противоракетный манёвр.
   ============================================================ */

export const SAM_TYPES = {
  // переносной ПЗРК — короткая рука, ИК-головка, без радара
  manpads: {
    key: 'manpads', label: 'ПЗРК', short: 'ПЗРК',
    hasRadar: false, scan: 0,
    detect: 190, engage: 170, minAlt: 6, maxAlt: 120,
    seeker: 'ir', iffTime: 1.2, trackTime: 1.0, lockTime: 1.6,
    salvo: 1, ammo: 2, reload: 16, hp: 60, armorMm: 6,
    missile: { speed: 165, accel: 130, turn: 3.4, warhead: 9, fuse: 6, life: 12, motor: 2.2 },
  },
  // мобильный ЗРК — свой радар, радиолокационное наведение, салпой по 2
  mobile: {
    key: 'mobile', label: 'Мобильный ЗРК', short: 'ЗРК',
    hasRadar: true, scan: 1.5,
    detect: 340, engage: 300, minAlt: 10, maxAlt: 220,
    seeker: 'radar', iffTime: 0.9, trackTime: 1.4, lockTime: 1.8,
    salvo: 2, ammo: 8, reload: 22, hp: 220, armorMm: 16,
    missile: { speed: 210, accel: 170, turn: 3.0, warhead: 13, fuse: 9, life: 16, motor: 3.2 },
  },
  // дальнобойный комплекс — большой радар, долгий цикл, тяжёлая ракета
  longRange: {
    key: 'longRange', label: 'Дальнобойный ПВО', short: 'ДАЛЬНИЙ',
    hasRadar: true, scan: 0.9,
    detect: 620, engage: 520, minAlt: 14, maxAlt: 400,
    seeker: 'radar', iffTime: 1.4, trackTime: 2.2, lockTime: 2.6,
    salvo: 2, ammo: 12, reload: 30, hp: 340, armorMm: 22,
    missile: { speed: 300, accel: 230, turn: 2.4, warhead: 18, fuse: 12, life: 24, motor: 4.5 },
  },
  // корабельный ЗАК — ствольное ПВО, бьёт реальными пулями 12.7×108
  ciws: {
    key: 'ciws', label: 'Корабельный ЗАК', short: 'ЗАК',
    hasRadar: true, scan: 2.6, gun: true,
    detect: 230, engage: 190, minAlt: 3, maxAlt: 130,
    seeker: 'radar', iffTime: 0.6, trackTime: 0.7, lockTime: 0.7,
    salvo: 0, ammo: 900, reload: 9, hp: 260, armorMm: 20,
    burst: 26, rpm: 1800,
    missile: null,
  },
};

const STATE_LABEL = {
  search: 'ОБЗОР',
  detect: 'ОБНАРУЖЕНИЕ',
  iff: 'ЗАПРОС СВОЙ-ЧУЖОЙ',
  track: 'СОПРОВОЖДЕНИЕ',
  lock: 'ЗАХВАТ',
  launch: 'ПУСК',
  reload: 'ПЕРЕЗАРЯДКА',
  dead: 'УНИЧТОЖЕН',
};

function factionColor(faction) {
  return faction === 'blue' ? 0x5f88b8 : 0x8c5a4a;
}

/* ============================================================
   Летательный аппарат (цель ПВО)
   ============================================================ */
export class Aircraft {
  constructor(scene, cfg) {
    this.scene = scene;
    this.name = cfg.name || 'Воздушная цель';
    this.faction = cfg.faction || 'red';
    this.kind = cfg.kind === 'heli' ? 'heli' : 'jet';
    this.spawnCfg = { ...cfg };

    this.orbitX = cfg.orbitX ?? cfg.x ?? 0;
    this.orbitZ = cfg.orbitZ ?? cfg.z ?? 0;
    this.orbitRadius = cfg.orbitRadius ?? 120;
    this.baseAlt = cfg.alt ?? 70;
    this.alt = this.baseAlt;
    this.angle = Math.atan2((cfg.z ?? 0) - this.orbitZ, (cfg.x ?? 0) - this.orbitX);
    this.speed = this.kind === 'heli' ? 26 : 78;       // м/с по дуге
    this.maxHp = this.kind === 'heli' ? 130 : 190;
    this.hp = this.maxHp;
    this.alive = true;

    // СПО и средства противодействия
    this.flares = this.kind === 'heli' ? 10 : 14;
    this.chaff = this.kind === 'heli' ? 6 : 12;
    this.rwr = 'clean';            // clean | track | launch
    this.rwrTimer = 0;
    this.decoyCooldown = 0;
    this.evasive = 0;              // секунды противоракетного манёвра
    this.evasiveDir = 1;
    this.wreck = null;
    this.respawnLeft = 0;

    this.mesh = this._build();
    this.position = this.mesh.position;
    this.velocity = new THREE.Vector3();
    this._place();
    scene.add(this.mesh);
  }

  _build() {
    const group = new THREE.Group();
    const skin = new THREE.MeshStandardMaterial({
      color: this.faction === 'blue' ? 0x8c98a4 : 0x6f6a5c,
      metalness: 0.55, roughness: 0.55,
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x3a3f42, metalness: 0.6, roughness: 0.5 });

    if (this.kind === 'jet') {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.9, 7.4, 4, 10), skin);
      body.rotation.z = Math.PI / 2;
      group.add(body);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.9, 2.6, 10), skin);
      nose.rotation.z = -Math.PI / 2;
      nose.position.x = 5.2;
      group.add(nose);
      const wing = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.22, 11.5), skin);
      wing.position.set(-0.4, -0.15, 0);
      group.add(wing);
      const tail = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.2, 4.4), skin);
      tail.position.set(-4.1, 0.1, 0);
      group.add(tail);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, 0.18), skin);
      fin.position.set(-4.1, 1.1, 0);
      group.add(fin);
      const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.9, 1.2, 10), dark);
      nozzle.rotation.z = Math.PI / 2;
      nozzle.position.x = -4.6;
      group.add(nozzle);
      this.exhaust = nozzle;
    } else {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(1.3, 4.2, 4, 10), skin);
      body.rotation.z = Math.PI / 2;
      group.add(body);
      const tailBoom = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.42, 0.42), skin);
      tailBoom.position.x = -4.2;
      group.add(tailBoom);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.6, 0.16), skin);
      fin.position.set(-6.4, 0.7, 0);
      group.add(fin);
      const rotor = new THREE.Mesh(new THREE.BoxGeometry(13.5, 0.12, 0.65), dark);
      rotor.position.y = 1.9;
      group.add(rotor);
      const rotor2 = rotor.clone();
      rotor2.rotation.y = Math.PI / 2;
      group.add(rotor2);
      this.rotor = rotor;
      this.rotor2 = rotor2;
      const tailRotor = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.4, 0.3), dark);
      tailRotor.position.set(-6.4, 0.7, 0.3);
      group.add(tailRotor);
      this.tailRotor = tailRotor;
      const skid = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.16, 0.16), dark);
      skid.position.set(0, -1.5, 1.1);
      group.add(skid);
      const skid2 = skid.clone(); skid2.position.z = -1.1;
      group.add(skid2);
    }

    group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.userData.aircraftRef = this;
        o.userData.armorMm = this.kind === 'heli' ? 10 : 14;
        o.userData.matKind = 'metal';
      }
    });
    return group;
  }

  _place() {
    this.mesh.position.set(
      this.orbitX + Math.cos(this.angle) * this.orbitRadius,
      this.alt,
      this.orbitZ + Math.sin(this.angle) * this.orbitRadius,
    );
  }

  /** СПО: предупреждение пилота о сопровождении / пуске. */
  warn(kind, network) {
    if (!this.alive) return;
    if (kind === 'launch') {
      this.rwr = 'launch';
      this.rwrTimer = 6;
      this.evasive = 4.5;
      this.evasiveDir = Math.random() < 0.5 ? -1 : 1;
      this.dropCountermeasures(network, 'both');
      if (network) network.radio(`${this.name}: СПО — пуск! Отстрел ловушек, ухожу манёвром!`);
    } else if (this.rwr !== 'launch') {
      this.rwr = 'track';
      this.rwrTimer = 3.5;
      if (network && Math.random() < 0.5) network.radio(`${this.name}: Меня облучают — работает радар ПВО.`);
    }
  }

  /** Тепловые ловушки и дипольные отражатели. */
  dropCountermeasures(network, mode = 'both') {
    if (!network || this.decoyCooldown > 0) return;
    this.decoyCooldown = 1.1;
    if ((mode === 'both' || mode === 'ir') && this.flares > 0) {
      this.flares--;
      for (let i = 0; i < 3; i++) network.spawnDecoy(this, 'flare');
    }
    if ((mode === 'both' || mode === 'radar') && this.chaff > 0) {
      this.chaff--;
      for (let i = 0; i < 2; i++) network.spawnDecoy(this, 'chaff');
    }
  }

  damage(amount, network) {
    if (!this.alive) return;
    this.hp -= amount;
    if (this.hp <= 0) this.destroy(network);
  }

  destroy(network) {
    if (!this.alive) return;
    this.alive = false;
    this.wreck = {
      vel: new THREE.Vector3(
        Math.cos(this.angle + Math.PI / 2) * this.speed * 0.4,
        -6,
        Math.sin(this.angle + Math.PI / 2) * this.speed * 0.4,
      ),
      spin: randRange(-2.4, 2.4),
    };
    this.respawnLeft = 20;
    if (network) {
      network.killfeed(`${this.name} — сбит`);
      network.radio(`ПВО: цель поражена — ${this.name}.`);
      if (this.faction === 'red') network.score(400);
    }
    sfx.explosion && sfx.explosion();
  }

  respawn() {
    this.hp = this.maxHp;
    this.alive = true;
    this.wreck = null;
    this.rwr = 'clean';
    this.flares = this.kind === 'heli' ? 10 : 14;
    this.chaff = this.kind === 'heli' ? 6 : 12;
    this.alt = this.baseAlt;
    this.evasive = 0;
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.visible = true;
    this._place();
  }

  update(dt, t, network) {
    this.decoyCooldown = Math.max(0, this.decoyCooldown - dt);
    this.rwrTimer = Math.max(0, this.rwrTimer - dt);
    if (this.rwrTimer <= 0 && this.rwr !== 'clean') this.rwr = 'clean';

    if (this.rotor) {
      this.rotor.rotation.y += dt * 22;
      this.rotor2.rotation.y += dt * 22;
      this.tailRotor.rotation.x += dt * 30;
    }

    // сбит — падаем
    if (!this.alive) {
      if (this.wreck) {
        this.wreck.vel.y -= 9.81 * dt * 1.4;
        this.mesh.position.addScaledVector(this.wreck.vel, dt);
        this.mesh.rotation.z += this.wreck.spin * dt;
        this.mesh.rotation.x += this.wreck.spin * dt * 0.5;
        const ground = network ? network.getGroundHeight(this.mesh.position.x, this.mesh.position.z) : 0;
        if (this.mesh.position.y <= ground + 1.2) {
          const pos = this.mesh.position.clone();
          pos.y = ground + 0.6;
          this.wreck = null;
          this.mesh.visible = false;
          if (network) network.explode(pos, 12, 120);
        }
      } else {
        this.respawnLeft -= dt;
        if (this.respawnLeft <= 0) {
          this.respawn();
          if (network) network.radio(`Воздушная обстановка: в сектор вошёл ${this.name}.`);
        }
      }
      return;
    }

    // противоракетный манёвр: снижение + разгон + резкий вираж
    let speed = this.speed;
    let targetAlt = this.baseAlt;
    if (this.evasive > 0) {
      this.evasive -= dt;
      speed *= 1.35;
      targetAlt = Math.max(this.kind === 'heli' ? 18 : 34, this.baseAlt - 26);
      this.angle += this.evasiveDir * dt * 0.28;
      if (this.evasive > 0 && this.decoyCooldown <= 0 && Math.random() < dt * 1.4) {
        this.dropCountermeasures(network, 'both');
      }
    }
    this.alt += (targetAlt - this.alt) * Math.min(1, dt * 0.9);

    const prev = this.mesh.position.clone();
    this.angle += (speed / Math.max(20, this.orbitRadius)) * dt;
    this.mesh.position.set(
      this.orbitX + Math.cos(this.angle) * this.orbitRadius,
      this.alt + Math.sin(t * 0.6 + this.orbitRadius) * 1.4,
      this.orbitZ + Math.sin(this.angle) * this.orbitRadius,
    );
    this.velocity.copy(this.mesh.position).sub(prev).divideScalar(Math.max(0.0001, dt));

    // нос по курсу
    const heading = Math.atan2(this.velocity.x, this.velocity.z);
    this.mesh.rotation.set(0, heading - Math.PI / 2, 0);
    this.mesh.rotation.z = clamp(-this.velocity.y * 0.02, -0.5, 0.5)
      + (this.evasive > 0 ? this.evasiveDir * 0.6 : 0.12);
  }
}

/* ============================================================
   Зенитная ракета — пропорциональное наведение,
   работа двигателя, инерционный участок, неконтактный
   взрыватель и срыв на ловушки.
   ============================================================ */
export class Missile {
  constructor(scene, cfg) {
    this.scene = scene;
    this.spec = cfg.spec;
    this.seeker = cfg.seeker || 'ir';
    this.faction = cfg.faction || 'blue';
    this.fromName = cfg.fromName || 'ПВО';
    this.target = cfg.target;
    this.decoyLock = null;
    this.alive = true;
    this.life = this.spec.life;
    this.motorLeft = this.spec.motor;
    this.speed = this.spec.speed * 0.28;

    this.pos = cfg.origin.clone();
    const dir = cfg.direction
      ? cfg.direction.clone().normalize()
      : this.target.position.clone().sub(this.pos).normalize();
    this.vel = dir.multiplyScalar(this.speed);

    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.16, 1.5, 3, 6),
      new THREE.MeshStandardMaterial({ color: 0xd8d8d0, metalness: 0.5, roughness: 0.5 }),
    );
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.22, 1.5, 8),
      new THREE.MeshBasicMaterial({ color: 0xffc470, transparent: true, opacity: 0.9 }),
    );
    flame.position.y = -1.35;
    flame.rotation.x = Math.PI;
    this.flame = flame;
    this.group = new THREE.Group();
    this.group.add(body, flame);
    this.group.position.copy(this.pos);
    scene.add(this.group);

    this.light = new THREE.PointLight(0xffb060, 6, 26);
    this.group.add(this.light);

    this.smoke = [];
    this.smokeTimer = 0;
  }

  _currentAimPoint(network) {
    // срыв на ловушку: ИК-головка ведётся на фальшфейеры,
    // радиолокационная — на дипольные отражатели
    if (this.decoyLock && this.decoyLock.life > 0) return this.decoyLock.pos;
    this.decoyLock = null;
    if (network) {
      const wantType = this.seeker === 'ir' ? 'flare' : 'chaff';
      for (const d of network.decoys) {
        if (d.type !== wantType || d.life <= 0) continue;
        const dist = d.pos.distanceTo(this.pos);
        if (dist > 90) continue;
        // чем ближе ловушка к линии визирования, тем выше шанс срыва
        const toTarget = this.target.position.clone().sub(this.pos).normalize();
        const toDecoy = d.pos.clone().sub(this.pos).normalize();
        const align = toTarget.dot(toDecoy);
        if (align < 0.9) continue;
        const base = this.seeker === 'ir' ? 0.55 : 0.3;
        const chance = base * (d.life / d.maxLife) * align;
        if (Math.random() < chance) {
          this.decoyLock = d;
          if (network) network.radio(`${this.fromName}: ракета уведена ложной целью.`);
          return d.pos;
        }
      }
    }
    return this.target.position;
  }

  update(dt, network) {
    if (!this.alive) return false;
    this.life -= dt;
    if (this.life <= 0 || (!this.target || (!this.target.alive && !this.decoyLock))) {
      this.detonate(network, false);
      return false;
    }

    // двигатель и инерционный участок
    if (this.motorLeft > 0) {
      this.motorLeft -= dt;
      this.speed = Math.min(this.spec.speed, this.speed + this.spec.accel * dt);
      this.flame.visible = true;
    } else {
      this.speed = Math.max(this.spec.speed * 0.45, this.speed - 26 * dt);
      this.flame.visible = false;
      this.light.intensity = 0;
    }

    // пропорциональное наведение с упреждением
    const aimPoint = this._currentAimPoint(network).clone();
    const targetVel = this.decoyLock ? this.decoyLock.vel : (this.target.velocity || new THREE.Vector3());
    const dist = aimPoint.distanceTo(this.pos);
    const lead = dist / Math.max(40, this.speed);
    aimPoint.addScaledVector(targetVel, lead);

    const desired = aimPoint.sub(this.pos).normalize();
    const cur = this.vel.clone().normalize();
    const maxTurn = this.spec.turn * dt;
    const angle = cur.angleTo(desired);
    let newDir;
    if (angle <= maxTurn || angle < 1e-5) {
      newDir = desired;
    } else {
      const axis = new THREE.Vector3().crossVectors(cur, desired).normalize();
      newDir = cur.clone().applyAxisAngle(axis, maxTurn).normalize();
    }
    this.vel.copy(newDir).multiplyScalar(this.speed);
    this.pos.addScaledVector(this.vel, dt);
    this.group.position.copy(this.pos);
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), newDir);

    // дымный след
    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0 && network) {
      this.smokeTimer = 0.05;
      network.spawnTrail(this.pos.clone());
    }

    // неконтактный взрыватель
    const realDist = this.target.alive ? this.target.position.distanceTo(this.pos) : 1e9;
    if (realDist < this.spec.fuse) {
      this.detonate(network, true);
      return false;
    }
    if (this.decoyLock && this.decoyLock.pos.distanceTo(this.pos) < this.spec.fuse * 0.6) {
      this.detonate(network, false);
      return false;
    }
    // земля
    const ground = network ? network.getGroundHeight(this.pos.x, this.pos.z) : 0;
    if (this.pos.y <= ground + 0.4) {
      if (network) network.explode(this.pos.clone(), 7, 70);
      this.detonate(network, false);
      return false;
    }
    return true;
  }

  detonate(network, hit) {
    if (!this.alive) return;
    this.alive = false;
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
    });
    if (hit && this.target && this.target.alive) {
      this.target.damage(this.spec.warhead * 12, network);
      sfx.explosion && sfx.explosion();
    }
  }
}

/* ============================================================
   Комплекс ПВО (позиция)
   ============================================================ */
export class SamSite {
  constructor(scene, typeKey, x, z, faction, name, groundY) {
    this.type = SAM_TYPES[typeKey] || SAM_TYPES.mobile;
    this.faction = faction || 'blue';
    this.name = name || this.type.label;
    this.state = 'search';
    this.timer = 0;
    this.target = null;
    this.ammo = this.type.ammo;
    this.maxAmmo = this.type.ammo;
    this.reloadLeft = 0;
    this.hp = this.type.hp;
    this.maxHp = this.type.hp;
    this.alive = true;
    this.burstLeft = 0;
    this.gunTimer = 0;
    this.iffResult = null;

    this.group = this._build(scene, x, groundY, z);
    this.position = this.group.position;
    scene.add(this.group);
  }

  _build(scene, x, y, z) {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const hullMat = new THREE.MeshStandardMaterial({
      color: factionColor(this.faction), metalness: 0.45, roughness: 0.65,
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2e3437, metalness: 0.5, roughness: 0.6 });

    const t = this.type;
    if (t.key === 'manpads') {
      const soldier = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.0, 3, 8), hullMat);
      soldier.position.y = 1.0;
      group.add(soldier);
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 1.6, 8), dark);
      tube.rotation.z = Math.PI / 2.6;
      tube.position.set(0.35, 1.6, 0);
      group.add(tube);
      this.launcher = tube;
    } else if (t.key === 'ciws') {
      const deck = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.8, 1.2, 12), hullMat);
      deck.position.y = 0.6;
      group.add(deck);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1.1, 14, 10), new THREE.MeshStandardMaterial({ color: 0xd8d4c8, roughness: 0.7 }));
      dome.position.y = 1.9;
      group.add(dome);
      const turret = new THREE.Group();
      turret.position.y = 2.6;
      const barrels = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 2.6, 10), dark);
      barrels.rotation.x = Math.PI / 2.4;
      barrels.position.set(0, 0.3, 0.9);
      turret.add(barrels);
      group.add(turret);
      this.turret = turret;
      this.muzzle = barrels;
      this.radarDish = dome;
    } else {
      const w = t.key === 'longRange' ? 4.2 : 3.2;
      const hull = new THREE.Mesh(new THREE.BoxGeometry(w * 1.9, 1.5, w), hullMat);
      hull.position.y = 1.2;
      group.add(hull);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.42, 10), dark);
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(sx * w * 0.62, 0.6, sz * (w * 0.42));
          group.add(wheel);
        }
      }
      // поворотная пусковая
      const launcher = new THREE.Group();
      launcher.position.set(0, 2.1, 0);
      const cradle = new THREE.Mesh(new THREE.BoxGeometry(w * 0.9, 0.4, w * 0.8), dark);
      launcher.add(cradle);
      const railCount = t.key === 'longRange' ? 4 : 3;
      this.rails = [];
      for (let i = 0; i < railCount; i++) {
        const tube = new THREE.Mesh(
          new THREE.CylinderGeometry(0.26, 0.26, t.key === 'longRange' ? 5.2 : 4.0, 10),
          new THREE.MeshStandardMaterial({ color: 0xbdbdb2, metalness: 0.4, roughness: 0.55 }),
        );
        tube.rotation.x = -Math.PI / 2.6;
        tube.position.set((i - (railCount - 1) / 2) * 0.66, 0.6, -0.2);
        launcher.add(tube);
        this.rails.push(tube);
      }
      group.add(launcher);
      this.launcher = launcher;
      // обзорный радар
      if (t.hasRadar) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 1.6, 8), dark);
        post.position.set(-w * 0.7, 2.4, 0);
        group.add(post);
        const dish = new THREE.Mesh(
          new THREE.BoxGeometry(t.key === 'longRange' ? 3.4 : 2.2, t.key === 'longRange' ? 1.6 : 1.1, 0.14),
          new THREE.MeshStandardMaterial({ color: 0x9aa6ad, metalness: 0.6, roughness: 0.4 }),
        );
        dish.position.set(-w * 0.7, 3.4, 0);
        group.add(dish);
        this.radarDish = dish;
      }
    }

    group.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.userData.samRef = this;
        o.userData.armorMm = this.type.armorMm;
        o.userData.matKind = 'metal';
      }
    });
    return group;
  }

  get isHostileTo() { return this.faction === 'blue' ? 'red' : 'blue'; }

  /** Поиск целей обзорным радаром (все борта, без разбора свой/чужой). */
  _scan(aircraft) {
    let best = null;
    let bestScore = Infinity;
    for (const a of aircraft) {
      if (!a.alive) continue;
      const dist = a.position.distanceTo(this.position);
      if (dist > this.type.detect) continue;
      const alt = a.position.y - this.position.y;
      if (alt < this.type.minAlt || alt > this.type.maxAlt) continue;
      if (dist < bestScore) { bestScore = dist; best = a; }
    }
    return best;
  }

  _valid(target) {
    if (!target || !target.alive) return false;
    const dist = target.position.distanceTo(this.position);
    if (dist > this.type.detect * 1.1) return false;
    const alt = target.position.y - this.position.y;
    return alt >= this.type.minAlt * 0.6 && alt <= this.type.maxAlt * 1.15;
  }

  update(dt, t, network) {
    if (!this.alive) return;

    // вращение обзорного радара
    if (this.radarDish && this.type.scan > 0 && (this.state === 'search' || this.state === 'detect')) {
      this.radarDish.rotation.y += this.type.scan * dt;
    }

    // разворот пусковой/башни на цель
    if (this.target && this.target.alive) {
      const dx = this.target.position.x - this.position.x;
      const dz = this.target.position.z - this.position.z;
      const yaw = Math.atan2(dx, dz);
      const node = this.turret || this.launcher;
      if (node) {
        node.rotation.y += Math.atan2(Math.sin(yaw - node.rotation.y), Math.cos(yaw - node.rotation.y)) * Math.min(1, dt * 2.4);
      }
      if (this.radarDish && !this.turret) this.radarDish.rotation.y = yaw;
    }

    if (this.state === 'reload') {
      this.reloadLeft -= dt;
      if (this.reloadLeft <= 0) {
        this.ammo = this.maxAmmo;
        this.state = 'search';
        this.target = null;
        network.radio(`${this.name}: перезарядка завершена, готов к работе.`);
      }
      return;
    }

    if (this.ammo <= 0) {
      this.state = 'reload';
      this.reloadLeft = this.type.reload;
      this.target = null;
      network.radio(`${this.name}: боекомплект исчерпан, перезаряжаюсь.`);
      return;
    }

    switch (this.state) {
      case 'search': {
        const found = this._scan(network.aircraft);
        if (found) {
          this.target = found;
          this.state = 'detect';
          this.timer = 0.5;
          network.radio(`${this.name}: радар — воздушная цель, ${Math.round(found.position.distanceTo(this.position))} м.`);
        }
        break;
      }
      case 'detect': {
        this.timer -= dt;
        if (!this._valid(this.target)) { this.state = 'search'; this.target = null; break; }
        if (this.timer <= 0) {
          this.state = 'iff';
          this.timer = this.type.iffTime;
        }
        break;
      }
      case 'iff': {
        this.timer -= dt;
        if (!this._valid(this.target)) { this.state = 'search'; this.target = null; break; }
        if (this.timer <= 0) {
          // распознавание «свой/чужой»
          if (this.target.faction === this.faction) {
            this.iffResult = 'friend';
            network.radio(`${this.name}: запрос СВОЙ-ЧУЖОЙ — ответ получен, это свой. Огонь не открываю.`);
            this.target.friendlyIgnoreUntil = t + 12;
            this.target = null;
            this.state = 'search';
          } else {
            this.iffResult = 'foe';
            network.radio(`${this.name}: СВОЙ-ЧУЖОЙ — ответа нет. Цель вражеская, беру на сопровождение.`);
            this.state = 'track';
            this.timer = this.type.trackTime;
          }
        }
        break;
      }
      case 'track': {
        this.timer -= dt;
        if (!this._valid(this.target)) { this.state = 'search'; this.target = null; break; }
        this.target.warn('track', network);
        if (this.type.seeker === 'radar' && this.target.chaff > 0 && Math.random() < dt * 0.3) {
          this.target.dropCountermeasures(network, 'radar');
        }
        if (this.timer <= 0) {
          this.state = 'lock';
          this.timer = this.type.lockTime;
        }
        break;
      }
      case 'lock': {
        this.timer -= dt;
        if (!this._valid(this.target)) { this.state = 'search'; this.target = null; break; }
        if (this.timer <= 0) {
          const dist = this.target.position.distanceTo(this.position);
          if (dist <= this.type.engage) {
            this.state = 'launch';
            this.timer = 0;
            this.burstLeft = this.type.gun ? this.type.burst : this.type.salvo;
          } else {
            this.state = 'track';
            this.timer = this.type.trackTime * 0.6;
          }
        }
        break;
      }
      case 'launch': {
        if (!this._valid(this.target)) { this.state = 'search'; this.target = null; break; }
        if (this.type.gun) {
          // Ствольное ПВО: реальные пули с баллистической поправкой
          this.gunTimer -= dt;
          if (this.gunTimer <= 0 && this.burstLeft > 0) {
            this.gunTimer = 60 / this.type.rpm;
            this.burstLeft--;
            this.ammo--;
            network.fireGun(this, this.target);
          }
          if (this.burstLeft <= 0) {
            this.state = 'track';
            this.timer = 0.5;
          }
        } else {
          this.timer -= dt;
          if (this.timer <= 0 && this.burstLeft > 0) {
            this.timer = 0.75;
            this.burstLeft--;
            this.ammo--;
            network.launchMissile(this, this.target);
          }
          if (this.burstLeft <= 0) {
            this.state = 'track';
            this.timer = this.type.trackTime;
          }
        }
        break;
      }
      default: break;
    }
  }

  damage(amount, network) {
    if (!this.alive) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.alive = false;
      this.state = 'dead';
      this.target = null;
      this.group.traverse((o) => {
        if (o.isMesh && o.material && o.material.color) {
          o.material = o.material.clone();
          o.material.color.setHex(0x3a2a22);
        }
      });
      if (network) {
        network.killfeed(`${this.name} — комплекс ПВО уничтожен`);
        network.radio(`Сеть ПВО: ${this.name} потерян.`);
        if (this.faction === 'red') network.score(500);
        network.explode(this.position.clone().setY(this.position.y + 1.2), 11, 110);
      }
    }
  }

  hudLine() {
    const flag = this.faction === 'blue' ? 'СВОЙ' : 'ПРОТИВНИК';
    if (!this.alive) return `${this.type.short} ${this.name} [${flag}] — ${STATE_LABEL.dead}`;
    const st = STATE_LABEL[this.state] || this.state;
    const ammoStr = this.state === 'reload'
      ? `перезарядка ${this.reloadLeft.toFixed(0)} с`
      : `б/к ${this.ammo}`;
    const tgt = this.target ? ` → ${this.target.name}` : '';
    return `${this.type.short} ${this.name} [${flag}] — ${st}${tgt} · ${ammoStr}`;
  }
}

/* ============================================================
   Переносной ПЗРК игрока (слот 4)
   ============================================================ */
export class PlayerManpads {
  constructor(network) {
    this.network = network;
    this.maxAmmo = 3;
    this.ammo = 3;
    this.range = 220;
    this.lockTime = 1.5;
    this.lockProgress = 0;
    this.lockTarget = null;
    this.locked = false;
    this.reloadLeft = 0;
    this.beepTimer = 0;
  }

  update(dt, camera) {
    if (this.reloadLeft > 0) {
      this.reloadLeft -= dt;
      this.lockTarget = null;
      this.lockProgress = 0;
      this.locked = false;
      return;
    }
    // ищем цель в узком конусе вокруг прицела (ИК-головка)
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    let best = null;
    let bestAngle = 0.16;
    for (const a of this.network.aircraft) {
      if (!a.alive || a.faction !== 'red') continue;
      const to = a.position.clone().sub(camera.position);
      const dist = to.length();
      if (dist > this.range) continue;
      const ang = to.normalize().angleTo(fwd);
      if (ang < bestAngle) { bestAngle = ang; best = a; }
    }

    if (!best) {
      this.lockTarget = null;
      this.lockProgress = 0;
      this.locked = false;
      return;
    }
    if (this.lockTarget !== best) {
      this.lockTarget = best;
      this.lockProgress = 0;
      this.locked = false;
    }
    this.lockProgress = Math.min(this.lockTime, this.lockProgress + dt);
    const wasLocked = this.locked;
    this.locked = this.lockProgress >= this.lockTime;
    if (this.locked && !wasLocked) {
      sfx.hitmarker && sfx.hitmarker();
      best.warn('track', this.network);
    }
  }

  fire(camera) {
    if (this.reloadLeft > 0) return { ok: false, message: 'ПЗРК: перезарядка…' };
    if (this.ammo <= 0) return { ok: false, message: 'ПЗРК: ракет нет — купите у торговца' };
    if (!this.lockTarget || !this.locked) return { ok: false, message: 'ПЗРК: нет захвата цели' };

    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    const origin = camera.position.clone().addScaledVector(fwd, 1.2);
    this.network.spawnMissile({
      origin,
      direction: fwd,
      target: this.lockTarget,
      seeker: 'ir',
      spec: SAM_TYPES.manpads.missile,
      faction: 'blue',
      fromName: 'ПЗРК игрока',
    });
    this.ammo--;
    this.reloadLeft = 4.5;
    this.locked = false;
    this.lockProgress = 0;
    const name = this.lockTarget.name;
    this.lockTarget.warn('launch', this.network);
    sfx.explosion && sfx.explosion();
    return { ok: true, message: `Пуск! Цель: ${name}` };
  }
}

/* ============================================================
   Сеть ПВО — общий менеджер
   ============================================================ */
export class AirDefenseNetwork {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.getGroundHeight = opts.getGroundHeight || (() => 0);
    this.ballistics = opts.ballistics || null;
    this.onRadio = opts.onRadio || null;
    this.onKillfeed = opts.onKillfeed || null;
    this.onScore = opts.onScore || null;
    this.onExplosion = opts.onExplosion || null;

    this.sites = [];
    this.aircraft = [];
    this.missiles = [];
    this.decoys = [];
    this.trails = [];
    this.manpads = new PlayerManpads(this);
    this._radioCooldown = 0;
  }

  /* ---------- коллбеки ---------- */
  radio(line) {
    if (this.onRadio && this._radioCooldown <= 0) {
      this._radioCooldown = 0.8;
      this.onRadio(line);
    }
  }
  killfeed(text) { if (this.onKillfeed) this.onKillfeed(text); }
  score(pts) { if (this.onScore) this.onScore(pts); }
  explode(pos, radius, dmg) { if (this.onExplosion) this.onExplosion(pos, radius, dmg); }

  /* ---------- создание ---------- */
  addSite(typeKey, x, z, faction = 'blue', name = null) {
    const y = this.getGroundHeight(x, z);
    const site = new SamSite(this.scene, typeKey, x, z, faction, name, y);
    this.sites.push(site);
    return site;
  }

  addAircraft(cfg) {
    const a = new Aircraft(this.scene, cfg);
    this.aircraft.push(a);
    return a;
  }

  /* ---------- стрельба ---------- */
  launchMissile(site, target) {
    const muzzle = site.position.clone();
    muzzle.y += 2.6;
    target.warn('launch', this);
    this.radio(`${site.name}: ПУСК! Ракета на ${target.name}.`);
    sfx.explosion && sfx.explosion();
    return this.spawnMissile({
      origin: muzzle,
      target,
      seeker: site.type.seeker,
      spec: site.type.missile,
      faction: site.faction,
      fromName: site.name,
    });
  }

  spawnMissile(cfg) {
    const m = new Missile(this.scene, cfg);
    this.missiles.push(m);
    return m;
  }

  /** Ствольное ПВО: реальные пули 12.7×108 с решением баллистики. */
  fireGun(site, target) {
    if (!this.ballistics) return;
    const origin = site.position.clone();
    origin.y += 3.0;
    const { aim } = BallisticsSystem.solveAim(origin, target.position, target.velocity, '12.7x108', 3);
    const dir = aim.clone().sub(origin).normalize();
    this.ballistics.fire({
      origin,
      direction: dir,
      cartridge: '12.7x108',
      faction: site.faction,
      owner: site,
      spreadRad: 0.012,
      tracer: true,
      damageMult: 1,
    });
  }

  /* ---------- ложные цели ---------- */
  spawnDecoy(aircraft, type) {
    const isFlare = type === 'flare';
    const mesh = new THREE.Mesh(
      isFlare
        ? new THREE.SphereGeometry(0.35, 8, 6)
        : new THREE.SphereGeometry(0.7, 6, 5),
      new THREE.MeshBasicMaterial({
        color: isFlare ? 0xfff0a0 : 0xc8d4dc,
        transparent: true, opacity: isFlare ? 1 : 0.55,
      }),
    );
    mesh.position.copy(aircraft.position);
    this.scene.add(mesh);
    const light = isFlare ? new THREE.PointLight(0xffc060, 8, 40) : null;
    if (light) mesh.add(light);
    const maxLife = isFlare ? 4.5 : 6;
    this.decoys.push({
      type, mesh, light, maxLife, life: maxLife,
      pos: mesh.position,
      vel: aircraft.velocity.clone().multiplyScalar(0.45).add(
        new THREE.Vector3(randRange(-8, 8), randRange(-10, -3), randRange(-8, 8)),
      ),
    });
  }

  spawnTrail(pos) {
    const puff = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 6, 5),
      new THREE.MeshBasicMaterial({ color: 0xd8d8d8, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    puff.position.copy(pos);
    this.scene.add(puff);
    this.trails.push({ mesh: puff, life: 1.6 });
    if (this.trails.length > 160) {
      const old = this.trails.shift();
      this.scene.remove(old.mesh);
      old.mesh.geometry.dispose();
      old.mesh.material.dispose();
    }
  }

  /* ---------- урон ---------- */
  damageByExplosion(position, radius, damage) {
    for (const s of this.sites) {
      if (!s.alive) continue;
      const d = s.position.distanceTo(position);
      if (d < radius) s.damage(damage * (1 - d / radius), this);
    }
    for (const a of this.aircraft) {
      if (!a.alive) continue;
      const d = a.position.distanceTo(position);
      if (d < radius) a.damage(damage * (1 - d / radius), this);
    }
  }

  getHitMeshes() {
    const out = [];
    for (const s of this.sites) {
      if (!s.alive) continue;
      s.group.traverse((o) => { if (o.isMesh) out.push(o); });
    }
    for (const a of this.aircraft) {
      if (!a.alive) continue;
      a.mesh.traverse((o) => { if (o.isMesh) out.push(o); });
    }
    return out;
  }

  /* ---------- HUD ---------- */
  hudLines() {
    const lines = [];
    for (const s of this.sites) lines.push(s.hudLine());
    for (const a of this.aircraft) {
      const flag = a.faction === 'blue' ? 'СВОЙ' : 'ЦЕЛЬ';
      if (!a.alive) {
        lines.push(`${a.name} [${flag}] — СБИТ (возврат ${Math.max(0, a.respawnLeft).toFixed(0)} с)`);
      } else {
        const rwr = a.rwr === 'launch' ? 'СПО: ПУСК!' : (a.rwr === 'track' ? 'СПО: облучение' : 'СПО: тишина');
        lines.push(`${a.name} [${flag}] — H ${a.position.y.toFixed(0)} м · ${rwr} · ЛОВУШКИ ${a.flares}/${a.chaff}`);
      }
    }
    lines.push(`РАКЕТ В ВОЗДУХЕ ${this.missiles.length} · ЛОЖНЫЕ ЦЕЛИ ${this.decoys.length} · ПЗРК ИГРОКА ${this.manpads.ammo}`);
    return lines;
  }

  minimapPoints() {
    const pts = [];
    for (const s of this.sites) {
      pts.push({
        x: s.position.x, z: s.position.z,
        color: !s.alive ? '#6a4030' : (s.faction === 'blue' ? '#6ec8e0' : '#e07050'),
        size: 3.6,
      });
    }
    for (const a of this.aircraft) {
      if (!a.alive) continue;
      pts.push({
        x: a.position.x, z: a.position.z,
        color: a.faction === 'blue' ? '#a8d8ff' : '#ff9a70',
        size: 2.8,
      });
    }
    for (const m of this.missiles) {
      pts.push({ x: m.pos.x, z: m.pos.z, color: '#fff0c0', size: 1.6 });
    }
    return pts;
  }

  /* ---------- цикл ---------- */
  update(dt, t, camera) {
    this._radioCooldown = Math.max(0, this._radioCooldown - dt);

    for (const a of this.aircraft) a.update(dt, t, this);
    for (const s of this.sites) s.update(dt, t, this);

    for (let i = this.missiles.length - 1; i >= 0; i--) {
      if (!this.missiles[i].update(dt, this)) this.missiles.splice(i, 1);
    }

    for (let i = this.decoys.length - 1; i >= 0; i--) {
      const d = this.decoys[i];
      d.life -= dt;
      d.vel.y -= 9.81 * dt * 0.35;
      d.vel.multiplyScalar(1 - dt * 0.5);
      d.mesh.position.addScaledVector(d.vel, dt);
      const k = Math.max(0, d.life / d.maxLife);
      d.mesh.material.opacity = (d.type === 'flare' ? 1 : 0.55) * k;
      if (d.light) d.light.intensity = 8 * k;
      if (d.type === 'chaff') d.mesh.scale.setScalar(1 + (1 - k) * 3.5);
      if (d.life <= 0) {
        this.scene.remove(d.mesh);
        d.mesh.geometry.dispose();
        d.mesh.material.dispose();
        this.decoys.splice(i, 1);
      }
    }

    for (let i = this.trails.length - 1; i >= 0; i--) {
      const tr = this.trails[i];
      tr.life -= dt;
      tr.mesh.material.opacity = Math.max(0, tr.life / 1.6) * 0.35;
      tr.mesh.scale.setScalar(1 + (1.6 - tr.life) * 1.6);
      if (tr.life <= 0) {
        this.scene.remove(tr.mesh);
        tr.mesh.geometry.dispose();
        tr.mesh.material.dispose();
        this.trails.splice(i, 1);
      }
    }

    if (camera) this.manpads.update(dt, camera);
  }
}
