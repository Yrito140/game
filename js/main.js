import * as THREE from 'three';
import { createWorld, WORLD_SIZE } from './world.js';
import { Player } from './player.js';
import { WeaponSystem, WEAPON_DEFS } from './weapons.js';
import { EnemyManager } from './enemies.js';
import { Vehicle } from './vehicle.js';
import { Convoy } from './convoy.js';
import { Trader, Economy, SHOP_ITEMS } from './economy.js';
import { createPostFX } from './postfx.js';
import { BallisticsSystem, CARTRIDGES } from './ballistics.js';
import { SquadManager, COMMANDS } from './squad.js';
import { AirDefenseNetwork } from './airdefense.js';
import { getGroundHeight, TOWN, POND, WATER_LEVEL } from './utils.js';
import { sfx, engineLoop } from './audio.js';

/* ---------------- Renderer / Scene / Camera ---------------- */
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 2000);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

/* ---------------- World ---------------- */
const world = createWorld(scene);
scene.add(camera);

/* ---------------- Post-processing ---------------- */
let postfx = { available: false, enabled: false, render: () => renderer.render(scene, camera), setSize() {}, setNight() {}, setTime() {}, toggle: () => false };
createPostFX(renderer, scene, camera).then((fx) => {
  postfx = fx;
  const el = document.getElementById('fxState');
  if (el) el.textContent = fx.available ? 'POST FX: BLOOM + GRADE (P)' : 'POST FX: недоступен';
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  postfx.setSize(window.innerWidth, window.innerHeight);
});

/* ---------------- Player ---------------- */
const player = new Player(camera, world.colliders, getGroundHeight);
camera.position.set(0, getGroundHeight(0, 0) + player.height, 0);

/* ---------------- Vehicles ---------------- */
const vehicles = [
  new Vehicle(scene, 10, 8, getGroundHeight, { name: 'ВНЕДОРОЖНИК-1', fuel: 70 }),
  new Vehicle(scene, -60, -70, getGroundHeight, { name: 'ВНЕДОРОЖНИК-2', fuel: 45 }),
  new Vehicle(scene, TOWN.x - 8, TOWN.z + 6, getGroundHeight, { name: 'ГОРОДСКОЙ ПИКАП', fuel: 30 }),
];
// теги для баллистики (бронепробиваемость корпуса)
for (const v of vehicles) {
  v.mesh.traverse(o => { if (o.isMesh) { o.userData.vehicleRef = v; o.userData.armorMm = 8; } });
}

/* ---------------- AI convoy ---------------- */
const convoy = new Convoy(scene, world.convoyWaypoints, getGroundHeight, { count: 5, speed: 12, spacing: 12 });

/* ---------------- Enemies ---------------- */
const enemyManager = new EnemyManager(
  scene,
  () => world.colliders.map(c => c.mesh),
  getGroundHeight,
  { coverPoints: world.coverPoints, colliders: world.colliders }
);
enemyManager.spawnGroup([[22, 24], [-20, 16], [-16, -20], [28, -14]], 0);
enemyManager.spawnGroup([[4, 42], [-38, -4], [50, -50], [-55, 40]], 1);
enemyManager.spawnSquad(TOWN.x - 6, TOWN.z - 20, 5, 2);
enemyManager.spawnSquad(POND.x + 30, POND.z - 12, 4, 3);

/* ---------------- UI refs ---------------- */
const blocker = document.getElementById('blocker');
const deathScreen = document.getElementById('deathScreen');
const finalScoreEl = document.getElementById('finalScore');
const healthFill = document.getElementById('healthFill');
const staminaFill = document.getElementById('staminaFill');
const ammoEl = document.getElementById('ammo');
const weaponNameEl = document.getElementById('weaponName');
const grenadeCountEl = document.getElementById('grenadeCount');
const scoreEl = document.getElementById('score');
const killfeedEl = document.getElementById('killfeed');
const hitmarkerEl = document.getElementById('hitmarker');
const vehiclePromptEl = document.getElementById('vehiclePrompt');
const minimapCanvas = document.getElementById('minimap');
const mmCtx = minimapCanvas.getContext('2d');
const statusEl = document.getElementById('status');
const vehicleHudEl = document.getElementById('vehicleHud');
const fuelFill = document.getElementById('fuelFill');
const hullFill = document.getElementById('hullFill');
const vehicleNameEl = document.getElementById('vehicleName');
const invEl = document.getElementById('inventory');
const shopEl = document.getElementById('shop');
const shopListEl = document.getElementById('shopList');
const shopMsgEl = document.getElementById('shopMsg');
const shopScoreEl = document.getElementById('shopScore');
const aiStatsEl = document.getElementById('aiStats');
const toastEl = document.getElementById('toast');
const squadPanelEl = document.getElementById('squadPanel');
const radioLogEl = document.getElementById('radioLog');
const radioMenuEl = document.getElementById('radioMenu');
const radioListEl = document.getElementById('radioList');
const airPanelEl = document.getElementById('airPanel');
const lockEl = document.getElementById('lockIndicator');
const ballPanelEl = document.getElementById('ballPanel');

