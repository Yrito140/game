import * as THREE from 'three';
import { getGroundHeight, randRange, choice, POND, WATER_LEVEL, TOWN } from './utils.js';

export const WORLD_SIZE = 400;

function makeGrassTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#4a6b3a'; ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? '#547a41' : '#3f5c30';
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(60, 60);
  tex.anisotropy = 8;
  return tex;
}

function makeWoodTexture(base = '#7d6247', dark = '#5a4531') {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = base; ctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = i % 2 ? dark : base;
    ctx.fillRect(0, i * 6, 128, 2);
  }
  for (let i = 0; i < 400; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? '#00000018' : '#ffffff10';
    ctx.fillRect(Math.random() * 128, Math.random() * 128, 3, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeSkyDome() {
  const geo = new THREE.SphereGeometry(480, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(0x4d84c4) },
      bottomColor: { value: new THREE.Color(0xdce9f0) },
      offset: { value: 20 },
      exponent: { value: 0.6 },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 bottomColor;
      uniform float offset;
      uniform float exponent;
      varying vec3 vWorldPosition;
      void main() {
        float h = normalize(vWorldPosition + vec3(0.0, offset, 0.0)).y;
        gl_FragColor = vec4(mix(bottomColor, topColor, max(pow(max(h, 0.0), exponent), 0.0)), 1.0);
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}

/* ============================================================
   WIND
   Vegetation materials get a vertex-shader sway injected via
   onBeforeCompile. Wind direction/strength/gusts are shared
   uniforms updated once per frame.
   ============================================================ */
function createWindUniforms() {
  return {
    uWindTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    uWindStrength: { value: 1.0 },
    uGust: { value: 0.0 },
  };
}

/**
 * Adds wind sway to a MeshStandardMaterial.
 * @param {THREE.Material} material
 * @param {object} windUniforms shared uniforms
 * @param {number} amount sway amplitude in metres
 * @param {number} pivotY vertices below this height do not move (trunk base)
 * @param {number} spanY height over which sway ramps to full amount
 */
export function applyWind(material, windUniforms, amount, pivotY, spanY, instanced = true) {
  material.userData.windUniforms = windUniforms;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniforms.uWindTime;
    shader.uniforms.uWindDir = windUniforms.uWindDir;
    shader.uniforms.uWindStrength = windUniforms.uWindStrength;
    shader.uniforms.uGust = windUniforms.uGust;
    shader.uniforms.uWindAmount = { value: amount };
    shader.uniforms.uWindPivotY = { value: pivotY };
    shader.uniforms.uWindSpanY = { value: spanY };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uWindTime;
        uniform vec2  uWindDir;
        uniform float uWindStrength;
        uniform float uGust;
        uniform float uWindAmount;
        uniform float uWindPivotY;
        uniform float uWindSpanY;
      `)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
            vec3 windOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          #else
            vec3 windOrigin = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
          #endif
          float phase = windOrigin.x * 0.21 + windOrigin.z * 0.17;
          float t = uWindTime;
          // two octaves of sway + a slow gust envelope
          float sway = sin(t * 1.35 + phase) * 0.62
                     + sin(t * 2.65 + phase * 1.9) * 0.26
                     + sin(t * 5.10 + phase * 3.3) * 0.12;
          float gust = 1.0 + uGust * 1.35;
          float h = clamp((transformed.y + windOrigin.y - uWindPivotY) / max(uWindSpanY, 0.001), 0.0, 1.0);
          h = h * h; // stiffer near the base
          float k = sway * uWindAmount * uWindStrength * gust * h;
          transformed.x += uWindDir.x * k;
          transformed.z += uWindDir.y * k;
          // slight vertical bob so canopies do not shear unnaturally
          transformed.y -= abs(k) * 0.18;
        }
      `);
  };
  material.customProgramCacheKey = () => 'wind' + amount + '_' + pivotY + '_' + spanY + (instanced ? '_i' : '_s');
  return material;
}

/* ============================================================
   WATER (pond with animated waves + specular glints)
   ============================================================ */
function makeWater(scene) {
  const geo = new THREE.CircleGeometry(POND.radius + 1.5, 96);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3) },
      uSunColor: { value: new THREE.Color(0xfff0cf) },
      uSkyColor: { value: new THREE.Color(0x7fa8cc) },
      uDeepColor: { value: new THREE.Color(0x123026) },
      uShallowColor: { value: new THREE.Color(0x24564a) },
      uCamPos: { value: new THREE.Vector3() },
      uDayFactor: { value: 1 },
    },
    vertexShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWorld;
      varying vec2 vUvW;
      varying float vWave;

      float wave(vec2 p, vec2 dir, float freq, float speed, float amp) {
        return sin(dot(p, dir) * freq + uTime * speed) * amp;
      }

      void main() {
        vec3 pos = position;
        vec2 p = pos.xz;
        float h = wave(p, normalize(vec2(1.0, 0.35)), 0.55, 1.35, 0.085)
                + wave(p, normalize(vec2(-0.4, 1.0)), 0.85, 1.85, 0.055)
                + wave(p, normalize(vec2(0.7, -0.8)), 1.65, 2.60, 0.028);
        pos.y += h;
        vWave = h;
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorld = wp.xyz;
        vUvW = p;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyColor;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uCamPos;
      uniform float uDayFactor;
      varying vec3 vWorld;
      varying vec2 vUvW;
      varying float vWave;

      // analytic normal from the same wave stack as the vertex shader
      vec3 waterNormal(vec2 p) {
        float e = 0.35;
        float hx = sin(dot(p + vec2(e, 0.0), normalize(vec2(1.0, 0.35))) * 0.55 + uTime * 1.35) * 0.085
                 + sin(dot(p + vec2(e, 0.0), normalize(vec2(-0.4, 1.0))) * 0.85 + uTime * 1.85) * 0.055
                 + sin(dot(p + vec2(e, 0.0), normalize(vec2(0.7, -0.8))) * 1.65 + uTime * 2.60) * 0.028;
        float hz = sin(dot(p + vec2(0.0, e), normalize(vec2(1.0, 0.35))) * 0.55 + uTime * 1.35) * 0.085
                 + sin(dot(p + vec2(0.0, e), normalize(vec2(-0.4, 1.0))) * 0.85 + uTime * 1.85) * 0.055
                 + sin(dot(p + vec2(0.0, e), normalize(vec2(0.7, -0.8))) * 1.65 + uTime * 2.60) * 0.028;
        float h0 = vWave;
        return normalize(vec3(-(hx - h0) / e, 1.0, -(hz - h0) / e));
      }

      void main() {
        vec3 N = waterNormal(vUvW);
        vec3 V = normalize(uCamPos - vWorld);
        vec3 L = normalize(uSunDir);

        // fresnel: shallow angles reflect the sky, steep angles show depth
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
        fres = clamp(0.04 + fres * 0.96, 0.0, 1.0);

        float edge = smoothstep(1.0, 0.72, length(vUvW) / ${(POND.radius + 1.5).toFixed(1)});
        vec3 body = mix(uShallowColor, uDeepColor, edge);

        vec3 sky = uSkyColor * (0.35 + 0.65 * uDayFactor);
        vec3 col = mix(body, sky, fres);

        // sun glints (sharp Blinn specular + broader sheen)
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 420.0) * 3.4;
        float sheen = pow(max(dot(N, H), 0.0), 34.0) * 0.35;
        col += uSunColor * (spec + sheen) * (0.25 + uDayFactor);

        // sparkle: tiny high-frequency highlights drifting with the current
        float sp = sin(vUvW.x * 12.0 + uTime * 2.1) * sin(vUvW.y * 13.7 - uTime * 1.7);
        col += uSunColor * pow(max(sp, 0.0), 26.0) * 2.2 * uDayFactor;

        float alpha = mix(0.72, 0.95, fres) * smoothstep(1.02, 0.9, length(vUvW) / ${(POND.radius + 1.5).toFixed(1)});
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(POND.x, WATER_LEVEL, POND.z);
  mesh.renderOrder = 2;
  scene.add(mesh);

  // wet sand rim
  const rimGeo = new THREE.RingGeometry(POND.radius + 1.0, POND.radius + 6.0, 64);
  rimGeo.rotateX(-Math.PI / 2);
  const rim = new THREE.Mesh(rimGeo, new THREE.MeshStandardMaterial({ color: 0x6b6047, roughness: 0.95 }));
  rim.position.set(POND.x, WATER_LEVEL - 0.9, POND.z);
  rim.receiveShadow = true;
  scene.add(rim);

  return { mesh, material: mat };
}

