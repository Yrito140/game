import * as THREE from 'three';
import { clamp, WATER_LEVEL, pondFactor } from './utils.js';
import { sfx } from './audio.js';

const STAND_HEIGHT = 1.7;
const CROUCH_HEIGHT = 1.1;

export class Player {
  constructor(camera, colliders, getGroundHeight) {
    this.camera = camera;
    this.colliders = colliders;
    this.getGroundHeight = getGroundHeight;

    this.radius = 0.35;
    this.height = STAND_HEIGHT;
    this.velocityY = 0;
    this.onGround = true;
    this.speed = 5.2;
    this.sprintMult = 1.8;
    this.crouchMult = 0.5;
    this.crouching = false;

    this.hp = 100;
    this.stamina = 100;
    this.alive = true;
    this.score = 0;

    this.yaw = 0;
    this.pitch = 0;

    this.inWater = false;
    this.swimDepth = 0;
    this._wasInWater = false;

    this.move = { f: false, b: false, l: false, r: false, sprint: false, jump: false, crouch: false };
    this.inVehicle = null;
    this.inputEnabled = true;   // disabled while the shop UI is open
    this._stepTimer = 0;

    this._bindInput();
  }

  _bindInput() {
    window.addEventListener('keydown', (e) => {
      if (!this.inputEnabled) return;
      switch (e.code) {
        case 'KeyW': this.move.f = true; break;
        case 'KeyS': this.move.b = true; break;
        case 'KeyA': this.move.l = true; break;
        case 'KeyD': this.move.r = true; break;
        case 'ShiftLeft': this.move.sprint = true; break;
        case 'ControlLeft': this.move.crouch = true; break;
        case 'Space': this.move.jump = true; break;
      }
    });
    window.addEventListener('keyup', (e) => {
      switch (e.code) {
        case 'KeyW': this.move.f = false; break;
        case 'KeyS': this.move.b = false; break;
        case 'KeyA': this.move.l = false; break;
        case 'KeyD': this.move.r = false; break;
        case 'ShiftLeft': this.move.sprint = false; break;
        case 'ControlLeft': this.move.crouch = false; break;
      }
    });
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement !== document.querySelector('canvas')) return;
      const sens = 0.0022;
      this.yaw -= e.movementX * sens;
      this.pitch -= e.movementY * sens;
      this.pitch = clamp(this.pitch, -Math.PI / 2 + 0.05, Math.PI / 2 - 0.05);
    });
  }

  clearMovement() {
    this.move.f = this.move.b = this.move.l = this.move.r = false;
    this.move.sprint = false;
  }

  _collidesAt(x, y, z) {
    const box = new THREE.Box3(
      new THREE.Vector3(x - this.radius, y - this.height, z - this.radius),
      new THREE.Vector3(x + this.radius, y, z + this.radius)
    );
    for (const c of this.colliders) if (box.intersectsBox(c.box)) return true;
    return false;
  }

  // Axis-separated resolution so the player slides along walls (needed to walk
  // through doorways of the town houses instead of sticking on the frame).
  _resolveCollisions(pos, prevPos) {
    if (!this._collidesAt(pos.x, pos.y, pos.z)) return;
    // try X only
    if (!this._collidesAt(pos.x, pos.y, prevPos.z)) { pos.z = prevPos.z; return; }
    // try Z only
    if (!this._collidesAt(prevPos.x, pos.y, pos.z)) { pos.x = prevPos.x; return; }
    pos.x = prevPos.x; pos.z = prevPos.z;
  }

  takeDamage(amount) {
    if (!this.alive) return;
    this.hp = Math.max(0, this.hp - amount);
    sfx.hurt();
    if (this.hp <= 0) this.die();
  }

  heal(amount) {
    this.hp = Math.min(100, this.hp + amount);
  }

  die() {
    this.alive = false;
    document.exitPointerLock();
  }

  respawn(spawnPos) {
    this.hp = 100; this.stamina = 100; this.alive = true;
    this.camera.position.copy(spawnPos);
    this.velocityY = 0;
    this.inVehicle = null;
  }

  /** отдача оружия смещает углы обзора */
  applyRecoil(r) {
    if (!r) return;
    this.pitch = clamp(this.pitch + r.pitch, -Math.PI / 2 + 0.05, Math.PI / 2 - 0.05);
    this.yaw += r.yaw;
  }

  update(dt, worldSize) {
    if (!this.alive || this.inVehicle) return;

    this.crouching = this.move.crouch;
    this.height = this.crouching ? CROUCH_HEIGHT : STAND_HEIGHT;

    // направления совпадают с взглядом камеры (свободный обзор мышью)
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    let moveDir = new THREE.Vector3();
    if (this.move.f) moveDir.add(forward);
    if (this.move.b) moveDir.sub(forward);
    if (this.move.r) moveDir.add(right);
    if (this.move.l) moveDir.sub(right);
    const isMoving = moveDir.lengthSq() > 0;
    if (isMoving) moveDir.normalize();

    const sprinting = this.move.sprint && this.stamina > 1 && isMoving && this.move.f && !this.crouching && !this.inWater;
    let speed = this.speed * (sprinting ? this.sprintMult : 1);
    if (this.crouching) speed *= this.crouchMult;
    if (this.inWater) speed *= 0.55;   // wading / swimming is slow

    if (sprinting) this.stamina = Math.max(0, this.stamina - dt * 22);
    else this.stamina = Math.min(100, this.stamina + dt * (this.inWater ? 5 : 12));

    const prevPos = this.camera.position.clone();
    this.camera.position.x += moveDir.x * speed * dt;
    this.camera.position.z += moveDir.z * speed * dt;
    this._resolveCollisions(this.camera.position, prevPos);

    const px = this.camera.position.x, pz = this.camera.position.z;
    const terrainY = this.getGroundHeight(px, pz);
    const groundY = terrainY + this.height;

    // ---- water ----
    const inPond = pondFactor(px, pz) > 0.02;
    const feetY = this.camera.position.y - this.height;
    this.swimDepth = inPond ? Math.max(0, WATER_LEVEL - feetY) : 0;
    this.inWater = inPond && this.swimDepth > 0.25;
    if (this.inWater && !this._wasInWater) sfx.splash();
    this._wasInWater = this.inWater;

    if (isMoving && this.onGround && !this.inWater) {
      this._stepTimer -= dt;
      if (this._stepTimer <= 0) { sfx.step(); this._stepTimer = sprinting ? 0.28 : 0.42; }
    } else if (isMoving && this.inWater) {
      this._stepTimer -= dt;
      if (this._stepTimer <= 0) { sfx.splash(); this._stepTimer = 0.75; }
    }

    if (this.move.jump && (this.onGround || this.swimDepth > 0.8)) {
      this.velocityY = this.swimDepth > 0.8 ? 3.0 : 5.2;
      this.onGround = false;
      this.move.jump = false;
    }

    if (this.swimDepth > 0.8) {
      // buoyancy: float with the head above the surface
      const targetY = WATER_LEVEL + this.height - 0.35;
      this.velocityY += (targetY - this.camera.position.y) * 6 * dt;
      this.velocityY -= 2.2 * dt;
      this.velocityY = clamp(this.velocityY, -3, 3.2);
      this.camera.position.y += this.velocityY * dt;
      if (this.camera.position.y <= groundY) {
        this.camera.position.y = groundY;
        this.velocityY = 0;
        this.onGround = true;
      }
    } else {
      this.velocityY -= 14 * dt;
      this.camera.position.y += this.velocityY * dt;
      if (this.camera.position.y <= groundY) {
        this.camera.position.y = groundY;
        this.velocityY = 0;
        this.onGround = true;
      }
    }

    const half = worldSize / 2 - 3;
    this.camera.position.x = clamp(this.camera.position.x, -half, half);
    this.camera.position.z = clamp(this.camera.position.z, -half, half);

    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch;
  }
}
