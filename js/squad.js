import * as THREE from 'three';
import { sfx } from './audio.js';
import { BallisticsSystem } from './ballistics.js';

/* ============================================================
   ОТРЯД ИГРОКА (игрок — командир)
   — 4–12 бойцов с позывными, моралью и боезапасом
   — 12 команд по рации (колесо Q)
   — радиообмен МЕЖДУ ИИ: доклады, ответы, подтверждения,
     взаимные запросы прикрытия, доклады о потерях и победах
   — стрельба идёт реальными пулями через BallisticsSystem
   ============================================================ */

export const CALLSIGNS = ['Первый', 'Второй', 'Третий', 'Четвёртый', 'Пятый', 'Шестой', 'Седьмой', 'Восьмой', 'Девятый', 'Десятый', 'Одиннадцатый', 'Двенадцатый'];

/** 12 команд колеса рации */
export const COMMANDS = [
  { id: 'follow',   key: '1', label: 'Следовать за мной',   radio: 'Всем — следовать за мной, держать строй.' },
  { id: 'spread',   key: '2', label: 'Рассредоточиться',    radio: 'Рассредоточиться! Интервал десять метров.' },
  { id: 'positions',key: '3', label: 'Занять позиции',     radio: 'Занять позиции, укрытия впереди.' },
  { id: 'attack',   key: '4', label: 'Атаковать цель',     radio: 'Атаковать цель! Вперёд!' },
  { id: 'suppress', key: '5', label: 'Подавлять противника', radio: 'Подавляйте огнём! Не давать им голову поднять!' },
  { id: 'cover',    key: '6', label: 'Прикрывать меня',    radio: 'Прикройте меня!' },
  { id: 'clear',    key: '7', label: 'Зачистить здание',    radio: 'Зачистить здание! Заходим по двое.' },
  { id: 'mount',    key: '8', label: 'Сесть в транспорт',    radio: 'Всем в транспорт!' },
  { id: 'dismount', key: '9', label: 'Покинуть транспорт',  radio: 'Покинуть транспорт! Высадка!' },
  { id: 'heal',     key: '0', label: 'Лечить союзника',     radio: 'Медик — к раненому!' },
  { id: 'hold',     key: '-', label: 'Удерживать позицию',  radio: 'Удерживать позицию! Ни шагу назад.' },
  { id: 'retreat',  key: '=', label: 'Отступать',            radio: 'Отступаем! Отход к базе, прикрывать друг друга.' },
];

/* ============================================================
   Радиообмен: очередь реплик с паузами, чтобы бойцы
   не говорили одновременно, и цепочки ответов ИИ↔ИИ.
   ============================================================ */
export class Radio {
  constructor(onLine) {
    this.queue = [];
    this.onLine = onLine || (() => {});
    this.cooldown = 0;
    this.history = [];
  }
  /** @param {object} line { who, text, priority, delay, color } */
  say(line) {
    const item = {
      who: line.who || 'Командир',
      text: line.text,
      priority: line.priority ?? 1,
      delay: line.delay ?? 0,
      color: line.color || null,
    };
    // критичные доклады (ранение, контакт) лезут в начало очереди
    if (item.priority >= 3) this.queue.unshift(item);
    else this.queue.push(item);
    if (this.queue.length > 14) this.queue.length = 14;
  }
  update(dt) {
    this.cooldown -= dt;
    if (this.cooldown > 0 || !this.queue.length) return;
    const item = this.queue.shift();
    if (item.delay > 0) { item.delay = 0; this.queue.unshift(item); this.cooldown = 0.25; return; }
    this.onLine(item);
    this.history.push(item);
    if (this.history.length > 40) this.history.shift();
    this.cooldown = 0.85 + Math.min(0.9, item.text.length * 0.014);
  }
}

/* ============================================================ */

export class SquadManager {
  /**
   * @param {THREE.Scene} scene
   * @param {object} deps
   *   getGroundHeight, colliders, colliderMeshes(), coverPoints, houses,
   *   ballistics (BallisticsSystem), enemyManager, onRadio(line), onKillfeed(text)
   */
  constructor(scene, deps) {
    this.scene = scene;
    this.getGroundHeight = deps.getGroundHeight;
    this.colliders = deps.colliders || [];
    this.colliderMeshes = deps.colliderMeshes || (() => []);
    this.coverPoints = deps.coverPoints || [];
    this.houses = deps.houses || [];
    this.ballistics = deps.ballistics;
    this.enemyManager = deps.enemyManager;
    this.onKillfeed = deps.onKillfeed || (() => {});

    this.radio = new Radio(deps.onRadio);
    this.members = [];
    this.order = 'follow';
    this.orderTargetPos = null;
    this.orderTargetEnemy = null;
    this.orderHouse = null;
    this.orderVehicle = null;
    this.ray = new THREE.Raycaster();
    this._time = 0;
    this._lastContactCall = -99;
    this._lastCrossTalk = -99;
  }