function logKill(text) {
  const div = document.createElement('div');
  div.textContent = text;
  killfeedEl.prepend(div);
  while (killfeedEl.children.length > 7) killfeedEl.lastChild.remove();
  setTimeout(() => div.remove(), 4000);
}
function addScore(pts) {
  player.score += pts;
  scoreEl.textContent = player.score;
}
function flashHitmarker(headshot) {
  hitmarkerEl.classList.remove('show');
  hitmarkerEl.style.filter = headshot ? 'drop-shadow(0 0 6px #ff4)' : 'none';
  void hitmarkerEl.offsetWidth;
  hitmarkerEl.classList.add('show');
}
function flashDamage() {
  document.body.style.boxShadow = 'inset 0 0 120px 20px rgba(200,20,20,0.5)';
  setTimeout(() => { document.body.style.boxShadow = 'none'; }, 150);
}
let toastTimer = null;
function toast(text) {
  toastEl.textContent = text;
  toastEl.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 1800);
}

/** радиоэфир: реплики бойцов, ПВО и штаба */
function radioLine(line) {
  const div = document.createElement('div');
  div.className = 'radio-line';
  div.innerHTML = `<b style="color:${line.color || '#9fd0f5'}">${line.who}:</b> ${line.text}`;
  radioLogEl.prepend(div);
  while (radioLogEl.children.length > 9) radioLogEl.lastChild.remove();
  setTimeout(() => { div.style.opacity = '0'; }, 8000);
  setTimeout(() => div.remove(), 9200);
  sfx.radio && sfx.radio();
}

/* ---------------- Explosions ---------------- */
const fxTickers = [];
function spawnExplosionFx(pos) {
  const light = new THREE.PointLight(0xffaa44, 26, 34, 2);
  light.position.copy(pos);
  scene.add(light);
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(1.1, 12, 12),
    new THREE.MeshBasicMaterial({ color: 0xffc070, transparent: true, opacity: 0.95 })
  );
  ball.position.copy(pos);
  scene.add(ball);
  let life = 0.45;
  fxTickers.push((dt) => {
    life -= dt;
    light.intensity = Math.max(0, 26 * (life / 0.45));
    ball.scale.setScalar(1 + (1 - life / 0.45) * 3.2);
    ball.material.opacity = Math.max(0, life / 0.45) * 0.9;
    if (life <= 0) {
      scene.remove(light); scene.remove(ball);
      ball.geometry.dispose(); ball.material.dispose();
      return false;
    }
    return true;
  });
}

function handleExplosion(pos, radius = 7, damage = 90) {
  spawnExplosionFx(pos);
  enemyManager.killByExplosion(pos, radius, damage);
  squad.damageByExplosion(pos, radius * 0.9, damage * 0.8);
  airDefense.damageByExplosion(pos, radius * 1.2, damage);
  convoy.damageByExplosion(pos, radius * 1.3, damage * 1.6, (unit) => {
    handleExplosionSecondary(unit.mesh.position.clone());
  });
  for (const v of vehicles) {
    const d = v.mesh.position.distanceTo(pos);
    if (d < radius * 1.3) v.damage(damage * 0.9 * (1 - d / (radius * 1.3)), () => logKill('Техника уничтожена'));
  }
  const dp = camera.position.distanceTo(pos);
  if (dp < radius) {
    player.takeDamage(damage * 0.7 * (1 - dp / radius));
    flashDamage();
  }
}
let secondaryLock = false;
function handleExplosionSecondary(pos) {
  if (secondaryLock) return;
  secondaryLock = true;
  setTimeout(() => {
    secondaryLock = false;
    spawnExplosionFx(pos);
    enemyManager.killByExplosion(pos, 8, 70);
    const dp = camera.position.distanceTo(pos);
    if (dp < 9) { player.takeDamage(50 * (1 - dp / 9)); flashDamage(); }
    sfx.explosion();
  }, 450);
}

/* ============================================================
   РЕАЛЬНАЯ БАЛЛИСТИКА
   ============================================================ */
