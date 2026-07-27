import * as THREE from 'three';
import { sfx } from './audio.js';
import { getGroundHeight } from './utils.js';

/* ============================================================
   Economy: a trader NPC that exchanges score points for supplies.
     * score is the currency (earned from kills, convoy vehicles)
     * sells: rifle/pistol ammo, grenades, medkits, fuel cans, repair kits
     * fuel cans and repair kits are inventory items used on vehicles
   ============================================================ */

export const SHOP_ITEMS = [
  { id: 'ammo',    key: '1', name: 'Патроны (полный боезапас)', price: 60,  desc: '+резерв для выбранного оружия' },
  { id: 'medkit',  key: '2', name: 'Аптечка',                price: 90,  desc: '+55 HP сразу' },
  { id: 'grenade', key: '3', name: 'Граната',                price: 110, desc: '+1 граната' },
  { id: 'fuel',    key: '4', name: 'Канистра топлива',      price: 80,  desc: '+50 топлива технике (F у машины)' },
  { id: 'repair',  key: '5', name: 'Ремкомплект',            price: 150, desc: '+60 прочности технике (F у машины)' },
];

export class Trader {
  constructor(scene, x, z, opts = {}) {
    this.scene = scene;
    this.name = opts.name || 'ТОРГОВЕЦ «СКЛАД»';
    this.radius = 4.2;
    this.position = new THREE.Vector3(x, getGroundHeight(x, z), z);
    this.group = new THREE.Group();
    this.group.position.copy(this.position);
    scene.add(this.group);
    this._build();
  }

  _build() {
    // --- market stall ---
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5a38, roughness: 0.9 });
    const clothMat = new THREE.MeshStandardMaterial({ color: 0x8a3d33, roughness: 1 });

    const counter = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.0, 1.0), woodMat);
    counter.position.set(0, 0.5, 0);
    counter.castShadow = true; counter.receiveShadow = true;
    this.group.add(counter);
    this.counter = counter;

    [[-1.6, -0.4], [1.6, -0.4], [-1.6, 0.4], [1.6, 0.4]].forEach(([ox, oz]) => {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.6, 0.12), woodMat);
      post.position.set(ox, 1.3, oz);
      post.castShadow = true;
      this.group.add(post);
    });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.1, 1.6), clothMat);
    canopy.position.set(0, 2.65, 0);
    canopy.castShadow = true;
    this.group.add(canopy);

    // goods on the counter
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x3f4a34, roughness: 0.9 });
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.4), boxMat);
      b.position.set(-1.2 + i * 0.8, 1.15, 0);
      b.castShadow = true;
      this.group.add(b);
    }
    const canMat = new THREE.MeshStandardMaterial({ color: 0xb14a2a, roughness: 0.7, metalness: 0.2 });
    for (let i = 0; i < 3; i++) {
      const can = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.48, 0.22), canMat);
      can.position.set(-1.0 + i * 0.55, 0.24, 0.75);
      can.castShadow = true;
      this.group.add(can);
    }

    // --- the trader himself ---
    const npc = new THREE.Group();
    const coatMat = new THREE.MeshStandardMaterial({ color: 0x40506b, roughness: 0.85 });
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.95, 0.36), coatMat);
    torso.position.y = 1.2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), new THREE.MeshStandardMaterial({ color: 0xd0a884 }));
    head.position.y = 1.86;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.12, 10), new THREE.MeshStandardMaterial({ color: 0x2c3242 }));
    cap.position.y = 2.04;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.3), new THREE.MeshStandardMaterial({ color: 0x2f3238 }));
    legs.position.y = 0.5;
    [torso, head, cap, legs].forEach(m => { m.castShadow = true; npc.add(m); });
    npc.position.set(0, 0, 1.0);
    this.group.add(npc);
    this.npc = npc;
    this.head = head;

    // glowing sign so the player can find him at night
    const signMat = new THREE.MeshStandardMaterial({ color: 0xf0d080, emissive: 0xffc860, emissiveIntensity: 1.2 });
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.4, 0.08), signMat);
    sign.position.set(0, 2.35, -0.85);
    this.group.add(sign);
    this.signMat = signMat;

    const lamp = new THREE.PointLight(0xffc880, 1.1, 14, 2);
    lamp.position.set(0, 2.4, 0);
    this.group.add(lamp);
    this.lamp = lamp;
  }

  distanceTo(pos) { return this.position.distanceTo(pos); }
  isNear(pos) { return this.distanceTo(pos) < this.radius; }

  update(dt, t, camPos, dayFactor) {
    // idle bob + look at the player when close
    this.npc.position.y = Math.sin(t * 1.6) * 0.04;
    if (this.isNear(camPos)) {
      const ang = Math.atan2(camPos.x - this.position.x, camPos.z - this.position.z);
      this.npc.rotation.y += (ang - this.npc.rotation.y) * Math.min(1, dt * 3);
    } else {
      this.npc.rotation.y = Math.sin(t * 0.3) * 0.5;
    }
    const night = 1 - dayFactor;
    this.lamp.intensity = 0.35 + night * 1.6;
    this.signMat.emissiveIntensity = 0.6 + night * 1.6 + Math.sin(t * 3) * 0.1;
  }
}