  /* ---------------- создание бойцов ---------------- */
  spawn(count, centerX = 0, centerZ = 6) {
    const n = THREE.MathUtils.clamp(count, 4, 12);
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const x = centerX + Math.cos(ang) * (3 + (i % 3));
      const z = centerZ + Math.sin(ang) * (3 + (i % 3));
      this._spawnOne(x, z, i);
    }
    this.radio.say({ who: 'Командир', text: `Отряд из ${n} бойцов на связи. Следовать за мной.`, priority: 2 });
    this.radio.say({ who: CALLSIGNS[0], text: 'Принял, идём за вами.' });
  }

  _spawnOne(x, z, index) {
    const y0 = this.getGroundHeight(x, z);
    const group = new THREE.Group();
    // синие — свои: сине-серая форма + синий шеврон
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.9, 0.35),
      new THREE.MeshStandardMaterial({ color: 0x35455c, roughness: 0.85 }));
    torso.position.y = 1.2; torso.castShadow = true;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 10),
      new THREE.MeshStandardMaterial({ color: 0xd4ab86 }));
    head.position.y = 1.85; head.castShadow = true;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.27, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
      new THREE.MeshStandardMaterial({ color: 0x2b3a4a }));
    helmet.position.y = 1.9;
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.8, 0.3),
      new THREE.MeshStandardMaterial({ color: 0x263140 }));
    legs.position.y = 0.5; legs.castShadow = true;
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.1, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x141414, metalness: 0.5, roughness: 0.5 }));
    rifle.position.set(0.22, 1.25, -0.32);
    const chevron = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x4aa3e0, emissive: 0x2266aa, emissiveIntensity: 0.8 }));
    chevron.position.set(0, 1.55, 0.19);
    group.add(torso, head, helmet, legs, rifle, chevron);
    group.position.set(x, y0, z);

    const label = this._makeLabel(CALLSIGNS[index] || ('Боец ' + (index + 1)));
    label.position.set(0, 2.4, 0);
    group.add(label);

    this.scene.add(group);

    const member = {
      id: index,
      callsign: CALLSIGNS[index] || ('Боец ' + (index + 1)),
      mesh: group, rifle, label,
      hitParts: [torso, head, legs],
      hp: 100, maxHp: 100, alive: true, downed: false,
      home: new THREE.Vector3(x, y0, z),
      speed: 3.0 + Math.random() * 0.4,
      sprint: 5.0 + Math.random() * 0.6,
      morale: 90 + Math.random() * 10,
      suppression: 0,
      role: index === 1 ? 'medic' : (index === 2 ? 'mg' : 'rifleman'),
      cartridge: index === 2 ? '7.62x54' : '5.56x45',
      mag: index === 2 ? 60 : 30,
      magSize: index === 2 ? 60 : 30,
      reserve: 240,
      reloadUntil: 0,
      nextShot: 0,
      nextVis: 0,
      target: null,
      cover: null,
      dest: null,
      state: 'follow',
      mounted: null,
      healTarget: null,
      lastReport: 0,
      kills: 0,
      _slideSign: 1,
      _stepPhase: Math.random() * 6,
    };
    member.hitParts.forEach(m => { m.userData.allyRef = member; });
    this.members.push(member);
    return member;
  }

  _makeLabel(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 160; canvas.height = 36;
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 20px Arial';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(10,20,30,0.55)';
    ctx.fillRect(0, 6, 160, 24);
    ctx.fillStyle = '#9fd0f5';
    ctx.fillText(text, 80, 25);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    sprite.scale.set(1.5, 0.34, 1);
    sprite.renderOrder = 998;
    sprite._canvas = canvas;
    sprite._ctx = ctx;
    return sprite;
  }

  _setLabel(member, suffix, color = '#9fd0f5') {
    const ctx = member.label._ctx;
    ctx.clearRect(0, 0, 160, 36);
    ctx.font = 'bold 18px Arial';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(10,20,30,0.55)';
    ctx.fillRect(0, 6, 160, 24);
    ctx.fillStyle = color;
    ctx.fillText(member.callsign + (suffix ? ' · ' + suffix : ''), 80, 24);
    member.label.material.map.needsUpdate = true;
  }

  getHitMeshes() {
    const out = [];
    for (const m of this.members) if (m.alive) out.push(...m.hitParts);
    return out;
  }

  aliveCount() { return this.members.reduce((n, m) => n + (m.alive ? 1 : 0), 0); }

  stats() {
    let alive = 0, wounded = 0, mounted = 0, engaging = 0, kills = 0;
    for (const m of this.members) {
      if (!m.alive) continue;
      alive++;
      if (m.hp < 45) wounded++;
      if (m.mounted) mounted++;
      if (m.target) engaging++;
      kills += m.kills;
    }
    return { alive, total: this.members.length, wounded, mounted, engaging, kills, order: this.order };
  }

  /* ---------------- приказы ---------------- */
  /**
   * @param {string} id из COMMANDS
   * @param {object} ctx { playerPos, aimPoint, enemy, house, vehicle }
   */
  issueOrder(id, ctx = {}) {
    const cmd = COMMANDS.find(c => c.id === id);
    if (!cmd) return null;
    const alive = this.members.filter(m => m.alive);
    if (!alive.length) {
      this.radio.say({ who: 'Командир', text: 'Ответьте кто-нибудь… отряд выбит.', priority: 3 });
      return { ok: false, message: 'Отряд выбит' };
    }

    this.order = id;
    this.orderTargetPos = ctx.aimPoint ? ctx.aimPoint.clone() : null;
    this.orderTargetEnemy = ctx.enemy || null;
    this.orderHouse = ctx.house || null;
    this.orderVehicle = ctx.vehicle || null;

    // командир говорит, бойцы отвечают — и между собой тоже
    let radioText = cmd.radio;
    if (id === 'attack' && this.orderTargetEnemy) radioText = `Атаковать цель! Азимут на противника, ${Math.round(ctx.playerPos ? ctx.playerPos.distanceTo(this.orderTargetEnemy.mesh.position) : 0)} метров!`;
    if (id === 'clear' && this.orderHouse) radioText = 'Зачистить здание! Вход с фронта, работаем парами.';
    this.radio.say({ who: 'Командир', text: radioText, priority: 2 });

    const responder = alive[Math.floor(Math.random() * alive.length)];
    const ack = {
      follow: ['Принял, держу строй.', 'Есть, иду за вами.'],
      spread: ['Рассредоточиваюсь.', 'Принял, беру интервал.'],
      positions: ['Занимаю укрытие.', 'Позиция слева, беру её.'],
      attack: ['Вижу цель, работаю!', 'Атакую!'],
      suppress: ['Подавляю огнём!', 'Даю очередь… подавляю!'],
      cover: ['Прикрываю!', 'Смотрю ваш тыл.'],
      clear: ['Захожу первым.', 'Граната готова, входим.'],
      mount: ['Гружусь.', 'В машине.'],
      dismount: ['Выхожу.', 'Спешился, круговая.'],
      heal: ['Медик идёт!', 'Держись, я рядом!'],
      hold: ['Держу позицию.', 'С места не сойду.'],
      retreat: ['Отхожу, прикройте!', 'Отступаю к базе.'],
    }[id] || ['Принял.'];
    this.radio.say({ who: responder.callsign, text: ack[Math.floor(Math.random() * ack.length)] });

    // второй боец отвечает первому — разговор ИИ↔ИИ
    const others = alive.filter(m => m !== responder);
    if (others.length && Math.random() < 0.8) {
      const second = others[Math.floor(Math.random() * others.length)];
      const pairTalk = {
        follow: [`${responder.callsign}, держи дистанцию, не кучкуйтесь.`],
        spread: [`${responder.callsign}, ты на левый фланг, я возьму правый.`],
        positions: [`${responder.callsign}, прикрой восток, я смотрю запад.`],
        attack: [`${responder.callsign}, я подавляю — ты двигаешься!`],
        suppress: [`Понял, беру выше на два, ${responder.callsign} — смена через тридцать.`],
        cover: [`${responder.callsign}, я смотрю сектор командира слева.`],
        clear: [`Иду вторым за ${responder.callsign}, чистим комнаты.`],
        mount: ['Занимаю кузов, сектор назад.'],
        dismount: ['Вышел, смотрю право.'],
        heal: [`${responder.callsign}, прикрой медика!`],
        hold: ['Секторы разобрали, держим.'],
        retreat: [`${responder.callsign}, беги — я прикрываю!`],
      }[id];
      if (pairTalk) this.radio.say({ who: second.callsign, text: pairTalk[0], delay: 0 });
    }

    // перевод всех в нужное состояние
    let slot = 0;
    for (const m of alive) {
      m.cover = null;
      m.dest = null;
      m.healTarget = null;
      m.slot = slot++;
      switch (id) {
        case 'mount': m.state = 'mount'; break;
        case 'dismount': m.state = 'dismount'; break;
        case 'heal': m.state = (m.role === 'medic' || alive.length < 3) ? 'heal' : 'cover'; break;
        default: m.state = id; break;
      }
    }
    sfx.alert && sfx.alert();
    return { ok: true, message: cmd.label };
  }

  /* ---------------- радиообмен между ИИ ---------------- */
  _chatter(event, member, extra = {}) {
    const t = this._time;
    const alive = this.members.filter(m => m.alive && m !== member);
    const mate = alive.length ? alive[Math.floor(Math.random() * alive.length)] : null;

    switch (event) {
      case 'contact': {
        if (t - this._lastContactCall < 6) return;
        this._lastContactCall = t;
        const dist = Math.round(extra.distance || 0);
        const dirName = extra.dirName || 'впереди';
        this.radio.say({ who: member.callsign, text: `Контакт! ${dirName}, ${dist} метров!`, priority: 3 });
        if (mate) this.radio.say({ who: mate.callsign, text: Math.random() < 0.5 ? 'Вижу противника.' : `Принял, ${member.callsign}, работаю с тобой.` });
        break;
      }
      case 'reload':
        this.radio.say({ who: member.callsign, text: 'Перезаряжаюсь! Прикройте!' });
        if (mate) this.radio.say({ who: mate.callsign, text: 'Прикрываю, работай.' });
        break;
      case 'suppressing':
        this.radio.say({ who: member.callsign, text: 'Подавляю огнём!' });
        if (mate && Math.random() < 0.6) this.radio.say({ who: mate.callsign, text: 'Продвигаемся!' });
        break;
      case 'wounded':
        this.radio.say({ who: member.callsign, text: 'Ранен! Мне нужен медик!', priority: 3 });
        {
          const medic = this.members.find(m => m.alive && m.role === 'medic' && m !== member);
          if (medic) {
            this.radio.say({ who: medic.callsign, text: `Иду к тебе, ${member.callsign}, держись!`, priority: 2 });
            medic.state = 'heal';
            medic.healTarget = member;
          } else if (mate) {
            this.radio.say({ who: mate.callsign, text: 'Прикрываю раненого!' });
          }
        }
        break;
      case 'kill':
        this.radio.say({ who: member.callsign, text: Math.random() < 0.5 ? 'Цель уничтожена.' : 'Минус один.' });
        if (mate && Math.random() < 0.45) this.radio.say({ who: mate.callsign, text: 'Продвигаемся!' });
        break;
      case 'down':
        this.radio.say({ who: mate ? mate.callsign : 'Командир', text: `${member.callsign} выбыл! Закрываем его сектор!`, priority: 3 });
        break;
      case 'healed':
        this.radio.say({ who: member.callsign, text: 'Нормально, в строю.' });
        break;
      case 'inPosition':
        if (t - this._lastCrossTalk < 8) return;
        this._lastCrossTalk = t;
        this.radio.say({ who: member.callsign, text: 'На позиции, сектор чист.' });
        if (mate) this.radio.say({ who: mate.callsign, text: `${member.callsign}, прикрой восток.` });
        break;
      case 'clearing':
        this.radio.say({ who: member.callsign, text: 'Вхожу в здание, комната справа!' });
        if (mate) this.radio.say({ who: mate.callsign, text: 'За тобой, смотрю лево.' });
        break;
      case 'noAmmo':
        this.radio.say({ who: member.callsign, text: 'Боекомплект на нуле! Нужны патроны!', priority: 2 });
        if (mate) this.radio.say({ who: mate.callsign, text: 'Сейчас подкину магазин.' });
        break;
      case 'air':
        this.radio.say({ who: member.callsign, text: 'Воздушная! Вижу борт над нами!', priority: 3 });
        if (mate) this.radio.say({ who: mate.callsign, text: 'ПВО работает, не отсвечивать!' });
        break;
    }
  }

  /* ---------------- боевые вспомогательные ---------------- */
  _hasLOS(from, to) {
    const dir = new THREE.Vector3().subVectors(to, from);
    const dist = dir.length();
    if (dist < 0.01) return true;
    dir.normalize();
    this.ray.set(from, dir);
    this.ray.far = dist;
    const hits = this.ray.intersectObjects(this.colliderMeshes(), false);
    this.ray.far = Infinity;
    return hits.length === 0 || hits[0].distance >= dist - 0.4;
  }

  _dirName(from, to) {
    const d = new THREE.Vector3().subVectors(to, from);
    const ang = (Math.atan2(d.x, -d.z) * 180 / Math.PI + 360) % 360;
    if (ang < 45 || ang >= 315) return 'север';
    if (ang < 135) return 'восток';
    if (ang < 225) return 'юг';
    return 'запад';
  }

  _pickTarget(member) {
    if (!this.enemyManager) return null;
    const origin = member.mesh.position.clone().add(new THREE.Vector3(0, 1.5, 0));
    let best = null, bestScore = -Infinity;
    for (const e of this.enemyManager.enemies) {
      if (!e.alive) continue;
      const ePos = e.mesh.position.clone().add(new THREE.Vector3(0, 1.3, 0));
      const dist = origin.distanceTo(ePos);
      if (dist > 130) continue;
      if (!this._hasLOS(origin, ePos)) continue;
      let score = 140 - dist;
      if (this.orderTargetEnemy === e) score += 90;
      if (e.hp < 45) score += 25;
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return best;
  }

  _pickCover(member, threatPos) {
    let best = null, bestScore = -Infinity;
    const pos = member.mesh.position;
    for (const cp of this.coverPoints) {
      const d = pos.distanceTo(cp.pos);
      if (d > 40) continue;
      const dThreat = cp.pos.distanceTo(threatPos);
      if (dThreat < 8) continue;
      const chest = cp.pos.clone().add(new THREE.Vector3(0, Math.min(cp.height, 1.2), 0));
      const blocked = !this._hasLOS(chest, threatPos);
      const taken = this.members.some(m => m.alive && m !== member && m.cover === cp);
      const score = (blocked ? 50 : 0) + cp.height * 5 - d * 1.2 - Math.abs(dThreat - 22) * 0.6 - (taken ? 60 : 0) + Math.random() * 5;
      if (score > bestScore) { bestScore = score; best = cp; }
    }
    return best;
  }

  _move(member, dest, speed, dt) {
    const pos = member.mesh.position;
    const dir = new THREE.Vector3().subVectors(dest, pos).setY(0);
    const dist = dir.length();
    if (dist < 0.12) return 0;
    dir.normalize();
    const step = Math.min(speed * dt, dist);

    const tryMove = (dx, dz) => {
      const nx = pos.x + dx, nz = pos.z + dz;
      const gy = this.getGroundHeight(nx, nz);
      const box = new THREE.Box3(
        new THREE.Vector3(nx - 0.38, gy + 0.1, nz - 0.38),
        new THREE.Vector3(nx + 0.38, gy + 1.85, nz + 0.38)
      );
      for (const c of this.colliders) if (box.intersectsBox(c.box)) return false;
      pos.x = nx; pos.z = nz;
      return true;
    };

    if (!tryMove(dir.x * step, dir.z * step)) {
      if (!tryMove(dir.x * step, 0) && !tryMove(0, dir.z * step)) {
        const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(step * member._slideSign);
        if (!tryMove(side.x, side.z)) member._slideSign *= -1;
      }
    }
    pos.y = this.getGroundHeight(pos.x, pos.z);
    member.mesh.rotation.y = Math.atan2(dir.x, dir.z);
    member._stepPhase += step * 2.2;
    return dist;
  }

  _faceTowards(member, pos) {
    const d = new THREE.Vector3().subVectors(pos, member.mesh.position);
    member.mesh.rotation.y = Math.atan2(d.x, d.z);
  }

  _shoot(member, targetPos, targetVel, t, suppressing = false) {
    if (t < member.reloadUntil) return;
    if (member.mag <= 0) {
      if (member.reserve <= 0) {
        if (t - member.lastReport > 20) { member.lastReport = t; this._chatter('noAmmo', member); }
        return;
      }
      const take = Math.min(member.magSize, member.reserve);
      member.reserve -= take;
      member.mag = take;
      member.reloadUntil = t + 2.4;
      this._chatter('reload', member);
      sfx.reload();
      return;
    }

    const origin = member.mesh.position.clone().add(new THREE.Vector3(0, 1.45, 0));
    const solution = BallisticsSystem.solveAim(origin, targetPos, targetVel, member.cartridge);
    const dir = solution.aim.clone().sub(origin).normalize();

    const dist = origin.distanceTo(targetPos);
    let spread = 0.006 + dist * 0.00012 + member.suppression * 0.00022;
    if (suppressing) spread += 0.012;
    if (member.hp < 40) spread += 0.006;

    member.mag--;
    member.nextShot = t + (member.role === 'mg' ? (suppressing ? 0.11 : 0.16) : (suppressing ? 0.22 : 0.42)) + Math.random() * 0.1;

    this.ballistics.fire({
      origin, direction: dir,
      cartridge: member.cartridge,
      faction: 'blue',
      owner: member,
      spreadRad: spread,
      damageMult: 1,
    });
    member.rifle.position.z = -0.24;
    sfx.enemyShot();
  }

  /* ---------------- урон ---------------- */
  damage(member, amount, fromPos = null) {
    if (!member || !member.alive) return;
    const wasHealthy = member.hp > 45;
    member.hp = Math.max(0, member.hp - amount);
    member.suppression = Math.min(100, member.suppression + 25);
    member.morale = Math.max(0, member.morale - amount * 0.4);
    if (fromPos && !member.target) member.lastThreat = fromPos.clone();
    if (wasHealthy && member.hp <= 45) this._chatter('wounded', member);
    if (member.hp <= 0) this._down(member);
    else this._setLabel(member, member.hp < 45 ? 'ранен' : '', member.hp < 45 ? '#f0a0a0' : '#9fd0f5');
  }

  damageByExplosion(position, radius, damage) {
    for (const m of this.members) {
      if (!m.alive) continue;
      const d = m.mesh.position.distanceTo(position);
      if (d < radius) this.damage(m, damage * (1 - d / radius), position);
      if (d < radius * 2) m.suppression = Math.min(100, m.suppression + 50);
    }
  }

  _down(member) {
    member.alive = false;
    member.downed = true;
    member.mesh.rotation.z = Math.PI / 2.2;
    member.mesh.position.y -= 0.45;
    member.label.visible = false;
    member.target = null;
    member.mounted = null;
    this._chatter('down', member);
    this.onKillfeed(`${member.callsign} выбыл из строя`);
    // потеря бьёт по морали остальных
    for (const m of this.members) {
      if (!m.alive || m === member) continue;
      const d = m.mesh.position.distanceTo(member.mesh.position);
      if (d < 35) m.morale = Math.max(0, m.morale - 18 * (1 - d / 35));
    }
    // через 25 с подходит пополнение
    setTimeout(() => this._reinforce(member), 25000);
  }

  _reinforce(member) {
    if (member.alive) return;
    member.alive = true;
    member.downed = false;
    member.hp = member.maxHp;
    member.morale = 85;
    member.suppression = 0;
    member.mag = member.magSize;
    member.reserve = 240;
    member.mesh.rotation.z = 0;
    const p = member.home;
    member.mesh.position.set(p.x, this.getGroundHeight(p.x, p.z), p.z);
    member.label.visible = true;
    member.state = this.order;
    this._setLabel(member, 'пополнение', '#a8e0b0');
    this.radio.say({ who: member.callsign, text: 'Пополнение на позиции, готов работать.', priority: 2 });
    setTimeout(() => { if (member.alive) this._setLabel(member, ''); }, 4000);
  }

  notifyEnemyKilled(byMember) {
    if (!byMember || !byMember.alive) return;
    byMember.kills++;
    byMember.morale = Math.min(100, byMember.morale + 8);
    this._chatter('kill', byMember);
  }

  /** внешнее событие: в небе борт */
  notifyAirContact() {
    const alive = this.members.filter(m => m.alive);
    if (!alive.length) return;
    this._chatter('air', alive[Math.floor(Math.random() * alive.length)]);
  }

  /* ---------------- главный апдейт ---------------- */
  update(dt, t, playerPos, playerVehicle) {
    this._time = t;
    this.radio.update(dt);

    const aliveMembers = this.members.filter(m => m.alive);

    for (const m of this.members) {
      m.rifle.position.z += (-0.32 - m.rifle.position.z) * dt * 10;
      if (!m.alive) continue;

      m.suppression = Math.max(0, m.suppression - dt * 12);
      m.morale = Math.min(100, m.morale + dt * 2.2);
      if (m.hp < m.maxHp) m.hp = Math.min(m.maxHp, m.hp + dt * 0.6);  // лёгкая регенерация

      // если боец в технике — едет с ней
      if (m.mounted) {
        const v = m.mounted;
        if (v.destroyed) {
          m.mounted = null;
          this.damage(m, 25, v.mesh.position);
          this.radio.say({ who: m.callsign, text: 'Машина горит! Покидаю!', priority: 3 });
        } else {
          const slot = m.slot ?? m.id;
          const local = new THREE.Vector3(slot % 2 === 0 ? -0.75 : 0.75, 1.35, -0.4 + Math.floor(slot / 2) * 0.85);
          local.applyAxisAngle(new THREE.Vector3(0, 1, 0), v.heading);
          m.mesh.position.copy(v.mesh.position).add(local);
          m.mesh.rotation.y = v.heading;
          // из машины тоже стреляют
          if (t > m.nextShot) {
            const target = this._pickTarget(m);
            if (target) this._shoot(m, target.mesh.position.clone().add(new THREE.Vector3(0, 1.3, 0)), null, t);
          }
          continue;
        }
      }

      // целеуказание (не чаще 4 раз в секунду)
      if (t > m.nextVis) {
        m.nextVis = t + 0.25 + Math.random() * 0.2;
        const prev = m.target;
        m.target = this._pickTarget(m);
        if (m.target && (!prev || !prev.alive)) {
          this._chatter('contact', m, {
            distance: m.mesh.position.distanceTo(m.target.mesh.position),
            dirName: this._dirName(m.mesh.position, m.target.mesh.position),
          });
        }
      }
      if (m.target && !m.target.alive) m.target = null;

      const threatPos = m.target ? m.target.mesh.position.clone()
        : (this.orderTargetEnemy && this.orderTargetEnemy.alive ? this.orderTargetEnemy.mesh.position.clone()
          : (this.orderTargetPos ? this.orderTargetPos.clone() : null));

      const slot = m.slot ?? m.id;
      const panicking = m.morale < 22;

      switch (m.state) {
        case 'follow': {
          // клин за командиром
          const side = slot % 2 === 0 ? -1 : 1;
          const row = Math.floor(slot / 2) + 1;
          const off = new THREE.Vector3(side * (2.2 + row * 0.6), 0, -2.4 * row);
          const dest = playerPos.clone().add(off);
          dest.y = this.getGroundHeight(dest.x, dest.z);
          const d = m.mesh.position.distanceTo(dest);
          if (d > 1.6) this._move(m, dest, d > 9 ? m.sprint : m.speed, dt);
          else if (threatPos) this._faceTowards(m, threatPos);
          break;
        }
        case 'spread': {
          const ang = (slot / Math.max(1, aliveMembers.length)) * Math.PI * 2;
          const dest = playerPos.clone().add(new THREE.Vector3(Math.cos(ang) * 12, 0, Math.sin(ang) * 12));
          dest.y = this.getGroundHeight(dest.x, dest.z);
          if (m.mesh.position.distanceTo(dest) > 2) this._move(m, dest, m.speed, dt);
          else if (threatPos) this._faceTowards(m, threatPos);
          break;
        }
        case 'positions':
        case 'cover':
        case 'hold': {
          const anchor = m.state === 'cover' ? playerPos : (this.orderTargetPos || playerPos);
          const threat = threatPos || anchor.clone().add(new THREE.Vector3(0, 0, -20));
          if (!m.cover || Math.random() < dt * 0.06) {
            m.cover = this._pickCover(m, threat) || m.cover;
            if (m.cover) {
              const away = new THREE.Vector3().subVectors(m.cover.pos, threat).setY(0).normalize().multiplyScalar(0.9);
              m.dest = m.cover.pos.clone().add(away);
              m.dest.y = this.getGroundHeight(m.dest.x, m.dest.z);
            }
          }
          const dest = m.dest || (m.state === 'hold' ? m.mesh.position.clone() : anchor.clone());
          const d = m.mesh.position.distanceTo(dest);
          if (d > 1.0) {
            this._move(m, dest, d > 12 ? m.sprint : m.speed, dt);
            m._reported = false;
          } else {
            if (!m._reported) { m._reported = true; this._chatter('inPosition', m); }
            if (threatPos) this._faceTowards(m, threatPos);
          }
          break;
        }
        case 'attack': {
          const goal = (this.orderTargetEnemy && this.orderTargetEnemy.alive)
            ? this.orderTargetEnemy.mesh.position.clone()
            : (m.target ? m.target.mesh.position.clone() : (this.orderTargetPos || playerPos).clone());
          const dist = m.mesh.position.distanceTo(goal);
          if (dist > 18) {
            const dest = goal.clone().add(new THREE.Vector3((slot % 3 - 1) * 4, 0, (slot % 2) * 3));
            dest.y = this.getGroundHeight(dest.x, dest.z);
            this._move(m, dest, m.sprint, dt);
          } else if (threatPos) {
            this._faceTowards(m, threatPos);
          }
          break;
        }
        case 'suppress': {
          const goal = this.orderTargetPos || (m.target ? m.target.mesh.position : null);
          if (goal) {
            if (!m._suppressReported) { m._suppressReported = true; this._chatter('suppressing', m); }
            this._faceTowards(m, goal);
            if (t > m.nextShot) {
              const aimPoint = goal.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2.2, 1.1 + Math.random() * 0.7, (Math.random() - 0.5) * 2.2));
              this._shoot(m, aimPoint, null, t, true);
              if (this.enemyManager) this.enemyManager.suppress(goal, 9, 26 * dt * 12);
            }
          }
          break;
        }
        case 'clear': {
          const house = this.orderHouse || this.houses[0];
          if (house) {
            const inside = house.isInside(m.mesh.position);
            const target = inside
              ? house.center.clone().add(new THREE.Vector3((slot % 3 - 1) * 2.0, 0, (slot % 2 === 0 ? 1.6 : -1.6)))
              : house.door.clone();
            target.y = this.getGroundHeight(target.x, target.z);
            const d = m.mesh.position.distanceTo(target);
            if (d > 1.0) this._move(m, target, d > 12 ? m.sprint : m.speed, dt);
            if (inside && !m._clearReported) { m._clearReported = true; this._chatter('clearing', m); }
          }
          break;
        }
        case 'mount': {
          const veh = this.orderVehicle || playerVehicle;
          if (veh && !veh.destroyed) {
            const d = m.mesh.position.distanceTo(veh.mesh.position);
            if (d > 2.4) this._move(m, veh.mesh.position, m.sprint, dt);
            else { m.mounted = veh; this.radio.say({ who: m.callsign, text: 'В машине, готов.' }); }
          }
          break;
        }
        case 'dismount': {
          m.mounted = null;
          m.state = 'positions';
          break;
        }
        case 'heal': {
          if (!m.healTarget || !m.healTarget.alive || m.healTarget.hp >= 95) {
            m.healTarget = this.members
              .filter(x => x.alive && x !== m && x.hp < 85)
              .sort((a, b) => a.hp - b.hp)[0] || null;
          }
          if (m.healTarget) {
            const d = m.mesh.position.distanceTo(m.healTarget.mesh.position);
            if (d > 1.6) this._move(m, m.healTarget.mesh.position, m.sprint, dt);
            else {
              m.healTarget.hp = Math.min(m.healTarget.maxHp, m.healTarget.hp + dt * 16);
              m.healTarget.morale = Math.min(100, m.healTarget.morale + dt * 10);
              this._setLabel(m, 'лечит', '#a8e0b0');
              if (m.healTarget.hp >= m.healTarget.maxHp - 1) {
                this._chatter('healed', m.healTarget);
                this._setLabel(m.healTarget, '');
                this._setLabel(m, '');
                m.healTarget = null;
              }
            }
          } else {
            m.state = this.order === 'heal' ? 'follow' : this.order;
          }
          break;
        }
        case 'retreat': {
          const dest = m.home.clone();
          dest.y = this.getGroundHeight(dest.x, dest.z);
          if (m.mesh.position.distanceTo(dest) > 2) this._move(m, dest, m.sprint, dt);
          break;
        }
      }

      // паника: временно отход вместо выполнения приказа
      if (panicking && m.state !== 'retreat') {
        const away = new THREE.Vector3().subVectors(m.mesh.position, threatPos || playerPos).setY(0).normalize().multiplyScalar(8);
        const dest = m.mesh.position.clone().add(away);
        dest.y = this.getGroundHeight(dest.x, dest.z);
        this._move(m, dest, m.sprint, dt);
        this._setLabel(m, 'прижат', '#f0c090');
      }

      // огонь по цели (если не режим подавления — там своя логика)
      if (m.state !== 'suppress' && m.target && t > m.nextShot && !panicking) {
        const tp = m.target.mesh.position.clone().add(new THREE.Vector3(0, 1.35, 0));
        const tv = m.target._vel || null;
        this._shoot(m, tp, tv, t);
      }

      // покачивание при ходьбе
      m.mesh.position.y = this.getGroundHeight(m.mesh.position.x, m.mesh.position.z) + Math.abs(Math.sin(m._stepPhase)) * 0.04;
    }
  }
}