const windVec = new THREE.Vector3();
const ballistics = new BallisticsSystem(scene, {
  getGroundHeight,
  colliderMeshes: () => world.colliders.map(c => c.mesh),
  targetMeshes: () => [
    ...enemyManager.getAliveMeshes(),
    ...squad.getHitMeshes(),
    ...convoy.getHitMeshes(),
    ...airDefense.getHitMeshes(),
    ...vehicles.flatMap(v => v.mesh.children.filter(o => o.isMesh)),
  ],
  getWind: () => windVec,
  playerProvider: () => (player.alive && !player.inVehicle
    ? { position: camera.position, radius: 0.45, alive: true }
    : null),
  onPlayerHit: ({ damage }) => { player.takeDamage(damage); flashDamage(); },
  onTargetHit: (info) => {
    const ud = info.userData || {};
    if (ud.enemyRef) {
      enemyManager.damage(ud.enemyRef, info.damage, info.point);
      if (info.isPlayerShot) { flashHitmarker(info.headshot); sfx.hitmarker(); }
      else if (info.owner && info.owner.callsign) squad.notifyEnemyKilled(info.owner);
    } else if (ud.allyRef) {
      squad.damage(ud.allyRef, info.damage, info.point);
      if (info.isPlayerShot) toast('Свои! Прекратить огонь!');
    } else if (ud.convoyRef) {
      convoy.damage(ud.convoyRef, info.damage, (u) => handleExplosionSecondary(u.mesh.position.clone()));
      if (info.isPlayerShot) { flashHitmarker(false); sfx.metalHit(); }
    } else if (ud.vehicleRef) {
      ud.vehicleRef.damage(info.damage * 0.6, () => logKill('Техника сожжена'));
    } else if (ud.samRef) {
      ud.samRef.damage(info.damage, airDefense);
      if (info.isPlayerShot) { flashHitmarker(false); sfx.metalHit(); }
    } else if (ud.aircraftRef) {
      ud.aircraftRef.damage(info.damage * 0.9, airDefense);
      if (info.isPlayerShot) { flashHitmarker(false); sfx.metalHit(); }
    }
  },
});
enemyManager.ballistics = ballistics;

/* ============================================================
   ОТРЯД ИГРОКА (игрок — командир)
   ============================================================ */
const squad = new SquadManager(scene, {
  getGroundHeight,
  colliders: world.colliders,
  colliderMeshes: () => world.colliders.map(c => c.mesh),
  coverPoints: world.coverPoints,
  houses: world.houses,
  ballistics,
  enemyManager,
  onRadio: (line) => radioLine(line),
  onKillfeed: (text) => logKill(text),
});
squad.spawn(8, 0, 8);

/* ============================================================
   СЕТЬ ПВО и воздушная обстановка
   ============================================================ */
const airDefense = new AirDefenseNetwork(scene, {
  getGroundHeight,
  ballistics,
  onRadio: (line) => radioLine(line),
  onKillfeed: (text) => logKill(text),
  onScore: (pts) => addScore(pts),
  onExplosion: (pos, radius, dmg) => handleExplosion(pos, radius, dmg),
});

// свои: мобильный ЗРК на базе + корабельный ЗАК на водоёме
airDefense.addSite('mobile', 26, -6, 'blue', 'ЗРК «Бастион»');
airDefense.addSite('ciws', POND.x + 6, POND.z + 4, 'blue', 'ЗАК «Фаланг»');
// противник: ПЗРК в городе + дальнобойный комплекс на окраине
airDefense.addSite('manpads', TOWN.x + 18, TOWN.z + 22, 'red', 'ПЗРК противника');
airDefense.addSite('longRange', -140, -140, 'red', 'Дальний ЗРК противника');

// воздушная война идёт сама по себе
airDefense.addAircraft({ x: 120, z: 40, alt: 78, faction: 'red', kind: 'jet', name: 'Штурмовик противника', orbitX: 20, orbitZ: 0, orbitRadius: 130 });
airDefense.addAircraft({ x: -150, z: 60, alt: 44, faction: 'red', kind: 'heli', name: 'Вертолёт противника', orbitX: -110, orbitZ: 90, orbitRadius: 70 });
airDefense.addAircraft({ x: -60, z: -150, alt: 88, faction: 'blue', kind: 'jet', name: 'Наш штурмовик', orbitX: 0, orbitZ: -60, orbitRadius: 150 });

/* ---------------- Weapons ---------------- */
const weapons = new WeaponSystem(camera, scene, ballistics);
weapons.onHitmarker = (headshot) => flashHitmarker(headshot);
weapons.onShotFired = (impactPos) => enemyManager.suppress(impactPos, 7, 30);

let manpadsSelected = false;
function selectManpads(on) {
  manpadsSelected = on;
  weapons.setViewVisible(!on);
}

/* ---------------- Trader / economy ---------------- */
const trader = new Trader(scene, TOWN.x + 1.5, TOWN.z + 1.5);
const economy = new Economy({ player, weapons, log: (text) => logKill(text) });

