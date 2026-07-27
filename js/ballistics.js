import * as THREE from 'three';

/* ============================================================
   РЕАЛЬНАЯ БАЛЛИСТИКА — не raycast из ствола, а физические пули.
   У каждой пули: масса, начальная скорость, баллистический
   коэффициент (сопротивление воздуха), время полёта, падение от
   гравитации, снос ветром, рикошеты и пробитие материалов
   (листва / стекло / дерево / мешки / металл / броня / бетон).
   ============================================================ */

export const GRAVITY = 9.81;

/**
 * mm  — толщина в эквиваленте стали (RHA), которую надо пробить
 * loss — доля скорости, теряемая при пробитии
 * ric  — базовая склонность к рикошету
 */
export const MATERIALS = {
  foliage:  { key: 'foliage',  label: 'листва',  mm: 2,   loss: 0.05, ric: 0.00, spark: 0x7ea355, dust: 0x6f9350 },
  glass:    { key: 'glass',    label: 'стекло',  mm: 4,   loss: 0.10, ric: 0.03, spark: 0xbfe6f5, dust: 0xdff2fb },
  wood:     { key: 'wood',     label: 'дерево',  mm: 26,  loss: 0.34, ric: 0.07, spark: 0xc08a4e, dust: 0x9a6b3c },
  sandbag:  { key: 'sandbag',  label: 'мешки',  mm: 65,  loss: 0.62, ric: 0.04, spark: 0xc2b184, dust: 0xb2a074 },
  metal:    { key: 'metal',    label: 'металл',  mm: 14,  loss: 0.52, ric: 0.34, spark: 0xffd48a, dust: 0x8d8d8d },
  armor:    { key: 'armor',    label: 'броня',   mm: 34,  loss: 0.78, ric: 0.46, spark: 0xffe4a8, dust: 0x9a9a9a },
  concrete: { key: 'concrete', label: 'бетон',   mm: 140, loss: 0.85, ric: 0.13, spark: 0xd8d8d8, dust: 0xbdbdb2 },
};

/** Патроны: v0 м/с, mass г, pen — пробитие в мм RHA на дульной скорости. */
export const CARTRIDGES = {
  '5.56x45':  { label: '5.56×45',  v0: 900, mass: 4.0,  pen: 12, drag: 0.00028, dmg: 34, tracer: 0xfff0a8 },
  '9x19':     { label: '9×19',     v0: 380, mass: 8.0,  pen: 4,  drag: 0.00055, dmg: 26, tracer: 0xffd890 },
  '7.62x54':  { label: '7.62×54',  v0: 830, mass: 9.6,  pen: 22, drag: 0.00022, dmg: 55, tracer: 0xffe0a0 },
  '12.7x108': { label: '12.7×108', v0: 820, mass: 48.0, pen: 42, drag: 0.00016, dmg: 95, tracer: 0xfff6c0 },
};

function inferMaterialKind(mesh) {
  if (!mesh) return MATERIALS.concrete;
  if (mesh.userData && mesh.userData.matKind && MATERIALS[mesh.userData.matKind]) {
    return MATERIALS[mesh.userData.matKind];
  }
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat) return MATERIALS.concrete;
  if (mat.transparent && (mat.opacity ?? 1) < 0.95) return MATERIALS.glass;
  const c = mat.color ? mat.color : null;
  if (!c) return MATERIALS.concrete;
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  const metalness = mat.metalness ?? 0;
  if (metalness > 0.35) return MATERIALS.metal;
  // зелёный — растительность
  if (hsl.h > 0.2 && hsl.h < 0.45 && hsl.s > 0.15) return MATERIALS.foliage;
  // песочный/бежевый — мешки с песком
  if (hsl.h > 0.09 && hsl.h < 0.16 && hsl.s > 0.12 && hsl.l > 0.4) return MATERIALS.sandbag;
  // коричневый — дерево
  if (hsl.h >= 0.02 && hsl.h <= 0.12 && hsl.s > 0.1) return MATERIALS.wood;
  if (hsl.s < 0.12 && hsl.l < 0.25) return MATERIALS.metal;
  return MATERIALS.concrete;
}

