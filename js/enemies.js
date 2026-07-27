import * as THREE from 'three';
import { sfx } from './audio.js';

/* ============================================================
   Enemy AI
   States: patrol -> alert -> cover (peek & shoot) -> panic (flee)
   Features:
     * cover selection from world cover points (must break line of fire)
     * morale: drops with low HP, nearby deaths and suppression -> panic
     * squad alert: one bot that spots the player radios the whole squad
     * bots throw grenades at a player who camps behind cover
   ============================================================ */

const UP = new THREE.Vector3(0, 1, 0);

function makeBarSprite(width = 64, height = 8, scaleX = 1, scaleY = 0.13) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scaleX, scaleY, 1);
  sprite.renderOrder = 999;
  sprite._canvas = canvas;
  sprite._ctx = canvas.getContext('2d');
  return sprite;
}

function drawHealthBar(sprite, pct, morale) {
  const ctx = sprite._ctx;
  ctx.clearRect(0, 0, 64, 12);
  ctx.fillStyle = '#1a1f22';
  ctx.fillRect(0, 0, 64, 12);
  ctx.fillStyle = pct > 0.5 ? '#4fae5c' : (pct > 0.2 ? '#d9a53c' : '#c23b3b');
  ctx.fillRect(1, 1, Math.max(0, 62 * pct), 6);
  // morale strip underneath
  ctx.fillStyle = morale > 60 ? '#4a83c4' : (morale > 30 ? '#c48a3a' : '#b03050');
  ctx.fillRect(1, 8, Math.max(0, 62 * (morale / 100)), 3);
  sprite.material.map.needsUpdate = true;
}

function makeStateSprite() {
  const s = makeBarSprite(128, 32, 1.5, 0.38);
  return s;
}

function drawState(sprite, text, color) {
  const ctx = sprite._ctx;
  ctx.clearRect(0, 0, 128, 32);
  if (!text) { sprite.material.map.needsUpdate = true; sprite.visible = false; return; }
  sprite.visible = true;
  ctx.font = 'bold 20px Arial';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 4, 128, 24);
  ctx.fillStyle = color;
  ctx.fillText(text, 64, 23);
  sprite.material.map.needsUpdate = true;
}

export class EnemyManager {
  /**
   * @param {THREE.Scene} scene
   * @param {Function} colliderMeshesFn () => THREE.Mesh[]
   * @param {Function} getGroundHeight (x,z) => y
   * @param {object} opts { coverPoints, colliders }
   */
  constructor(scene, colliderMeshesFn, getGroundHeight, opts = {}) {
    this.scene = scene;
    this.colliderMeshesFn = colliderMeshesFn;
    this.getGroundHeight = getGroundHeight;
    this.coverPoints = opts.coverPoints || [];
    this.colliders = opts.colliders || [];
    this.enemies = [];
    this.squads = new Map(); // id -> { alertUntil, lastKnown, members }
    this.raycaster = new THREE.Raycaster();
    this.grenades = [];      // bot grenades in flight
    this.tracers = [];

    this.onKillfeed = null;
    this.onScore = null;
    this.onDamagePlayer = null;
    this.onExplosion = null;  // (position, radius, damage) => void
    this.onSquadAlert = null;  // (squadId) => void
  }