/* ---------------- Wiring ---------------- */
enemyManager.onKillfeed = (text) => logKill(text);
enemyManager.onScore = (pts) => addScore(pts);
enemyManager.onDamagePlayer = (dmg) => { player.takeDamage(dmg); flashDamage(); };
enemyManager.onExplosion = (pos, radius, dmg) => handleExplosion(pos, radius, dmg);
enemyManager.onSquadAlert = () => { statusEl.classList.add('alarm'); setTimeout(() => statusEl.classList.remove('alarm'), 2500); };

convoy.onKillfeed = (text) => logKill(text);
convoy.onScore = (pts) => addScore(pts);

/* ---------------- Pointer lock / menu ---------------- */
blocker.addEventListener('click', () => {
  if (!player.alive) return;
  renderer.domElement.requestPointerLock();
});
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  blocker.style.display = locked ? 'none' : 'flex';
  if (!locked) engineLoop.stop();
});

/* ---------------- Shop UI ---------------- */
function renderShop() {
  shopScoreEl.textContent = player.score;
  shopListEl.innerHTML = '';
  for (const item of SHOP_ITEMS) {
    const row = document.createElement('div');
    row.className = 'shop-row' + (player.score >= item.price ? '' : ' poor');
    row.innerHTML =
      `<span class="k">${item.key}</span>` +
      `<span class="n">${item.name}<em>${item.desc}</em></span>` +
      `<span class="p">${item.price}</span>`;
    shopListEl.appendChild(row);
  }
}
function openShop() {
  economy.open = true;
  player.inputEnabled = false;
  player.clearMovement();
  shopEl.style.display = 'block';
  shopMsgEl.textContent = 'Клавиши 1–5 — купить, F — закрыть';
  renderShop();
}
function closeShop() {
  economy.open = false;
  player.inputEnabled = true;
  shopEl.style.display = 'none';
}

/* ============================================================
   РАДИОМЕНЮ КОМАНД ОТРЯДУ (Q)
   ============================================================ */
let radioOpen = false;
function buildRadioMenu() {
  radioListEl.innerHTML = '';
  for (const cmd of COMMANDS) {
    const row = document.createElement('div');
    row.className = 'radio-row';
    row.innerHTML = `<span class="k">${cmd.key}</span><span class="n">${cmd.label}</span>`;
    radioListEl.appendChild(row);
  }
}
buildRadioMenu();

function openRadio() {
  radioOpen = true;
  radioMenuEl.style.display = 'block';
  player.clearMovement();
}
function closeRadio() {
  radioOpen = false;
  radioMenuEl.style.display = 'none';
}

/** Целеуказание по прицелу: точка, противник, дом, техника. */
const designateRay = new THREE.Raycaster();
function designate() {
  designateRay.setFromCamera(new THREE.Vector2(0, 0), camera);
  const enemyHits = designateRay.intersectObjects(enemyManager.getAliveMeshes(), false);
  const worldHits = designateRay.intersectObjects(world.colliders.map(c => c.mesh), false);
  let aimPoint = null, enemy = null;
  if (enemyHits.length) {
    enemy = enemyHits[0].object.userData.enemyRef;
    aimPoint = enemyHits[0].point.clone();
  }
  if (!aimPoint && worldHits.length) aimPoint = worldHits[0].point.clone();
  if (!aimPoint) {
    // проекция луча на землю
    const p = camera.position.clone();
    const d = designateRay.ray.direction.clone();
    for (let s = 2; s < 260; s += 2) {
      const q = p.clone().addScaledVector(d, s);
      if (q.y <= getGroundHeight(q.x, q.z) + 0.2) { aimPoint = q; break; }
    }
    if (!aimPoint) aimPoint = p.clone().addScaledVector(d, 60);
  }
  // ближайший дом к точке прицеливания
  let house = null, hd = 18;
  for (const h of world.houses) {
    const d = h.center.distanceTo(aimPoint);
    if (d < hd) { hd = d; house = h; }
  }
  // техника для погрузки
  let vehicle = player.inVehicle, vd = 40;
  if (!vehicle) {
    for (const v of vehicles) {
      if (v.destroyed) continue;
      const d = v.mesh.position.distanceTo(camera.position);
      if (d < vd) { vd = d; vehicle = v; }
    }
  }
  return { playerPos: camera.position.clone(), aimPoint, enemy, house, vehicle };
}

function issueSquadOrder(id) {
  const ctx = designate();
  const res = squad.issueOrder(id, ctx);
  toast(res.message);
}