/* ------------------------------------------------------------ */

export class BallisticsSystem {
  /**
   * @param {THREE.Scene} scene
   * @param {object} opts
   *   getGroundHeight (x,z) => y
   *   colliderMeshes  () => THREE.Mesh[]   — геометрия мира
   *   targetMeshes    () => THREE.Mesh[]   — бойцы/техника (userData со ссылками)
   *   getWind         () => THREE.Vector3  — вектор ветра м/с
   *   onTargetHit     (info) => void
   *   onPlayerHit     (info) => void
   *   playerProvider  () => ({ position, radius, alive }) | null
   */
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.getGroundHeight = opts.getGroundHeight || (() => 0);
    this.colliderMeshes = opts.colliderMeshes || (() => []);
    this.targetMeshes = opts.targetMeshes || (() => []);
    this.getWind = opts.getWind || (() => new THREE.Vector3());
    this.onTargetHit = opts.onTargetHit || null;
    this.onPlayerHit = opts.onPlayerHit || null;
    this.playerProvider = opts.playerProvider || (() => null);
    this.onImpact = opts.onImpact || null;

    this.bullets = [];
    this.maxBullets = 260;
    this.ray = new THREE.Raycaster();
    this.stats = { fired: 0, hits: 0, penetrations: 0, ricochets: 0 };