  /* ---------------- spawning ---------------- */
  spawn(x, z, squadId = 0) {
    const y0 = this.getGroundHeight(x, z);
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x5c4a3a });
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.9, 0.35), bodyMat);
    torso.position.y = 1.2; torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 10), new THREE.MeshStandardMaterial({ color: 0xc9a380 }));
    head.position.y = 1.85; head.castShadow = true;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.3), new THREE.MeshStandardMaterial({ color: 0x2e2a24 }));
    legs.position.y = 0.5; legs.castShadow = true;
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.62), new THREE.MeshStandardMaterial({ color: 0x1a1a1a, metalness: 0.5, roughness: 0.5 }));
    rifle.position.set(0.22, 1.25, -0.32);
    group.add(torso, head, legs, rifle);
    group.position.set(x, y0, z);

    const healthBar = makeBarSprite(64, 12, 1, 0.19);
    healthBar.position.set(0, 2.3, 0);
    group.add(healthBar);
    const stateSprite = makeStateSprite();
    stateSprite.position.set(0, 2.62, 0);
    stateSprite.visible = false;
    group.add(stateSprite);

    this.scene.add(group);

    const enemy = {
      mesh: group, rifle,
      hitParts: [torso, head, legs],
      hp: 100, maxHp: 100,
      alive: true,
      squadId,
      home: new THREE.Vector3(x, y0, z),
      target: new THREE.Vector3(x, y0, z),
      speed: 1.5 + Math.random() * 0.5,
      sprint: 2.9 + Math.random() * 0.6,
      nextRetarget: 0,
      nextShot: 0,
      nextVisCheck: 0,
      canSeePlayer: false,
      state: 'patrol',
      morale: 80 + Math.random() * 20,
      maxMorale: 100,
      bravery: 0.7 + Math.random() * 0.6,   // multiplier on morale recovery
      cover: null,
      coverArrival: 0,
      peeking: true,
      peekTimer: 0,
      suppression: 0,
      grenadesLeft: 1 + (Math.random() < 0.5 ? 1 : 0),
      nextGrenade: 6 + Math.random() * 10,
      lastSeenPlayerAt: -999,
      lastKnown: new THREE.Vector3(x, y0, z),
      healthBar, stateSprite,
      reloadUntil: 0,
      magLeft: 12 + Math.floor(Math.random() * 8),
    };
    [torso, head, legs].forEach(m => (m.userData.enemyRef = enemy));
    this.enemies.push(enemy);

    if (!this.squads.has(squadId)) {
      this.squads.set(squadId, { alertUntil: 0, lastKnown: new THREE.Vector3(), members: [] });
    }
    this.squads.get(squadId).members.push(enemy);
    return enemy;
  }

  spawnGroup(points, squadId = 0) { points.forEach(([x, z]) => this.spawn(x, z, squadId)); }

  spawnSquad(centerX, centerZ, count, squadId) {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      this.spawn(centerX + Math.cos(a) * (3 + Math.random() * 6), centerZ + Math.sin(a) * (3 + Math.random() * 6), squadId);
    }
  }

  getAliveMeshes() {
    const out = [];
    for (const e of this.enemies) if (e.alive) out.push(...e.hitParts);
    return out;
  }

  aliveCount() { return this.enemies.reduce((n, e) => n + (e.alive ? 1 : 0), 0); }

  /* ---------------- damage / morale ---------------- */
  damage(enemy, amount, fromPos = null) {
    if (!enemy || !enemy.alive) return;
    enemy.hp = Math.max(0, enemy.hp - amount);
    enemy.suppression = Math.min(100, enemy.suppression + 35);
    // being hit hurts morale, badly when already wounded
    const hpFrac = enemy.hp / enemy.maxHp;
    enemy.morale = Math.max(0, enemy.morale - amount * (hpFrac < 0.4 ? 0.85 : 0.45));
    if (fromPos) enemy.lastKnown.copy(fromPos);
    if (enemy.state === 'patrol') this._alertSquad(enemy.squadId, fromPos || enemy.lastKnown, enemy);
    if (enemy.state !== 'panic') enemy.state = 'alert';
    drawHealthBar(enemy.healthBar, hpFrac, enemy.morale);
    if (enemy.hp <= 0) this._kill(enemy);
  }

  suppress(position, radius = 6, amount = 45) {
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = e.mesh.position.distanceTo(position);
      if (d < radius) {
        e.suppression = Math.min(100, e.suppression + amount * (1 - d / radius));
        e.morale = Math.max(0, e.morale - amount * 0.25 * (1 - d / radius));
        if (e.state === 'patrol') this._alertSquad(e.squadId, position, e);
      }
    }
  }

  _kill(enemy) {
    enemy.alive = false;
    enemy.mesh.rotation.z = Math.PI / 2.1;
    enemy.mesh.position.y -= 0.5;
    enemy.healthBar.visible = false;
    enemy.stateSprite.visible = false;
    enemy.cover = null;
    sfx.kill();
    if (this.onKillfeed) this.onKillfeed('Цель нейтрализована');
    if (this.onScore) this.onScore(100);

    // Squadmates witnessing a death lose morale (closer = worse).
    for (const mate of this.enemies) {
      if (!mate.alive || mate === enemy) continue;
      const d = mate.mesh.position.distanceTo(enemy.mesh.position);
      if (d < 30) {
        const loss = (mate.squadId === enemy.squadId ? 26 : 12) * (1 - d / 30);
        mate.morale = Math.max(0, mate.morale - loss);
        this._alertSquad(mate.squadId, enemy.lastKnown, mate);
      }
    }
    setTimeout(() => this._respawn(enemy), 9000);
  }

  killByExplosion(position, radius, damage) {
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = e.mesh.position.distanceTo(position);
      if (d < radius) this.damage(e, damage * (1 - d / radius), position);
    }
    this.suppress(position, radius * 1.8, 60);
  }

  _respawn(enemy) {
    enemy.hp = enemy.maxHp;
    enemy.alive = true;
    enemy.mesh.rotation.z = 0;
    const y0 = this.getGroundHeight(enemy.home.x, enemy.home.z);
    enemy.mesh.position.set(enemy.home.x, y0, enemy.home.z);
    enemy.state = 'patrol';
    enemy.morale = 75 + Math.random() * 25;
    enemy.suppression = 0;
    enemy.cover = null;
    enemy.grenadesLeft = 1 + (Math.random() < 0.5 ? 1 : 0);
    enemy.magLeft = 14;
    enemy.healthBar.visible = true;
    drawHealthBar(enemy.healthBar, 1, enemy.morale);
  }

  /* ---------------- squad comms ---------------- */
  _alertSquad(squadId, position, source = null) {
    const squad = this.squads.get(squadId);
    if (!squad) return;
    const now = this._time || 0;
    const wasCalm = squad.alertUntil < now;
    squad.alertUntil = now + 22;
    if (position) squad.lastKnown.copy(position);
    for (const mate of squad.members) {
      if (!mate.alive) continue;
      if (position) mate.lastKnown.copy(position);
      if (mate.state === 'patrol') mate.state = 'alert';
    }
    if (wasCalm) {
      if (this.onKillfeed) this.onKillfeed(`Отряд ${squadId + 1}: тревога!`);
      if (this.onSquadAlert) this.onSquadAlert(squadId);
      sfx.alert && sfx.alert();
    }
  }

  /* ---------------- line of sight ---------------- */
  _hasLineOfSight(fromPos, toPos) {
    const dir = new THREE.Vector3().subVectors(toPos, fromPos);
    const dist = dir.length();
    if (dist < 0.001) return true;
    dir.normalize();
    this.raycaster.set(fromPos, dir);
    this.raycaster.far = dist;
    const hits = this.raycaster.intersectObjects(this.colliderMeshesFn(), false);
    this.raycaster.far = Infinity;
    return hits.length === 0 || hits[0].distance >= dist - 0.35;
  }

  /* ---------------- cover selection ---------------- */
  _pickCover(enemy, playerPos) {
    let best = null, bestScore = -Infinity;
    const ePos = enemy.mesh.position;
    for (const cp of this.coverPoints) {
      const distToCover = ePos.distanceTo(cp.pos);
      if (distToCover > 34) continue;
      const distCoverToPlayer = cp.pos.distanceTo(playerPos);
      if (distCoverToPlayer < 7) continue;             // too close to the player
      if (distCoverToPlayer > 46) continue;            // uselessly far from the fight
      // Good cover: blocks the player's line of fire at chest height.
      const chest = cp.pos.clone().add(new THREE.Vector3(0, Math.min(cp.height, 1.25), 0));
      const blocked = !this._hasLineOfSight(chest, playerPos.clone());
      const score =
        (blocked ? 55 : 0) +
        cp.height * 6 -
        distToCover * 1.35 -
        Math.abs(distCoverToPlayer - 16) * 0.8 +
        Math.random() * 6;
      if (score > bestScore) { bestScore = score; best = cp; }
    }
    if (!best) return null;
    // Stand on the side of the cover away from the player.
    const away = new THREE.Vector3().subVectors(best.pos, playerPos).setY(0).normalize().multiplyScalar(0.85);
    const spot = best.pos.clone().add(away);
    spot.y = this.getGroundHeight(spot.x, spot.z);
    return { point: best, spot };
  }

  /* ---------------- movement with collision sliding ---------------- */
  _moveTowards(enemy, dest, speed, dt) {
    const pos = enemy.mesh.position;
    const dir = new THREE.Vector3().subVectors(dest, pos).setY(0);
    const dist = dir.length();
    if (dist < 0.05) return 0;
    dir.normalize();
    const step = speed * dt;

    const tryMove = (dx, dz) => {
      const nx = pos.x + dx, nz = pos.z + dz;
      const box = new THREE.Box3(
        new THREE.Vector3(nx - 0.4, this.getGroundHeight(nx, nz), nz - 0.4),
        new THREE.Vector3(nx + 0.4, this.getGroundHeight(nx, nz) + 1.9, nz + 0.4)
      );
      for (const c of this.colliders) if (box.intersectsBox(c.box)) return false;
      pos.x = nx; pos.z = nz;
      return true;
    };

    if (!tryMove(dir.x * step, dir.z * step)) {
      // slide: try each axis, then a perpendicular nudge to walk around obstacles
      if (!tryMove(dir.x * step, 0) && !tryMove(0, dir.z * step)) {
        const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(step * (enemy._slideSign || 1));
        if (!tryMove(side.x, side.z)) enemy._slideSign = -(enemy._slideSign || 1);
      }
    }
    pos.y = this.getGroundHeight(pos.x, pos.z);
    enemy.mesh.rotation.y = Math.atan2(dir.x, dir.z);
    return dist;
  }

  /* ---------------- shooting ---------------- */
  // this.ballistics может быть назначена извне (main.js)
  _shootAt(enemy, camera, t, distToPlayer) {
    if (t < enemy.reloadUntil) return;
    if (enemy.magLeft <= 0) {
      enemy.reloadUntil = t + 2.2;
      enemy.magLeft = 16;
      return;
    }
    enemy.magLeft--;
    enemy.nextShot = t + 0.55 + Math.random() * 0.75 + enemy.suppression * 0.006;
    sfx.enemyShot();

    // tracer from the bot's rifle to a spread-out point around the player
    const origin = enemy.mesh.position.clone().add(new THREE.Vector3(0, 1.45, 0));
    const spread = (distToPlayer / 90) + enemy.suppression * 0.004 + (enemy.state === 'panic' ? 0.09 : 0.015);
    const aim = camera.position.clone().add(new THREE.Vector3(
      (Math.random() - 0.5) * spread * 12,
      (Math.random() - 0.5) * spread * 8,
      (Math.random() - 0.5) * spread * 12,
    ));
    // если подключена баллистика — боты стреляют реальными пулями
    if (this.ballistics) {
      const dirB = aim.clone().sub(origin).normalize();
      this.ballistics.fire({
        origin, direction: dirB,
        cartridge: enemy.cartridge || '5.56x45',
        faction: 'red', owner: enemy,
        spreadRad: 0.004 + spread * 0.05 + enemy.suppression * 0.00012,
        tracer: Math.random() < 0.35 ? 0.5 : 0,
      });
      return;
    }

    this._spawnTracer(origin, aim);

    let hitChance = distToPlayer < 12 ? 0.5 : (distToPlayer < 24 ? 0.3 : 0.16);
    hitChance *= 1 - Math.min(0.7, enemy.suppression / 160);
    if (enemy.state === 'panic') hitChance *= 0.35;
    if (Math.random() < hitChance && this.onDamagePlayer) {
      this.onDamagePlayer(5 + Math.random() * 7);
    }
  }

  _spawnTracer(from, to) {
    const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
    const mat = new THREE.LineBasicMaterial({ color: 0xffb060, transparent: true, opacity: 0.75 });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.tracers.push({ mesh: line, life: 0.07 });
  }

  /* ---------------- bot grenades ---------------- */
  _throwGrenade(enemy, targetPos, t) {
    enemy.grenadesLeft--;
    enemy.nextGrenade = t + 14 + Math.random() * 10;
    sfx.grenadeThrow();

    const start = enemy.mesh.position.clone().add(new THREE.Vector3(0, 1.5, 0));
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 8, 8),
      new THREE.MeshStandardMaterial({ color: 0x3a2f22, emissive: 0x331100, emissiveIntensity: 0.3 })
    );
    mesh.position.copy(start);
    mesh.castShadow = true;
    this.scene.add(mesh);

    // ballistic solve for a ~1.5 s flight time with a bit of inaccuracy
    const flight = 1.35;
    const g = 18;
    const aim = targetPos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 3.2, 0, (Math.random() - 0.5) * 3.2));
    const delta = aim.clone().sub(start);
    const velocity = new THREE.Vector3(
      delta.x / flight,
      delta.y / flight + 0.5 * g * flight,
      delta.z / flight
    );

    if (this.onKillfeed) this.onKillfeed('Граната! Бот бросил гранату');
    this.grenades.push({ mesh, velocity, fuse: 2.1, thrower: enemy });
  }

  _updateGrenades(dt) {
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.velocity.y -= 18 * dt;
      g.mesh.position.addScaledVector(g.velocity, dt);
      const gh = this.getGroundHeight(g.mesh.position.x, g.mesh.position.z);
      if (g.mesh.position.y <= gh + 0.11) {
        g.mesh.position.y = gh + 0.11;
        g.velocity.multiplyScalar(0.42);
        g.velocity.y = Math.abs(g.velocity.y) * 0.32;
      }
      g.fuse -= dt;
      if (g.fuse <= 0) {
        const pos = g.mesh.position.clone();
        sfx.explosion();
        this.scene.remove(g.mesh);
        g.mesh.geometry.dispose(); g.mesh.material.dispose();
        this.grenades.splice(i, 1);
        if (this.onExplosion) this.onExplosion(pos, 7, 85);
      }
    }
  }

  _updateTracers(dt) {
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.scene.remove(tr.mesh);
        tr.mesh.geometry.dispose(); tr.mesh.material.dispose();
        this.tracers.splice(i, 1);
      }
    }
  }

  /* ---------------- main update ---------------- */
  update(dt, t, camera, playerTargetable) {
    this._time = t;
    this._updateGrenades(dt);
    this._updateTracers(dt);

    const playerPos = camera.position;

    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.healthBar.quaternion.copy(camera.quaternion);
      e.stateSprite.quaternion.copy(camera.quaternion);

      // ---- decay suppression, recover morale ----
      e.suppression = Math.max(0, e.suppression - dt * 18);
      const hpFrac = e.hp / e.maxHp;
      if (hpFrac < 0.35) {
        e.morale = Math.max(0, e.morale - dt * (10 * (0.35 - hpFrac) / 0.35 + 3));
      } else {
        e.morale = Math.min(e.maxMorale, e.morale + dt * 3.2 * e.bravery);
      }

      const distToPlayer = e.mesh.position.distanceTo(playerPos);
      const eyes = e.mesh.position.clone().add(new THREE.Vector3(0, 1.6, 0));

      // ---- vision (throttled) ----
      if (t > e.nextVisCheck) {
        e.nextVisCheck = t + 0.2 + Math.random() * 0.15;
        const inRange = distToPlayer < 60 && playerTargetable;
        e.canSeePlayer = inRange && this._hasLineOfSight(eyes, playerPos.clone());
        if (e.canSeePlayer) {
          e.lastSeenPlayerAt = t;
          e.lastKnown.copy(playerPos);
          if (distToPlayer < 42) this._alertSquad(e.squadId, playerPos, e);
        }
      }

      const squad = this.squads.get(e.squadId);
      const squadAlerted = squad && squad.alertUntil > t;

      /* ---------------- state machine ---------------- */
      const panicking = e.morale < 28;
      if (panicking && e.state !== 'panic') {
        e.state = 'panic';
        e.cover = null;
        if (this.onKillfeed) this.onKillfeed('Противник в панике — отступает');
        sfx.panic();
      } else if (!panicking && e.state === 'panic' && e.morale > 52) {
        e.state = squadAlerted ? 'alert' : 'patrol';
      }

      if (e.state === 'patrol' && squadAlerted) e.state = 'alert';

      // Alert bots that are taking fire or hurt look for cover.
      if (e.state === 'alert' && (e.suppression > 25 || hpFrac < 0.75) && !e.cover) {
        const cover = this._pickCover(e, playerPos);
        if (cover) {
          e.cover = cover;
          e.state = 'cover';
          e.peeking = false;
          e.peekTimer = 0.6 + Math.random() * 0.8;
        }
      }

      // Drop cover when it stops making sense.
      if (e.state === 'cover') {
        if (!e.cover || e.cover.spot.distanceTo(playerPos) < 6.5 || (t - e.lastSeenPlayerAt > 12 && !squadAlerted)) {
          e.cover = null;
          e.state = squadAlerted ? 'alert' : 'patrol';
        }
      }

      /* ---------------- behaviour per state ---------------- */
      switch (e.state) {
        case 'patrol': {
          if (t > e.nextRetarget) {
            const rx = e.home.x + (Math.random() - 0.5) * 18;
            const rz = e.home.z + (Math.random() - 0.5) * 18;
            e.target.set(rx, this.getGroundHeight(rx, rz), rz);
            e.nextRetarget = t + 4 + Math.random() * 5;
          }
          this._moveTowards(e, e.target, e.speed, dt);
          drawState(e.stateSprite, '', '#fff');
          break;
        }

        case 'alert': {
          // Advance on the player / last known position, keeping ~8 m distance.
          const goal = e.canSeePlayer ? playerPos : e.lastKnown;
          const d = e.mesh.position.distanceTo(goal);
          if (d > 8.5) this._moveTowards(e, goal, e.speed * 1.7, dt);
          else e.mesh.rotation.y = Math.atan2(goal.x - e.mesh.position.x, goal.z - e.mesh.position.z);

          if (e.canSeePlayer && t > e.nextShot && distToPlayer < 48) {
            this._shootAt(e, camera, t, distToPlayer);
          }
          drawState(e.stateSprite, 'АТАКА', '#e2a03b');
          break;
        }

        case 'cover': {
          const atCover = e.mesh.position.distanceTo(e.cover.spot) < 1.1;
          if (!atCover) {
            this._moveTowards(e, e.cover.spot, e.speed * 1.9, dt);
            drawState(e.stateSprite, 'В УКРЫТИЕ', '#4a9ad4');
          } else {
            // face the threat and run a peek / hide cycle
            const goal = e.canSeePlayer ? playerPos : e.lastKnown;
            e.mesh.rotation.y = Math.atan2(goal.x - e.mesh.position.x, goal.z - e.mesh.position.z);
            e.peekTimer -= dt;
            if (e.peekTimer <= 0) {
              e.peeking = !e.peeking;
              e.peekTimer = e.peeking
                ? 1.0 + Math.random() * 0.9                       // exposed window
                : 1.1 + Math.random() * 1.3 + e.suppression * 0.01; // hiding window
            }
            // visually crouch behind cover when hiding
            const targetY = this.getGroundHeight(e.mesh.position.x, e.mesh.position.z) + (e.peeking ? 0 : -0.55);
            e.mesh.position.y += (targetY - e.mesh.position.y) * Math.min(1, dt * 8);

            if (e.peeking && e.canSeePlayer && t > e.nextShot && distToPlayer < 48) {
              this._shootAt(e, camera, t, distToPlayer);
            }
            drawState(e.stateSprite, e.peeking ? 'ОГОНЬ' : 'ПРЯЧЕТСЯ', e.peeking ? '#e2603b' : '#4a9ad4');
          }
          break;
        }

        case 'panic': {
          // Run away from the player, zig-zagging, occasional wild shots.
          const away = new THREE.Vector3().subVectors(e.mesh.position, playerPos).setY(0);
          if (away.lengthSq() < 0.01) away.set(1, 0, 0);
          away.normalize().applyAxisAngle(UP, Math.sin(t * 2.5 + e.home.x) * 0.5);
          const dest = e.mesh.position.clone().addScaledVector(away, 14);
          dest.y = this.getGroundHeight(dest.x, dest.z);
          this._moveTowards(e, dest, e.sprint, dt);
          if (e.canSeePlayer && t > e.nextShot && Math.random() < 0.35 && distToPlayer < 30) {
            this._shootAt(e, camera, t, distToPlayer);
          }
          drawState(e.stateSprite, 'ПАНИКА', '#c04070');
          break;
        }
      }

      // ---- grenades: flush a player who is camping behind cover ----
      const wantsGrenade =
        e.grenadesLeft > 0 &&
        t > e.nextGrenade &&
        e.state !== 'panic' &&
        playerTargetable &&
        distToPlayer > 9 && distToPlayer < 30 &&
        (t - e.lastSeenPlayerAt) < 6.5 &&
        (!e.canSeePlayer || Math.random() < 0.35); // prefers to grenade a hidden player
      if (wantsGrenade) {
        this._throwGrenade(e, e.canSeePlayer ? playerPos : e.lastKnown, t);
      }

      // keep the rifle pointing forward-ish (simple aim pose)
      e.rifle.rotation.x = (e.state === 'alert' || (e.state === 'cover' && e.peeking)) ? -0.05 : 0.35;

      drawHealthBar(e.healthBar, hpFrac, e.morale);
    }
  }

  /* ---------------- stats for the HUD ---------------- */
  stats() {
    let alive = 0, alerted = 0, panicked = 0, inCover = 0;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      alive++;
      if (e.state === 'alert') alerted++;
      if (e.state === 'panic') panicked++;
      if (e.state === 'cover') inCover++;
    }
    return { alive, alerted, panicked, inCover };
  }
}