/* ---------------- Input ---------------- */
let mouseDown = false;
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  if (document.pointerLockElement !== renderer.domElement) return;
  if (economy.open || radioOpen || !player.alive) return;
  mouseDown = true;
  if (manpadsSelected) {
    const r = airDefense.manpads.fire(camera);
    toast(r.message);
  } else {
    weapons.shoot(player.alive, {
      moving: !!(player.move.f || player.move.b || player.move.l || player.move.r),
      crouching: player.crouching,
      inVehicle: !!player.inVehicle,
    });
  }
});
window.addEventListener('mouseup', (e) => { if (e.button === 0) mouseDown = false; });

let nearestVehicle = null;

window.addEventListener('keydown', (e) => {
  if (document.pointerLockElement !== renderer.domElement) return;

  // ---- магазин ----
  if (economy.open) {
    const item = SHOP_ITEMS.find(i => i.key === e.key);
    if (item) {
      const res = economy.buy(item.id);
      shopMsgEl.textContent = res.message;
      shopMsgEl.style.color = res.ok ? '#8fd39a' : '#e08080';
      scoreEl.textContent = player.score;
      renderShop();
      return;
    }
    if (e.code === 'KeyF' || e.code === 'Escape') closeShop();
    return;
  }

  // ---- радиоменю отряда ----
  if (radioOpen) {
    const cmd = COMMANDS.find(c => c.key === e.key);
    if (cmd) {
      issueSquadOrder(cmd.id);
      closeRadio();
      return;
    }
    if (e.code === 'KeyQ' || e.code === 'Escape') closeRadio();
    return;
  }

  switch (e.code) {
    case 'KeyQ': openRadio(); break;
    case 'KeyR': weapons.reload(); break;
    case 'Digit1': selectManpads(false); weapons.switchWeapon('rifle'); break;
    case 'Digit2': selectManpads(false); weapons.switchWeapon('pistol'); break;
    case 'Digit3': selectManpads(false); weapons.switchWeapon('dmr'); break;
    case 'Digit4': selectManpads(true); toast('ПЗРК: наведите на воздушную цель для захвата'); break;
    case 'KeyG': weapons.throwGrenade(); break;
    case 'KeyE': tryToggleVehicle(); break;
    case 'KeyV': camDist = camDist > 3 ? 0 : 7.2; break;
    case 'KeyP': {
      const on = postfx.toggle();
      toast(postfx.available ? ('Постобработка: ' + (on ? 'ВКЛ' : 'ВЫКЛ')) : 'Постобработка недоступна');
      break;
    }
    case 'KeyF': {
      if (trader.isNear(camera.position) && !player.inVehicle) { openShop(); break; }
      const target = player.inVehicle || nearestVehicle;
      if (!target) { toast('Рядом нет техники или торговца'); break; }
      const needsFuel = target.fuelPct < 0.99;
      const needsRepair = target.hpPct < 0.99;
      let res;
      if (needsRepair && (economy.inventory.repair > 0) && (!needsFuel || target.hpPct < target.fuelPct)) {
        res = economy.useRepair(target);
      } else if (needsFuel) {
        res = economy.useFuel(target);
      } else {
        res = { ok: false, message: 'Техника в порядке' };
      }
      toast(res.message);
      break;
    }
  }
});

let camDist = 7.2;   // 0 — вид из кабины (клавиша V)

function tryToggleVehicle() {
  if (player.inVehicle) {
    const v = player.inVehicle;
    v.exit();
    const exitPos = v.mesh.position.clone();
    exitPos.x += 2.6;
    exitPos.y = getGroundHeight(exitPos.x, exitPos.z) + player.height;
    camera.position.copy(exitPos);
    player.inVehicle = null;
    return;
  }
  if (nearestVehicle) {
    if (nearestVehicle.destroyed) { toast('Техника сожжена — нужен ремкомплект (F)'); return; }
    if (nearestVehicle.enter()) {
      player.inVehicle = nearestVehicle;
      if (nearestVehicle.fuel <= 0) toast('Бак пуст! Нужна канистра (F)');
    }
  }
}

/* ---------------- Death / respawn ---------------- */
document.getElementById('respawnBtn').addEventListener('click', () => {
  const spawn = new THREE.Vector3(0, getGroundHeight(0, 0) + player.height, 0);
  player.respawn(spawn);
  weapons.ammo.rifle.mag = 30; weapons.ammo.rifle.reserve = 120;
  weapons.ammo.pistol.mag = 12; weapons.ammo.pistol.reserve = 48;
  weapons.ammo.dmr.mag = 10; weapons.ammo.dmr.reserve = 40;
  weapons.grenades = 3;
  airDefense.manpads.ammo = airDefense.manpads.maxAmmo;
  closeShop();
  closeRadio();
  deathScreen.style.display = 'none';
  blocker.style.display = 'flex';
});

