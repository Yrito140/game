// Small deterministic value-noise so hills look natural without external libs.
function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}
function smooth(t) { return t * t * (3 - 2 * t); }

export function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  const u = smooth(xf), v = smooth(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/* ---------------- Lake / pond ---------------- */
// The pond is carved into the heightmap so the water plane always has a basin.
export const POND = { x: -118, z: 92, radius: 40, depth: 5.2 };
export const WATER_LEVEL = -1.15;

// Signed "how deep inside the pond are we" factor in [0..1].
export function pondFactor(x, z) {
  const d = Math.hypot(x - POND.x, z - POND.z);
  if (d >= POND.radius) return 0;
  const t = 1 - d / POND.radius;
  return smooth(Math.min(1, t * 1.35));
}

// Flat plateau near spawn/base area, rolling hills further out, pond basin carved in.
export function getGroundHeight(x, z) {
  const distFromCenter = Math.hypot(x, z);
  const flatRadius = 65;
  const blend = Math.min(1, Math.max(0, (distFromCenter - flatRadius) / 60));
  let h = 0;
  if (blend > 0) {
    const n1 = valueNoise(x * 0.02, z * 0.02);
    const n2 = valueNoise(x * 0.06, z * 0.06) * 0.35;
    h = (n1 + n2) * 9 * blend;
  }
  // Town district is levelled so houses/interiors sit flush on the ground.
  const townBlend = townFlatFactor(x, z);
  h *= (1 - townBlend);
  h += TOWN.baseHeight * townBlend;
  // Carve the lake basin.
  const pf = pondFactor(x, z);
  h -= POND.depth * pf;
  return h;
}

export function isUnderWater(x, z, y) {
  return pondFactor(x, z) > 0.02 && y < WATER_LEVEL;
}

/* ---------------- Town district ---------------- */
export const TOWN = { x: 110, z: -95, halfSize: 62, baseHeight: 0.6 };

export function townFlatFactor(x, z) {
  const dx = Math.abs(x - TOWN.x), dz = Math.abs(z - TOWN.z);
  const d = Math.max(dx, dz);
  const inner = TOWN.halfSize;
  const outer = TOWN.halfSize + 26;
  if (d <= inner) return 1;
  if (d >= outer) return 0;
  return smooth(1 - (d - inner) / (outer - inner));
}

export function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
export function randRange(min, max) { return min + Math.random() * (max - min); }
export function choice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
export function lerp(a, b, t) { return a + (b - a) * t; }