    // пул визуальных трассеров (отрезок от текущей к прошлой позиции)
    this._impactPuffs = [];
  }

  /**
   * Выстрел.
   * @param {object} a
   *   origin, direction (Vector3), cartridge (ключ CARTRIDGES),
   *   faction ('blue'|'red'), owner (ссылка на стрелка),
   *   spreadRad, damageMult, tracer (bool), muzzleVelocityMult
   */
  fire(a) {
    const c = CARTRIDGES[a.cartridge] || CARTRIDGES['5.56x45'];
    const dir = a.direction.clone().normalize();

    // разброс — поворот вектора на случайный угол в конусе
    const spread = a.spreadRad || 0;
    if (spread > 0) {
      const up = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const side = new THREE.Vector3().crossVectors(dir, up).normalize();
      const up2 = new THREE.Vector3().crossVectors(side, dir).normalize();
      const ang = Math.random() * Math.PI * 2;
      const mag = Math.sqrt(Math.random()) * spread;
      dir.addScaledVector(side, Math.cos(ang) * mag).addScaledVector(up2, Math.sin(ang) * mag).normalize();
    }

    const v0 = c.v0 * (a.muzzleVelocityMult || 1);
    const bullet = {
      pos: a.origin.clone(),
      prev: a.origin.clone(),
      vel: dir.multiplyScalar(v0),
      v0,
      mass: c.mass,
      drag: c.drag,
      pen0: c.pen,
      dmg: c.dmg * (a.damageMult || 1),
      cartridge: c,
      faction: a.faction || 'red',
      owner: a.owner || null,
      life: 6,
      travelled: 0,
      pierced: 0,
      isPlayerShot: !!a.isPlayerShot,
    };

    if (a.tracer !== false) {
      const geo = new THREE.BufferGeometry().setFromPoints([bullet.pos.clone(), bullet.pos.clone()]);
      const mat = new THREE.LineBasicMaterial({
        color: c.tracer, transparent: true,
        opacity: bullet.isPlayerShot ? 0.9 : 0.7, depthWrite: false,
      });
      bullet.trail = new THREE.Line(geo, mat);
      this.scene.add(bullet.trail);
    }

    this.bullets.push(bullet);
    this.stats.fired++;
    if (this.bullets.length > this.maxBullets) this._destroy(this.bullets.shift());
    return bullet;
  }

  _destroy(b) {
    if (b.trail) {
      this.scene.remove(b.trail);
      b.trail.geometry.dispose();
      b.trail.material.dispose();
      b.trail = null;
    }
  }

  /** текущее пробитие в мм RHA (падает с потерей скорости) */
  _penetration(b) {
    const ratio = b.vel.length() / b.v0;
    return b.pen0 * Math.pow(Math.max(0, ratio), 1.45);
  }

  _spawnImpact(point, normal, material, energy) {
    const count = 5;
    const positions = new Float32Array(count * 3);
    const vels = [];
    for (let i = 0; i < count; i++) {
      positions[i * 3] = point.x; positions[i * 3 + 1] = point.y; positions[i * 3 + 2] = point.z;
      const v = normal.clone().multiplyScalar(1.5 + Math.random() * 2.5);
      v.x += (Math.random() - 0.5) * 2.4;
      v.y += Math.random() * 1.8;
      v.z += (Math.random() - 0.5) * 2.4;
      vels.push(v);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: energy > 0.45 ? material.spark : material.dust,
      size: 0.07, transparent: true, opacity: 1, depthWrite: false,
    });
    const pts = new THREE.Points(geo, mat);
    this.scene.add(pts);
    this._impactPuffs.push({ mesh: pts, vels, life: 0.32 });
    if (this.onImpact) this.onImpact(point, material, energy);
  }

  /** обработка попадания в преграду: пробитие / рикошет / стоп */
  _resolveBarrier(b, hit) {
    const material = inferMaterialKind(hit.object);
    const dirN = b.vel.clone().normalize();
    let normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : dirN.clone().negate();
    if (normal.dot(dirN) > 0) normal.negate();

    const cos = Math.max(0.08, Math.abs(dirN.dot(normal)));   // 1 = строго в упор
    const incidenceDeg = Math.acos(cos) * 180 / Math.PI;
    const effectiveMm = material.mm / cos;                    // косой удар = толще броня
    const pen = this._penetration(b);
    const energy = Math.min(1, b.vel.length() / b.v0);

    // рикошет: очень косой угол и недостаток пробития
    const ricChance = material.ric * Math.pow(Math.max(0, (incidenceDeg - 55) / 35), 1.2) *
      (pen < effectiveMm ? 1.0 : 0.25);
    if (incidenceDeg > 58 && Math.random() < ricChance) {
      this.stats.ricochets++;
      b.pos.copy(hit.point).addScaledVector(normal, 0.05);
      b.vel.reflect(normal).multiplyScalar(0.55 + Math.random() * 0.2);
      b.dmg *= 0.45;
      this._spawnImpact(hit.point, normal, material, energy);
      return 'ricochet';
    }

    if (pen > effectiveMm) {
      this.stats.penetrations++;
      b.pierced++;
      const overshoot = Math.min(0.9, effectiveMm / Math.max(1, pen));
      b.vel.multiplyScalar(1 - material.loss * overshoot);
      b.dmg *= 1 - material.loss * overshoot * 0.9;
      // выход с обратной стороны преграды + небольшое рассеивание
      b.pos.copy(hit.point).addScaledVector(b.vel.clone().normalize(), 0.22);
      b.vel.x += (Math.random() - 0.5) * 4;
      b.vel.y += (Math.random() - 0.5) * 3;
      b.vel.z += (Math.random() - 0.5) * 4;
      this._spawnImpact(hit.point, normal, material, energy);
      if (b.vel.length() < 90 || b.dmg < 3 || b.pierced > 4) return 'stop';
      return 'penetrate';
    }

    this._spawnImpact(hit.point, normal, material, energy);
    return 'stop';
  }

  update(dt) {
    const wind = this.getWind();
    const colliders = this.colliderMeshes();
    const targets = this.targetMeshes();
    const player = this.playerProvider();

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      let remaining = dt;
      let dead = false;
      let guard = 0;

      while (remaining > 0.00001 && !dead && guard++ < 6) {
        const speed = b.vel.length();

        // --- аэродинамическое сопротивление (квадратичное) + ветер ---
        const airVel = b.vel.clone().sub(wind);           // скорость относительно воздуха
        const airSpeed = airVel.length();
        const decel = b.drag * airSpeed * airSpeed;       // м/с²
        if (airSpeed > 0.001) b.vel.addScaledVector(airVel.normalize(), -decel * remaining);
        // --- гравитационное падение ---
        b.vel.y -= GRAVITY * remaining;

        b.prev.copy(b.pos);
        const step = b.vel.clone().multiplyScalar(remaining);
        const stepLen = step.length();
        if (stepLen < 0.0001) break;
        const dirN = step.clone().normalize();

        // --- поиск первого пересечения на отрезке ---
        this.ray.set(b.prev, dirN);
        this.ray.far = stepLen;
        const tHits = targets.length ? this.ray.intersectObjects(targets, false) : [];
        const cHits = colliders.length ? this.ray.intersectObjects(colliders, false) : [];
        this.ray.far = Infinity;

        // игрок как цилиндр-капсула (камера не имеет меша)
        let playerHitDist = Infinity;
        if (player && player.alive && b.faction !== 'blue') {
          const toP = player.position.clone().sub(b.prev);
          const along = THREE.MathUtils.clamp(toP.dot(dirN), 0, stepLen);
          const closest = b.prev.clone().addScaledVector(dirN, along);
          if (closest.distanceTo(player.position) < (player.radius || 0.45)) playerHitDist = along;
        }

        const firstTarget = tHits.length ? tHits[0] : null;
        const firstCollider = cHits.length ? cHits[0] : null;
        const dT = firstTarget ? firstTarget.distance : Infinity;
        const dC = firstCollider ? firstCollider.distance : Infinity;
        const dP = playerHitDist;
        const dMin = Math.min(dT, dC, dP);

        if (dMin === Infinity) {
          b.pos.addScaledVector(dirN, stepLen);
          b.travelled += stepLen;
          remaining = 0;
        } else if (dP <= dT && dP <= dC) {
          // — попадание в игрока
          b.pos.copy(b.prev).addScaledVector(dirN, dP);
          if (this.onPlayerHit) {
            this.onPlayerHit({
              damage: b.dmg * (0.55 + 0.45 * Math.min(1, b.vel.length() / b.v0)),
              point: b.pos.clone(), bullet: b, owner: b.owner,
            });
          }
          this.stats.hits++;
          dead = true;
        } else if (dT <= dC) {
          // — попадание в боевую единицу
          const obj = firstTarget.object;
          const ud = obj.userData || {};
          const isArmor = !!(ud.convoyRef || ud.vehicleRef || ud.samRef || ud.aircraftRef);
          const speedRatio = Math.min(1, b.vel.length() / b.v0);
          let dealt = b.dmg * (0.5 + 0.5 * speedRatio);

          if (isArmor) {
            // бронепробиваемость: сравниваем пробитие с бронёй цели
            const armorMm = ud.armorMm ?? MATERIALS.armor.mm;
            const pen = this._penetration(b);
            if (pen < armorMm) {
              dealt *= 0.12;             // не пробил — только заброневое действие
              this._spawnImpact(firstTarget.point, dirN.clone().negate(), MATERIALS.armor, speedRatio);
              dead = true;
            } else {
              dealt *= 1 + Math.min(1, (pen - armorMm) / armorMm) * 0.4;
              this._spawnImpact(firstTarget.point, dirN.clone().negate(), MATERIALS.armor, speedRatio);
              dead = true;
            }
          } else {
            const headshot = obj.geometry && obj.geometry.type === 'SphereGeometry';
            if (headshot) dealt *= 2.4;
            dead = true;
          }

          b.pos.copy(firstTarget.point);
          this.stats.hits++;
          if (this.onTargetHit) {
            this.onTargetHit({
              object: obj, userData: ud, damage: dealt, point: firstTarget.point.clone(),
              bullet: b, faction: b.faction, owner: b.owner,
              isPlayerShot: b.isPlayerShot,
              headshot: !isArmor && obj.geometry && obj.geometry.type === 'SphereGeometry',
            });
          }
        } else {
          // — преграда: рикошет / пробитие / остановка
          const used = dC / Math.max(0.0001, stepLen) * remaining;
          const result = this._resolveBarrier(b, firstCollider);
          if (result === 'stop') dead = true;
          else remaining = Math.max(0, remaining - used) * 0.999;
          b.travelled += dC;
          if (!dead && remaining <= 0.00001) remaining = 0.0001;
        }
      }

      // земля / время жизни
      if (!dead) {
        const gh = this.getGroundHeight(b.pos.x, b.pos.z);
        if (b.pos.y <= gh) {
          const normal = new THREE.Vector3(0, 1, 0);
          const dirN = b.vel.clone().normalize();
          const cos = Math.abs(dirN.dot(normal));
          if (cos < 0.18 && Math.random() < 0.35) {
            // рикошет от грунта под очень малым углом
            this.stats.ricochets++;
            b.pos.y = gh + 0.05;
            b.vel.reflect(normal).multiplyScalar(0.5);
            b.dmg *= 0.4;
            this._spawnImpact(b.pos.clone(), normal, MATERIALS.sandbag, 0.4);
          } else {
            this._spawnImpact(b.pos.clone(), normal, MATERIALS.sandbag, Math.min(1, b.vel.length() / b.v0));
            dead = true;
          }
        }
        b.life -= dt;
        if (b.life <= 0 || b.vel.length() < 45 || b.dmg < 2) dead = true;
      }

      if (b.trail) {
        const p = b.trail.geometry.attributes.position;
        const tailLen = Math.min(9, b.vel.length() * dt * 2.2);
        const back = b.vel.clone().normalize().multiplyScalar(-tailLen);
        p.setXYZ(0, b.pos.x, b.pos.y, b.pos.z);
        p.setXYZ(1, b.pos.x + back.x, b.pos.y + back.y, b.pos.z + back.z);
        p.needsUpdate = true;
        b.trail.geometry.computeBoundingSphere();
      }

      if (dead) {
        this._destroy(b);
        this.bullets.splice(i, 1);
      }
    }

    // искры/пыль от попаданий
    for (let i = this._impactPuffs.length - 1; i >= 0; i--) {
      const im = this._impactPuffs[i];
      im.life -= dt;
      const pos = im.mesh.geometry.attributes.position;
      for (let k = 0; k < im.vels.length; k++) {
        im.vels[k].y -= 9 * dt;
        pos.setXYZ(k, pos.getX(k) + im.vels[k].x * dt, pos.getY(k) + im.vels[k].y * dt, pos.getZ(k) + im.vels[k].z * dt);
      }
      pos.needsUpdate = true;
      im.mesh.material.opacity = Math.max(0, im.life / 0.32);
      if (im.life <= 0) {
        this.scene.remove(im.mesh);
        im.mesh.geometry.dispose(); im.mesh.material.dispose();
        this._impactPuffs.splice(i, 1);
      }
    }
  }

  /**
   * Прицельная поправка бота: решаем баллистическую задачу — куда
   * целиться, чтобы попасть в движущуюся цель с учётом времени полёта
   * и падения пули.
   */
  static solveAim(origin, targetPos, targetVel, cartridgeKey, iterations = 3) {
    const c = CARTRIDGES[cartridgeKey] || CARTRIDGES['5.56x45'];
    const aim = targetPos.clone();
    let tof = origin.distanceTo(targetPos) / c.v0;
    for (let i = 0; i < iterations; i++) {
      aim.copy(targetPos);
      if (targetVel) aim.addScaledVector(targetVel, tof);
      const dist = origin.distanceTo(aim);
      // средняя скорость ниже дульной из-за сопротивления воздуха
      const vAvg = c.v0 / (1 + c.drag * c.v0 * dist * 0.5 / c.v0 * 8);
      tof = dist / Math.max(60, vAvg);
    }
    aim.y += 0.5 * GRAVITY * tof * tof;   // поправка на падение
    return { aim, timeOfFlight: tof };
  }
}