const origPlayerDie = player.die.bind(player);
player.die = function () {
  origPlayerDie();
  closeShop();
  closeRadio();
  engineLoop.stop();
  finalScoreEl.textContent = 'СЧЁТ: ' + player.score;
  deathScreen.style.display = 'flex';
};

/* ---------------- Pickups ---------------- */
function updatePickupPickups() {
  for (const p of world.pickups) {
    if (p.taken) continue;
    const d = p.mesh.position.distanceTo(camera.position);
    if (d < 1.8) {
      p.taken = true;
      p.mesh.visible = false;
      sfx.pickup();
      if (p.type === 'medkit') { player.heal(40); logKill('Аптечка подобрана'); }
      else if (p.type === 'fuel') { economy.inventory.fuel++; logKill('Канистра топлива подобрана'); }
      else { weapons.addAmmo(); logKill('Патроны подобраны'); }
      setTimeout(() => { p.taken = false; p.mesh.visible = true; }, 25000);
    }
  }
}

/* ---------------- Zone name ---------------- */
function currentZone() {
  const p = camera.position;
  if (Math.max(Math.abs(p.x - TOWN.x), Math.abs(p.z - TOWN.z)) < TOWN.halfSize) {
    for (const h of world.houses) if (h.isInside(p)) return 'Мини-город — интерьер';
    return 'Мини-город';
  }
  if (Math.hypot(p.x - POND.x, p.z - POND.z) < POND.radius + 8) return player.inWater ? 'Водоём — в воде' : 'Берег водоёма';
  if (Math.hypot(p.x, p.z) < 60) return 'База';
  return 'Окраина';
}

/* ---------------- Minimap ---------------- */
function drawMinimap() {
  const size = minimapCanvas.width;
  mmCtx.clearRect(0, 0, size, size);
  mmCtx.fillStyle = '#0e1214';
  mmCtx.fillRect(0, 0, size, size);
  const scale = size / WORLD_SIZE;
  const cx = size / 2, cz = size / 2;

  mmCtx.fillStyle = '#1b4a63';
  mmCtx.beginPath();
  mmCtx.arc(cx + POND.x * scale, cz + POND.z * scale, POND.radius * scale, 0, Math.PI * 2);
  mmCtx.fill();

  mmCtx.strokeStyle = '#5a5348';
  mmCtx.strokeRect(cx + (TOWN.x - TOWN.halfSize) * scale, cz + (TOWN.z - TOWN.halfSize) * scale,
    TOWN.halfSize * 2 * scale, TOWN.halfSize * 2 * scale);
  mmCtx.fillStyle = '#39352f';
  for (const h of world.houses) {
    mmCtx.fillRect(cx + h.center.x * scale - 2, cz + h.center.z * scale - 2, 4, 4);
  }

  mmCtx.strokeStyle = '#4a443a';
  mmCtx.beginPath();
  world.convoyWaypoints.forEach((w, i) => {
    const x = cx + w.x * scale, y = cz + w.z * scale;
    i === 0 ? mmCtx.moveTo(x, y) : mmCtx.lineTo(x, y);
  });
  mmCtx.closePath();
  mmCtx.stroke();

  // ПВО и воздушные цели
  for (const pt of airDefense.minimapPoints()) {
    mmCtx.fillStyle = pt.color;
    mmCtx.beginPath(); mmCtx.arc(cx + pt.x * scale, cz + pt.z * scale, pt.size, 0, Math.PI * 2); mmCtx.fill();
  }

  // противники
  for (const en of enemyManager.enemies) {
    if (!en.alive) continue;
    const x = cx + en.mesh.position.x * scale;
    const y = cz + en.mesh.position.z * scale;
    mmCtx.fillStyle = en.state === 'panic' ? '#c04070'
      : en.state === 'cover' ? '#4a9ad4'
      : en.state === 'alert' ? '#e23b3b' : '#d9a53c';
    mmCtx.beginPath(); mmCtx.arc(x, y, 2.4, 0, Math.PI * 2); mmCtx.fill();
  }

  // отряд игрока
  for (const m of squad.members) {
    if (!m.alive) continue;
    mmCtx.fillStyle = m.role === 'medic' ? '#7ee0b0' : (m.role === 'mg' ? '#c8e070' : '#4fe08a');
    mmCtx.beginPath();
    mmCtx.arc(cx + m.mesh.position.x * scale, cz + m.mesh.position.z * scale, 2.2, 0, Math.PI * 2);
    mmCtx.fill();
  }

  for (const u of convoy.minimapPoints()) {
    mmCtx.fillStyle = u.alive ? '#9ad06a' : '#6a4030';
    mmCtx.fillRect(cx + u.x * scale - 2, cz + u.z * scale - 2, 4.5, 4.5);
  }

  for (const v of vehicles) {
    mmCtx.fillStyle = v.destroyed ? '#7a4a3a' : '#5ba0d0';
    mmCtx.beginPath();
    mmCtx.arc(cx + v.mesh.position.x * scale, cz + v.mesh.position.z * scale, 2.6, 0, Math.PI * 2);
    mmCtx.fill();
  }

  mmCtx.fillStyle = '#f0c25a';
  mmCtx.beginPath();
  mmCtx.arc(cx + trader.position.x * scale, cz + trader.position.z * scale, 3, 0, Math.PI * 2);
  mmCtx.fill();

  const px = cx + camera.position.x * scale;
  const py = cz + camera.position.z * scale;
  mmCtx.save();
  mmCtx.translate(px, py);
  mmCtx.rotate(-player.yaw);
  mmCtx.fillStyle = '#4fae5c';
  mmCtx.beginPath();
  mmCtx.moveTo(0, -5); mmCtx.lineTo(3.5, 4); mmCtx.lineTo(-3.5, 4);
  mmCtx.closePath(); mmCtx.fill();
  mmCtx.restore();
}