/* ============================================================
   Inventory + purchase logic
   ============================================================ */
export class Economy {
  /**
   * @param {object} deps { player, weapons, log }
   */
  constructor(deps) {
    this.player = deps.player;
    this.weapons = deps.weapons;
    this.log = deps.log || (() => {});
    this.inventory = { fuel: 1, repair: 0 };
    this.open = false;
    this.spent = 0;
  }

  canAfford(item) { return this.player.score >= item.price; }

  /** @returns {{ok: boolean, message: string}} */
  buy(itemId) {
    const item = SHOP_ITEMS.find(i => i.id === itemId);
    if (!item) return { ok: false, message: 'Нет такого товара' };
    if (!this.canAfford(item)) {
      sfx.deny();
      return { ok: false, message: `Не хватает очков: нужно ${item.price}` };
    }

    let message = '';
    switch (item.id) {
      case 'ammo': {
        const a = this.weapons.ammoState, d = this.weapons.def;
        if (a.reserve >= d.reserveMax) { sfx.deny(); return { ok: false, message: 'Боезапас уже полон' }; }
        a.reserve = d.reserveMax;
        message = `Боезапас ${d.name} пополнен`;
        break;
      }
      case 'medkit': {
        if (this.player.hp >= 100) { sfx.deny(); return { ok: false, message: 'Здоровье полное' }; }
        this.player.heal(55);
        message = 'Аптечка использована: +55 HP';
        break;
      }
      case 'grenade': {
        if (this.weapons.grenades >= 6) { sfx.deny(); return { ok: false, message: 'Максимум 6 гранат' }; }
        this.weapons.grenades++;
        message = `Гранаты: ${this.weapons.grenades}`;
        break;
      }
      case 'fuel': {
        this.inventory.fuel++;
        message = `Канистры топлива: ${this.inventory.fuel}`;
        break;
      }
      case 'repair': {
        this.inventory.repair++;
        message = `Ремкомплекты: ${this.inventory.repair}`;
        break;
      }
    }

    this.player.score -= item.price;
    this.spent += item.price;
    sfx.buy();
    this.log(`Куплено: ${item.name} (−${item.price})`);
    return { ok: true, message };
  }

  /** Use a fuel can on a vehicle. */
  useFuel(vehicle) {
    if (!vehicle) return { ok: false, message: 'Рядом нет техники' };
    if (this.inventory.fuel <= 0) { sfx.deny(); return { ok: false, message: 'Нет канистр топлива' }; }
    if (vehicle.fuel >= vehicle.maxFuel - 0.5) { sfx.deny(); return { ok: false, message: 'Бак полон' }; }
    this.inventory.fuel--;
    const added = vehicle.refuel(50);
    return { ok: true, message: `Залито ${Math.round(added)} топлива` };
  }

  /** Use a repair kit on a vehicle. */
  useRepair(vehicle) {
    if (!vehicle) return { ok: false, message: 'Рядом нет техники' };
    if (this.inventory.repair <= 0) { sfx.deny(); return { ok: false, message: 'Нет ремкомплектов' }; }
    if (vehicle.hp >= vehicle.maxHp - 0.5) { sfx.deny(); return { ok: false, message: 'Техника цела' }; }
    this.inventory.repair--;
    const healed = vehicle.repair(60);
    return { ok: true, message: `Восстановлено ${Math.round(healed)} прочности` };
  }
}