export function createWorld(scene) {
  const colliders = [];   // { box: Box3, mesh }
  const pickups = [];     // { mesh, type: 'ammo'|'medkit'|'fuel', taken }
  const coverPoints = []; // { pos: Vector3, height } — used by enemy AI
  const houses = [];      // { center, doorPos, interiorLights }
  const windUniforms = createWindUniforms();

  // ---- Sky + fog ----
  const sky = makeSkyDome();
  scene.add(sky);
  scene.fog = new THREE.Fog(0xbdd4e0, 60, 340);

  // ---- Lighting ----
  const hemi = new THREE.HemisphereLight(0xbfd9ee, 0x3a3226, 0.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff2d6, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -150; sun.shadow.camera.right = 150;
  sun.shadow.camera.top = 150; sun.shadow.camera.bottom = -150;
  sun.shadow.camera.far = 500;
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  scene.add(sun.target);

  // ---- Ground (heightmapped) ----
  const segs = 190;
  const groundGeo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, segs, segs);
  groundGeo.rotateX(-Math.PI / 2);
  const posAttr = groundGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i), z = posAttr.getZ(i);
    posAttr.setY(i, getGroundHeight(x, z));
  }
  groundGeo.computeVertexNormals();
  const ground = new THREE.Mesh(
    groundGeo,
    new THREE.MeshStandardMaterial({ map: makeGrassTexture(), roughness: 1 })
  );
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- Colliders helper ----
  function addBoxCollider(mesh, shrink = 0) {
    mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(mesh);
    if (shrink) box.expandByScalar(-shrink);
    colliders.push({ box, mesh });
    return box;
  }

  function addCover(x, z, height = 1.3) {
    coverPoints.push({ pos: new THREE.Vector3(x, getGroundHeight(x, z), z), height });
  }

  /* ---------------- Roads ---------------- */
  const roadMat = new THREE.MeshStandardMaterial({ color: 0x2b2b2e, roughness: 0.9 });
  const roadNS = new THREE.Mesh(new THREE.PlaneGeometry(10, 140), roadMat);
  roadNS.rotation.x = -Math.PI / 2; roadNS.position.y = 0.02; roadNS.receiveShadow = true;
  scene.add(roadNS);
  const roadEW = roadNS.clone(); roadEW.rotation.z = Math.PI / 2; scene.add(roadEW);

  // Ring road used by the AI convoy. Segments are drawn as flat quads that
  // follow the terrain height at their midpoint.
  const convoyWaypoints = [
    new THREE.Vector3(0, 0, -70),
    new THREE.Vector3(70, 0, -120),
    new THREE.Vector3(TOWN.x, 0, TOWN.z - 30),
    new THREE.Vector3(TOWN.x + 40, 0, TOWN.z + 40),
    new THREE.Vector3(120, 0, 110),
    new THREE.Vector3(30, 0, 150),
    new THREE.Vector3(-60, 0, 130),
    new THREE.Vector3(POND.x + 55, 0, POND.z + 5),
    new THREE.Vector3(-150, 0, 20),
    new THREE.Vector3(-120, 0, -80),
    new THREE.Vector3(-40, 0, -130),
  ].map(v => { v.y = getGroundHeight(v.x, v.z); return v; });

  const dirtMat = new THREE.MeshStandardMaterial({ color: 0x3d3730, roughness: 1 });
  for (let i = 0; i < convoyWaypoints.length; i++) {
    const a = convoyWaypoints[i];
    const b = convoyWaypoints[(i + 1) % convoyWaypoints.length];
    const len = a.distanceTo(b);
    const steps = Math.max(2, Math.round(len / 8));
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const p0 = a.clone().lerp(b, t0);
      const p1 = a.clone().lerp(b, t1);
      const mid = p0.clone().lerp(p1, 0.5);
      const seg = new THREE.Mesh(new THREE.PlaneGeometry(7, p0.distanceTo(p1) + 0.6), dirtMat);
      seg.rotation.x = -Math.PI / 2;
      seg.rotation.z = -Math.atan2(p1.x - p0.x, p1.z - p0.z);
      seg.position.set(mid.x, getGroundHeight(mid.x, mid.z) + 0.05, mid.z);
      seg.receiveShadow = true;
      scene.add(seg);
    }
  }

  /* ---------------- Base buildings ---------------- */
  const buildingMats = [0x8a8378, 0x6e6a63, 0x7f8478, 0x5c5850].map(
    c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 })
  );

  function spawnBuilding(x, z, w, h, d) {
    const y0 = getGroundHeight(x, z);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), choice(buildingMats));
    mesh.position.set(x, y0 + h / 2, z);
    mesh.castShadow = true; mesh.receiveShadow = true;
    scene.add(mesh);
    addBoxCollider(mesh);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w + 0.4, 0.3, d + 0.4), buildingMats[3]);
    roof.position.set(x, y0 + h + 0.15, z);
    roof.castShadow = true;
    scene.add(roof);
    // corners of the building are good cover spots
    addCover(x + w / 2 + 0.9, z + d / 2 + 0.9, 2);
    addCover(x - w / 2 - 0.9, z - d / 2 - 0.9, 2);
  }

  function spawnWatchtower(x, z) {
    const y0 = getGroundHeight(x, z);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x4a4a44 });
    const group = new THREE.Group();
    const offsets = [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]];
    offsets.forEach(([ox, oz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.25, 8, 0.25), legMat);
      leg.position.set(ox, 4, oz);
      leg.castShadow = true;
      group.add(leg);
    });
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(3.4, 2.2, 3.4), new THREE.MeshStandardMaterial({ color: 0x5c6b52 }));
    cabin.position.set(0, 9.1, 0);
    cabin.castShadow = true;
    group.add(cabin);
    group.position.set(x, y0, z);
    scene.add(group);
    addBoxCollider(cabin);
    for (let i = 0; i < 4; i++) addBoxCollider(group.children[i]);
  }

  function spawnCrate(x, z) {
    const y0 = getGroundHeight(x, z);
    const crate = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 1.2, 1.2),
      new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.9 })
    );
    crate.position.set(x, y0 + 0.6, z);
    crate.rotation.y = Math.random() * Math.PI;
    crate.castShadow = true; crate.receiveShadow = true;
    scene.add(crate);
    addBoxCollider(crate);
    addCover(x, z + 1.1, 1.2);
    return crate;
  }

  function spawnSandbagWall(x, z, rotY) {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x7a6f4f, roughness: 1 });
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 5; i++) {
        const bag = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 6), mat);
        bag.scale.set(1.1, 0.55, 0.8);
        bag.position.set(-1.6 + i * 0.8 + (row ? 0.35 : 0), 0.3 + row * 0.48, 0);
        bag.castShadow = true; bag.receiveShadow = true;
        group.add(bag);
      }
    }
    group.position.set(x, getGroundHeight(x, z), z);
    group.rotation.y = rotY;
    scene.add(group);
    const box = new THREE.Box3().setFromObject(group);
    colliders.push({ box, mesh: group });
    addCover(x, z, 1.0);
  }

  /* ---------------- Trees (instanced + wind) ---------------- */
  const trunkGeo = new THREE.CylinderGeometry(0.25, 0.3, 3, 6);
  const trunkMat = applyWind(
    new THREE.MeshStandardMaterial({ color: 0x4a3423, roughness: 0.9 }),
    windUniforms, 0.16, 0.0, 3.6
  );
  const leavesGeo = new THREE.IcosahedronGeometry(1.9, 0);
  const leavesMat = applyWind(
    new THREE.MeshStandardMaterial({ color: 0x2f4f2a, flatShading: true }),
    windUniforms, 0.55, 0.0, 5.0
  );

  const TREE_COUNT = 180;
  const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, TREE_COUNT);
  const leavesInst = new THREE.InstancedMesh(leavesGeo, leavesMat, TREE_COUNT);
  trunkInst.castShadow = true; leavesInst.castShadow = true;
  trunkInst.frustumCulled = false; leavesInst.frustumCulled = false;
  const dummy = new THREE.Object3D();
  let placed = 0;
  for (let i = 0; i < TREE_COUNT * 3 && placed < TREE_COUNT; i++) {
    const x = randRange(-WORLD_SIZE / 2 + 10, WORLD_SIZE / 2 - 10);
    const z = randRange(-WORLD_SIZE / 2 + 10, WORLD_SIZE / 2 - 10);
    if (Math.abs(x) < 8 || Math.abs(z) < 8) continue;                     // keep roads clear
    if (Math.hypot(x - POND.x, z - POND.z) < POND.radius + 7) continue;   // not in the lake
    if (Math.max(Math.abs(x - TOWN.x), Math.abs(z - TOWN.z)) < TOWN.halfSize) continue; // not in town
    const y0 = getGroundHeight(x, z);
    const s = randRange(0.8, 1.35);
    dummy.scale.setScalar(s);
    dummy.position.set(x, y0 + 1.5 * s, z);
    dummy.rotation.y = Math.random() * Math.PI;
    dummy.updateMatrix();
    trunkInst.setMatrixAt(placed, dummy.matrix);
    dummy.position.y = y0 + 3.6 * s;
    dummy.updateMatrix();
    leavesInst.setMatrixAt(placed, dummy.matrix);
    placed++;
  }
  trunkInst.count = placed; leavesInst.count = placed;
  trunkInst.instanceMatrix.needsUpdate = true;
  leavesInst.instanceMatrix.needsUpdate = true;
  scene.add(trunkInst, leavesInst);

  // ---- Bushes / grass tufts (also wind driven) ----
  const bushGeo = new THREE.IcosahedronGeometry(0.75, 0);
  const bushMat = applyWind(
    new THREE.MeshStandardMaterial({ color: 0x3c5c31, flatShading: true }),
    windUniforms, 0.32, 0.0, 1.4
  );
  const BUSH_COUNT = 260;
  const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, BUSH_COUNT);
  bushInst.castShadow = true; bushInst.frustumCulled = false;
  let bplaced = 0;
  for (let i = 0; i < BUSH_COUNT * 3 && bplaced < BUSH_COUNT; i++) {
    const x = randRange(-WORLD_SIZE / 2 + 6, WORLD_SIZE / 2 - 6);
    const z = randRange(-WORLD_SIZE / 2 + 6, WORLD_SIZE / 2 - 6);
    if (Math.hypot(x - POND.x, z - POND.z) < POND.radius + 2) continue;
    const y0 = getGroundHeight(x, z);
    dummy.scale.setScalar(randRange(0.6, 1.5));
    dummy.position.set(x, y0 + 0.35, z);
    dummy.rotation.y = Math.random() * Math.PI;
    dummy.updateMatrix();
    bushInst.setMatrixAt(bplaced++, dummy.matrix);
  }
  bushInst.count = bplaced;
  bushInst.instanceMatrix.needsUpdate = true;
  scene.add(bushInst);

  // ---- Reeds around the pond (wind) ----
  const reedGeo = new THREE.ConeGeometry(0.12, 1.8, 4);
  const reedMat = applyWind(
    new THREE.MeshStandardMaterial({ color: 0x6c7a34, flatShading: true }),
    windUniforms, 0.5, 0.0, 1.8
  );
  const REEDS = 220;
  const reedInst = new THREE.InstancedMesh(reedGeo, reedMat, REEDS);
  reedInst.frustumCulled = false;
  for (let i = 0; i < REEDS; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = POND.radius * randRange(0.86, 1.06);
    const x = POND.x + Math.cos(a) * r;
    const z = POND.z + Math.sin(a) * r;
    dummy.scale.setScalar(randRange(0.7, 1.4));
    dummy.position.set(x, getGroundHeight(x, z) + 0.8, z);
    dummy.rotation.set(0, Math.random() * Math.PI, randRange(-0.12, 0.12));
    dummy.updateMatrix();
    reedInst.setMatrixAt(i, dummy.matrix);
  }
  reedInst.instanceMatrix.needsUpdate = true;
  scene.add(reedInst);

  /* ---------------- Water ---------------- */
  const water = makeWater(scene);

  /* ============================================================
     MINI-TOWN: houses with real interiors
     Each house is built from wall segments with a door gap and
     window gaps, an interior floor, furniture, a ceiling lamp and
     a pitched roof. Every wall segment is a separate collider so
     the player can actually walk inside through the doorway.
     ============================================================ */
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xb9ac96, roughness: 0.92 });
  const wallMatAlt = new THREE.MeshStandardMaterial({ color: 0xa08f78, roughness: 0.92 });
  const floorTex = makeWoodTexture();
  floorTex.repeat.set(4, 4);
  const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.8 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x6d3b32, roughness: 0.85 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x9fc4d8, transparent: true, opacity: 0.34, roughness: 0.1, metalness: 0.1,
  });
  const furnMat = new THREE.MeshStandardMaterial({ map: makeWoodTexture('#6a4f38', '#4d3827'), roughness: 0.85 });
  const clothMat = new THREE.MeshStandardMaterial({ color: 0x8a4a42, roughness: 1 });

  /**
   * Builds one enterable house.
   * @param {number} cx centre X
   * @param {number} cz centre Z
   * @param {number} rotY yaw (door faces -Z before rotation)
   * @param {object} opts { w, d, h, twoRooms }
   */
  function spawnHouse(cx, cz, rotY, opts = {}) {
    const w = opts.w ?? 9;      // outer width  (X)
    const d = opts.d ?? 8;      // outer depth  (Z)
    const h = opts.h ?? 3.1;    // interior height
    const wt = 0.28;            // wall thickness
    const doorW = 1.5;
    const y0 = getGroundHeight(cx, cz);

    const group = new THREE.Group();
    group.position.set(cx, y0, cz);
    group.rotation.y = rotY;
    scene.add(group);

    const solids = []; // meshes that become colliders after the group transform is known

    function wall(px, pz, sx, sz, sy = h, py = null, mat = wallMat, solid = true) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
      m.position.set(px, py ?? sy / 2, pz);
      m.castShadow = true; m.receiveShadow = true;
      group.add(m);
      if (solid) solids.push(m);
      return m;
    }

    // ---- floor (raised 0.12 like a foundation slab) ----
    const floor = new THREE.Mesh(new THREE.BoxGeometry(w, 0.24, d), floorMat);
    floor.position.y = 0.0;
    floor.receiveShadow = true;
    group.add(floor);

    // ---- front wall (-Z) with a door gap in the middle ----
    const sideW = (w - doorW) / 2;
    wall(-(doorW / 2 + sideW / 2), -d / 2 + wt / 2, sideW, wt);
    wall(+(doorW / 2 + sideW / 2), -d / 2 + wt / 2, sideW, wt);
    // lintel above the door
    wall(0, -d / 2 + wt / 2, doorW, wt, h - 2.15, h - (h - 2.15) / 2);

    // ---- back wall (+Z) with two windows ----
    const winW = 1.5, winH = 1.15, winSill = 1.1;
    const backSeg = (w - winW * 2 - 1.2) / 2;
    wall(-w / 2 + backSeg / 2, d / 2 - wt / 2, backSeg, wt);
    wall(w / 2 - backSeg / 2, d / 2 - wt / 2, backSeg, wt);
    wall(0, d / 2 - wt / 2, 1.2, wt);
    // above / below the windows
    [-(winW / 2 + 0.6), (winW / 2 + 0.6)].forEach(ox => {
      wall(ox, d / 2 - wt / 2, winW, wt, winSill, winSill / 2);                      // under sill
      wall(ox, d / 2 - wt / 2, winW, wt, h - winSill - winH, h - (h - winSill - winH) / 2); // header
      const glass = new THREE.Mesh(new THREE.BoxGeometry(winW, winH, 0.06), glassMat);
      glass.position.set(ox, winSill + winH / 2, d / 2 - wt / 2);
      group.add(glass);
    });

    // ---- left / right walls, right one has a window ----
    wall(-w / 2 + wt / 2, 0, wt, d - wt * 2, h, null, wallMatAlt);
    const rz = d * 0.18;
    wall(w / 2 - wt / 2, -d / 4 - 0.2, wt, d / 2 - 0.4, h, null, wallMatAlt);
    wall(w / 2 - wt / 2, d / 4 + 0.2, wt, d / 2 - 0.4, h, null, wallMatAlt);
    wall(w / 2 - wt / 2, rz - rz, wt, 0.8, winSill, winSill / 2, wallMatAlt);
    wall(w / 2 - wt / 2, 0, wt, 0.8, h - winSill - winH, h - (h - winSill - winH) / 2, wallMatAlt);

    // ---- interior partition wall with a doorway (two rooms) ----
    if (opts.twoRooms !== false) {
      const pz = d * 0.12;
      const openW = 1.4;
      const segLen = (w - wt * 2 - openW) / 2;
      wall(-w / 2 + wt + segLen / 2, pz, segLen, wt, h, null, wallMatAlt);
      wall(w / 2 - wt - segLen / 2, pz, segLen, wt, h, null, wallMatAlt);
      wall(-w / 2 + wt + segLen + openW / 2, pz, openW, wt, h - 2.1, h - (h - 2.1) / 2, wallMatAlt);
    }

    // ---- ceiling + pitched roof ----
    const ceiling = new THREE.Mesh(new THREE.BoxGeometry(w, 0.2, d), wallMatAlt);
    ceiling.position.y = h + 0.1;
    ceiling.castShadow = true; ceiling.receiveShadow = true;
    group.add(ceiling);
    solids.push(ceiling);

    const roofH = 1.6;
    for (const sgn of [-1, 1]) {
      const slope = new THREE.Mesh(new THREE.BoxGeometry(w + 0.7, 0.16, Math.hypot(d / 2 + 0.4, roofH)), roofMat);
      slope.position.set(0, h + 0.2 + roofH / 2, sgn * (d / 4 + 0.2));
      slope.rotation.x = sgn * Math.atan2(roofH, d / 2 + 0.4);
      slope.castShadow = true; slope.receiveShadow = true;
      group.add(slope);
    }
    // gable ends
    for (const sgn of [-1, 1]) {
      const gableShape = new THREE.Shape();
      gableShape.moveTo(-w / 2, 0); gableShape.lineTo(w / 2, 0); gableShape.lineTo(0, roofH); gableShape.lineTo(-w / 2, 0);
      const gable = new THREE.Mesh(new THREE.ExtrudeGeometry(gableShape, { depth: 0.18, bevelEnabled: false }), wallMat);
      gable.position.set(0, h + 0.2, sgn * (d / 2 + 0.2));
      gable.castShadow = true;
      group.add(gable);
    }

    // ---- porch + steps ----
    const porch = new THREE.Mesh(new THREE.BoxGeometry(doorW + 1.6, 0.18, 1.4), furnMat);
    porch.position.set(0, 0.02, -d / 2 - 0.75);
    porch.receiveShadow = true;
    group.add(porch);

    // ---- furniture (real obstacles inside) ----
    const table = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 1.0), furnMat);
    table.position.set(-w / 4, 0.85, d / 4);
    table.castShadow = true;
    group.add(table); solids.push(table);
    [[-0.8, -0.4], [0.8, -0.4], [-0.8, 0.4], [0.8, 0.4]].forEach(([ox, oz]) => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.85, 0.1), furnMat);
      leg.position.set(-w / 4 + ox, 0.43, d / 4 + oz);
      group.add(leg);
    });

    const bed = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.45, 2.1), clothMat);
    bed.position.set(w / 4 + 0.2, 0.35, d / 4);
    bed.castShadow = true;
    group.add(bed); solids.push(bed);

    const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.9, 1.6), furnMat);
    shelf.position.set(-w / 2 + 0.45, 1.05, -d / 4);
    shelf.castShadow = true;
    group.add(shelf); solids.push(shelf);

    const crateIn = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), furnMat);
    crateIn.position.set(w / 4, 0.55, -d / 3);
    crateIn.castShadow = true;
    group.add(crateIn); solids.push(crateIn);

    // ---- ceiling lamp (lit at night) ----
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff0c0, emissive: 0xffdf9a, emissiveIntensity: 0.2 });
    const lampMesh = new THREE.Mesh(lampGeo, lampMat);
    lampMesh.position.set(0, h - 0.35, 0);
    group.add(lampMesh);
    const lamp = new THREE.PointLight(0xffd9a0, 0, 9, 2);
    lamp.position.copy(lampMesh.position);
    group.add(lamp);

    // ---- colliders (after world matrix is final) ----
    group.updateMatrixWorld(true);
    solids.forEach(m => addBoxCollider(m));

    // ---- cover points: outside corners + inside window walls ----
    const cornerLocal = [
      new THREE.Vector3(w / 2 + 1.0, 0, -d / 2 - 1.0),
      new THREE.Vector3(-w / 2 - 1.0, 0, -d / 2 - 1.0),
      new THREE.Vector3(w / 2 + 1.0, 0, d / 2 + 1.0),
      new THREE.Vector3(-w / 2 - 1.0, 0, d / 2 + 1.0),
      new THREE.Vector3(0, 0, d / 2 - 1.2),
    ];
    cornerLocal.forEach(v => {
      const wp = v.clone().applyMatrix4(group.matrixWorld);
      addCover(wp.x, wp.z, 2.2);
    });

    const doorWorld = new THREE.Vector3(0, 0, -d / 2 - 1.2).applyMatrix4(group.matrixWorld);
    const house = {
      group,
      center: new THREE.Vector3(cx, y0, cz),
      door: doorWorld,
      lamp, lampMesh,
      size: { w, d, h },
      isInside(pos) {
        const local = group.worldToLocal(pos.clone());
        return Math.abs(local.x) < w / 2 - 0.2 && Math.abs(local.z) < d / 2 - 0.2 && local.y < h + 0.5 && local.y > -1;
      },
    };
    houses.push(house);
    return house;
  }

  // Town street grid + house cluster
  const townStreetMat = new THREE.MeshStandardMaterial({ color: 0x39352f, roughness: 1 });
  [[0, -1], [0, 1]].forEach(() => {});
  const street1 = new THREE.Mesh(new THREE.PlaneGeometry(9, 110), townStreetMat);
  street1.rotation.x = -Math.PI / 2;
  street1.position.set(TOWN.x, TOWN.baseHeight + 0.03, TOWN.z);
  street1.receiveShadow = true; scene.add(street1);
  const street2 = new THREE.Mesh(new THREE.PlaneGeometry(9, 110), townStreetMat);
  street2.rotation.x = -Math.PI / 2; street2.rotation.z = Math.PI / 2;
  street2.position.set(TOWN.x, TOWN.baseHeight + 0.03, TOWN.z);
  street2.receiveShadow = true; scene.add(street2);

  const townHouses = [
    [-34, -34, 0], [-14, -36, 0], [8, -34, 0], [30, -35, 0],
    [-34, -12, Math.PI], [-12, -12, Math.PI],
    [12, 14, Math.PI], [34, 12, Math.PI],
    [-36, 16, Math.PI / 2], [-34, 38, Math.PI / 2],
    [16, 38, -Math.PI / 2], [36, 34, -Math.PI / 2],
  ];
  townHouses.forEach(([ox, oz, rot], i) => {
    spawnHouse(TOWN.x + ox, TOWN.z + oz, rot, {
      w: i % 3 === 0 ? 11 : 9,
      d: i % 2 === 0 ? 9 : 8,
      h: 3.1,
      twoRooms: i % 4 !== 3,
    });
  });

  // Street props: lamps (night lights), fences, parked wrecks
  const streetLamps = [];
  for (let i = -2; i <= 2; i++) {
    [[-6.5, i * 22], [6.5, i * 22 + 11]].forEach(([ox, oz]) => {
      const x = TOWN.x + ox, z = TOWN.z + oz;
      const y0 = getGroundHeight(x, z);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 5, 6), new THREE.MeshStandardMaterial({ color: 0x3a3f42 }));
      pole.position.set(x, y0 + 2.5, z); pole.castShadow = true;
      scene.add(pole);
      const headMat = new THREE.MeshStandardMaterial({ color: 0xfff3d0, emissive: 0xffe6b0, emissiveIntensity: 0.1 });
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.5), headMat);
      head.position.set(x, y0 + 5.0, z);
      scene.add(head);
      const light = new THREE.PointLight(0xffdca8, 0, 16, 2);
      light.position.set(x, y0 + 4.8, z);
      scene.add(light);
      streetLamps.push({ light, headMat });
      addCover(x, z, 1.0);
    });
  }

  /* ---------------- Base compound layout ---------------- */
  spawnBuilding(20, 20, 10, 6, 8);
  spawnBuilding(-24, 18, 8, 4.5, 8);
  spawnBuilding(-18, -22, 12, 5, 10);
  spawnBuilding(26, -16, 7, 7, 7);
  spawnBuilding(0, 40, 14, 6, 9);
  spawnBuilding(-40, -6, 9, 5, 9);
  spawnWatchtower(34, 34);
  spawnWatchtower(-34, -34);
  for (let i = 0; i < 14; i++) spawnCrate(-10 + Math.random() * 20, -60 - Math.random() * 40);
  for (let i = 0; i < 10; i++) spawnCrate(randRange(-46, 46), randRange(-46, 46));
  spawnSandbagWall(12, -8, 0);
  spawnSandbagWall(-8, 10, Math.PI / 2);
  spawnSandbagWall(30, 6, 0.6);
  spawnSandbagWall(-30, -14, -0.4);
  spawnSandbagWall(TOWN.x - 20, TOWN.z - 2, 0.2);
  spawnSandbagWall(TOWN.x + 18, TOWN.z + 24, 1.2);

  // Rocks (extra cover, also near the pond)
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x6d6f72, roughness: 1, flatShading: true });
  for (let i = 0; i < 40; i++) {
    const x = randRange(-170, 170), z = randRange(-170, 170);
    if (Math.hypot(x - POND.x, z - POND.z) < POND.radius * 0.7) continue;
    const r = randRange(0.7, 2.1);
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), rockMat);
    rock.position.set(x, getGroundHeight(x, z) + r * 0.45, z);
    rock.rotation.set(Math.random(), Math.random(), Math.random());
    rock.castShadow = true; rock.receiveShadow = true;
    scene.add(rock);
    addBoxCollider(rock);
    if (r > 1.1) addCover(x, z + r + 0.6, r * 1.2);
  }

  /* ---------------- Perimeter fence ---------------- */
  const fenceMat = new THREE.MeshStandardMaterial({ color: 0x333333 });
  const fenceGeo = new THREE.BoxGeometry(1, 2, 1);
  const fenceHalf = WORLD_SIZE / 2 - 4;
  const fenceInstCount = Math.floor((fenceHalf * 2 / 6) * 4) + 8;
  const fenceInst = new THREE.InstancedMesh(fenceGeo, fenceMat, fenceInstCount);
  fenceInst.castShadow = true;
  let fi = 0;
  for (let i = -fenceHalf; i <= fenceHalf; i += 6) {
    [[i, -fenceHalf], [i, fenceHalf], [-fenceHalf, i], [fenceHalf, i]].forEach(([x, z]) => {
      if (fi >= fenceInstCount) return;
      const y0 = getGroundHeight(x, z);
      dummy.scale.setScalar(1);
      dummy.position.set(x, y0 + 1, z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      fenceInst.setMatrixAt(fi++, dummy.matrix);
    });
  }
  fenceInst.count = fi;
  fenceInst.instanceMatrix.needsUpdate = true;
  scene.add(fenceInst);

  /* ---------------- Pickups ---------------- */
  function spawnPickup(x, z, type) {
    const y0 = getGroundHeight(x, z);
    let mesh;
    if (type === 'medkit') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.5), new THREE.MeshStandardMaterial({ color: 0xd8d8d8, emissive: 0x226622, emissiveIntensity: 0.4 }));
    } else if (type === 'fuel') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.5, 0.22), new THREE.MeshStandardMaterial({ color: 0xb14a2a, emissive: 0x552200, emissiveIntensity: 0.35 }));
    } else {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.3, 0.6), new THREE.MeshStandardMaterial({ color: 0x2f3a2a, emissive: 0x554411, emissiveIntensity: 0.35 }));
    }
    mesh.position.set(x, y0 + 0.5, z);
    mesh.castShadow = true;
    scene.add(mesh);
    pickups.push({ mesh, type, taken: false, baseY: y0 + 0.5 });
  }
  for (let i = 0; i < 10; i++) spawnPickup(randRange(-90, 90), randRange(-90, 90), 'ammo');
  for (let i = 0; i < 6; i++) spawnPickup(randRange(-90, 90), randRange(-90, 90), 'medkit');
  for (let i = 0; i < 5; i++) spawnPickup(randRange(-120, 120), randRange(-120, 120), 'fuel');
  for (let i = 0; i < 4; i++) spawnPickup(TOWN.x + randRange(-40, 40), TOWN.z + randRange(-40, 40), 'ammo');

  function updatePickups(t) {
    for (const p of pickups) {
      if (p.taken) continue;
      p.mesh.position.y = p.baseY + Math.sin(t * 2 + p.mesh.position.x) * 0.12;
      p.mesh.rotation.y = t * 1.2;
    }
  }

  /* ---------------- Wind update ---------------- */
  let gustPhase = Math.random() * 100;
  function updateWind(dt, t) {
    windUniforms.uWindTime.value = t;
    gustPhase += dt * 0.27;
    const gust = Math.max(0, Math.sin(gustPhase) * 0.6 + Math.sin(gustPhase * 2.3) * 0.4);
    windUniforms.uGust.value = gust;
    // slowly rotating wind direction
    const ang = t * 0.045;
    windUniforms.uWindDir.value.set(Math.cos(ang), Math.sin(ang * 1.3));
    windUniforms.uWindStrength.value = 0.85 + Math.sin(t * 0.11) * 0.25;
    return gust;
  }

  /* ---------------- Water update ---------------- */
  function updateWater(t, camPos, dayFactor) {
    const u = water.material.uniforms;
    u.uTime.value = t;
    u.uCamPos.value.copy(camPos);
    u.uSunDir.value.copy(sun.position).normalize();
    u.uDayFactor.value = dayFactor;
  }

  /* ---------------- Day/night cycle ---------------- */
  const dayLength = 240; // seconds for a full cycle
  let lastDayFactor = 1;
  function updateDayNight(t) {
    const angle = (t / dayLength) * Math.PI * 2 - Math.PI / 2;
    const sunHeight = Math.sin(angle);
    sun.position.set(Math.cos(angle) * 200, Math.max(sunHeight, 0.05) * 200, 60);
    sun.target.position.set(0, 0, 0);

    const dayFactor = THREE.MathUtils.clamp(sunHeight * 1.4 + 0.3, 0, 1);
    sun.intensity = 0.15 + dayFactor * 1.6;
    hemi.intensity = 0.25 + dayFactor * 0.75;

    const dayTop = new THREE.Color(0x4d84c4), nightTop = new THREE.Color(0x050912);
    const dayBottom = new THREE.Color(0xdce9f0), nightBottom = new THREE.Color(0x141c28);
    sky.material.uniforms.topColor.value.lerpColors(nightTop, dayTop, dayFactor);
    sky.material.uniforms.bottomColor.value.lerpColors(nightBottom, dayBottom, dayFactor);
    scene.fog.color.lerpColors(nightBottom, dayBottom, dayFactor);

    // artificial lights follow the cycle
    const night = 1 - dayFactor;
    for (const l of streetLamps) {
      l.light.intensity = night * 1.5;
      l.headMat.emissiveIntensity = 0.1 + night * 1.4;
    }
    for (const h of houses) {
      h.lamp.intensity = night * 1.15;
      h.lampMesh.material.emissiveIntensity = 0.15 + night * 1.5;
    }

    lastDayFactor = dayFactor;
    return dayFactor;
  }

  return {
    colliders, pickups, coverPoints, houses, convoyWaypoints,
    updatePickups, updateDayNight, updateWind, updateWater,
    sun, hemi, ground, addBoxCollider, spawnPickup,
    water, windUniforms,
    get dayFactor() { return lastDayFactor; },
  };
}