/* ---------------- HUD sync ---------------- */
function updateHud() {
  healthFill.style.width = player.hp + '%';
  staminaFill.style.width = player.stamina + '%';

  if (manpadsSelected) {
    const mp = airDefense.manpads;
    ammoEl.innerHTML = mp.ammo + '<span>/ракет</span>';
    weaponNameEl.textContent = 'ПЗРК «ИГЛА»' + (mp.reloadLeft > 0 ? ' — перезарядка…' : '');
  } else {
    const a = weapons.ammoState;
    ammoEl.innerHTML = a.mag + '<span>/' + a.reserve + '</span>';
    weaponNameEl.textContent = weapons.def.name + (weapons.reloading ? ' — перезарядка…' : '');
  }
  grenadeCountEl.textContent = weapons.grenades;
  scoreEl.textContent = player.score;
  statusEl.textContent = 'Зона: ' + currentZone();

  invEl.innerHTML =
    `КАНИСТРЫ <b>${economy.inventory.fuel}</b> &nbsp; РЕМКОМПЛЕКТЫ <b>${economy.inventory.repair}</b>`;

  const st = enemyManager.stats();
  aiStatsEl.innerHTML =
    `ПРОТИВНИКИ <b>${st.alive}</b> &nbsp; АТАКА <b>${st.alerted}</b> &nbsp; УКРЫТИЕ <b>${st.inCover}</b> &nbsp; ПАНИКА <b>${st.panicked}</b>`;

  // отряд
  const sq = squad.stats();
  const cmd = COMMANDS.find(c => c.id === sq.order);
  squadPanelEl.innerHTML =
    `<div class="ttl">ОТРЯД «ГРОЗА» &nbsp;<b>${sq.alive}/${sq.total}</b></div>` +
    `<div>Приказ: <b>${cmd ? cmd.label : sq.order}</b> &nbsp; (Q — рация)</div>` +
    `<div>В бою <b>${sq.engaging}</b> · Ранены <b>${sq.wounded}</b> · В технике <b>${sq.mounted}</b> · Поражений <b>${sq.kills}</b></div>`;

  // панель ПВО
  airPanelEl.innerHTML = '<div class="ttl">ВОЗДУШНАЯ ОБСТАНОВКА</div>' +
    airDefense.hudLines().map(l => `<div>${l}</div>`).join('');

  // баллистика
  const bs = ballistics.stats;
  const w = windVec;
  ballPanelEl.innerHTML =
    `ПУЛЬ В ПОЛЁТЕ <b>${ballistics.bullets.length}</b> · ВЫСТРЕЛОВ <b>${bs.fired}</b> · ПОПАДАНИЙ <b>${bs.hits}</b>` +
    ` · ПРОБИТИЙ <b>${bs.penetrations}</b> · РИКОШЕТОВ <b>${bs.ricochets}</b>` +
    ` · ВЕТЕР <b>${Math.hypot(w.x, w.z).toFixed(1)} м/с</b>`;

  // захват ПЗРК
  const mp = airDefense.manpads;
  if (manpadsSelected && mp.lockTarget) {
    const pct = Math.round((mp.lockProgress / mp.lockTime) * 100);
    lockEl.style.display = 'block';
    lockEl.className = mp.locked ? 'locked' : '';
    lockEl.textContent = mp.locked
      ? `ЗАХВАТ: ${mp.lockTarget.name} — ПУСК (ЛКМ)`
      : `Захват цели… ${pct}%`;
  } else if (manpadsSelected) {
    lockEl.style.display = 'block';
    lockEl.className = '';
    lockEl.textContent = mp.reloadLeft > 0 ? 'ПЗРК: перезарядка…' : 'ПЗРК: целей в секторе нет';
  } else {
    lockEl.style.display = 'none';
  }

  // техника
  nearestVehicle = null;
  if (player.inVehicle) {
    const v = player.inVehicle;
    vehiclePromptEl.textContent = 'E — выйти · F — топливо/ремонт · V — вид · мышь — обзор';
    vehiclePromptEl.style.display = 'block';
    vehicleHudEl.style.display = 'block';
    vehicleNameEl.textContent = v.name + (v.fuel <= 0 ? ' — НЕТ ТОПЛИВА' : '');
    fuelFill.style.width = (v.fuelPct * 100) + '%';
    hullFill.style.width = (v.hpPct * 100) + '%';
  } else {
    let bestDist = 4.5;
    for (const v of vehicles) {
      const d = v.distanceTo(camera.position);
      if (d < bestDist) { bestDist = d; nearestVehicle = v; }
    }
    if (trader.isNear(camera.position)) {
      vehiclePromptEl.textContent = 'F — торговец «СКЛАД»';
      vehiclePromptEl.style.display = 'block';
    } else if (nearestVehicle) {
      vehiclePromptEl.textContent = nearestVehicle.destroyed
        ? 'F — починить технику (ремкомплект)'
        : 'E — сесть в машину · F — топливо/ремонт';
      vehiclePromptEl.style.display = 'block';
    } else {
      vehiclePromptEl.style.display = 'none';
    }
    if (nearestVehicle) {
      vehicleHudEl.style.display = 'block';
      vehicleNameEl.textContent = nearestVehicle.name + (nearestVehicle.destroyed ? ' — СОЖЖЕНА' : '');
      fuelFill.style.width = (nearestVehicle.fuelPct * 100) + '%';
      hullFill.style.width = (nearestVehicle.hpPct * 100) + '%';
    } else {
      vehicleHudEl.style.display = 'none';
    }
  }
}

/* ---------------- Main loop ---------------- */
const clock = new THREE.Clock();
let airCallTimer = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  const dayFactor = world.updateDayNight(t);
  world.updatePickups(t);
  const gust = world.updateWind(dt, t);
  world.updateWater(t, camera.position, dayFactor);

  // ветер для баллистики (м/с): направление и сила берутся из мира
  const wd = world.windUniforms.uWindDir.value;
  const wStrength = world.windUniforms.uWindStrength.value * 5.5 + gust * 3.5;
  windVec.set(wd.x * wStrength, 0, wd.y * wStrength);

  postfx.setNight(1 - dayFactor);
  postfx.setTime(t);

  // отдача оружия влияет на углы обзора (и пешком, и в машине)
  player.applyRecoil(weapons.consumeRecoil());

  if (player.inVehicle) {
    player.inVehicle.update(dt, player.move, camera, WORLD_SIZE / 2 - 4, {
      colliders: world.colliders,
      look: { yaw: player.yaw, pitch: player.pitch, firstPerson: camDist < 3 },
      camDist,
      onCrash: (impact) => { player.takeDamage(impact * 0.7); flashDamage(); },
      onDestroyed: () => {
        logKill('Техника сожжена');
        player.takeDamage(35);
        const v = player.inVehicle;
        v.exit();
        player.inVehicle = null;
      },
    });
  } else {
    player.update(dt, WORLD_SIZE);
  }

  for (const v of vehicles) v.updateAmbient(dt, dayFactor);
  convoy.update(dt, dayFactor, camera.position);
  trader.update(dt, t, camera.position, dayFactor);

  enemyManager.update(dt, t, camera, player.alive && !player.inVehicle && !economy.open);
  squad.update(dt, t, camera.position, player.inVehicle);
  airDefense.update(dt, t, camera);
  ballistics.update(dt);
  weapons.update(dt, getGroundHeight, (pos) => handleExplosion(pos, 7, 95));

  // отряд замечает воздушные цели противника
  airCallTimer -= dt;
  if (airCallTimer <= 0) {
    airCallTimer = 9;
    const hostile = airDefense.aircraft.find(a => a.alive && a.faction === 'red'
      && a.position.distanceTo(camera.position) < 160);
    if (hostile) squad.notifyAirContact();
  }

  if (mouseDown && !manpadsSelected && weapons.def.auto && !economy.open && !radioOpen) {
    weapons.shoot(player.alive, {
      moving: !!(player.move.f || player.move.b || player.move.l || player.move.r),
      crouching: player.crouching,
      inVehicle: !!player.inVehicle,
    });
  }

  for (let i = fxTickers.length - 1; i >= 0; i--) {
    if (!fxTickers[i](dt)) fxTickers.splice(i, 1);
  }

  updatePickupPickups();
  updateHud();
  drawMinimap();

  postfx.render(dt);
}
animate();
