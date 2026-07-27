import * as THREE from 'three';

/*
  Post-processing chain built on the real three.js EffectComposer:
    RenderPass -> UnrealBloomPass -> GradePass (vignette + color grading) -> OutputPass

  The addon modules are imported dynamically so that if the CDN copy of
  examples/jsm is unavailable the game still runs (it just renders directly).
*/

export const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 1.05 },     // vignette strength
    uVignetteSoft: { value: 0.62 }, // vignette falloff
    uExposure: { value: 1.02 },
    uContrast: { value: 1.09 },
    uSaturation: { value: 1.12 },
    uLift: { value: new THREE.Vector3(0.008, 0.012, 0.022) },  // shadow tint (cool)
    uGain: { value: new THREE.Vector3(1.045, 1.0, 0.94) },     // highlight tint (warm)
    uNight: { value: 0.0 },         // 0 = day, 1 = night (extra desaturation + blue)
    uGrain: { value: 0.035 },
    uTime: { value: 0.0 },
    uChroma: { value: 0.0016 },     // edge chromatic aberration
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    uniform float uVignetteSoft;
    uniform float uExposure;
    uniform float uContrast;
    uniform float uSaturation;
    uniform vec3  uLift;
    uniform vec3  uGain;
    uniform float uNight;
    uniform float uGrain;
    uniform float uTime;
    uniform float uChroma;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);

      // --- chromatic aberration towards the edges ---
      vec2 off = c * uChroma * (0.35 + r2 * 3.0);
      vec3 col;
      col.r = texture2D(tDiffuse, uv + off).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - off).b;

      // --- exposure ---
      col *= uExposure;

      // --- lift / gain color grading ---
      col = uLift + col * (uGain - uLift);

      // --- contrast around mid grey ---
      col = (col - 0.5) * uContrast + 0.5;

      // --- saturation ---
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float sat = mix(uSaturation, uSaturation * 0.55, uNight);
      col = mix(vec3(luma), col, sat);

      // --- night: cool blue shift ---
      col = mix(col, col * vec3(0.72, 0.82, 1.18), uNight * 0.55);

      // --- vignette ---
      float vig = smoothstep(0.95, uVignetteSoft * 0.25, r2 * uVignette * 1.9);
      col *= mix(1.0, vig, 0.85);

      // --- film grain (stronger at night) ---
      float g = hash(uv * vec2(1024.0, 768.0) + fract(uTime) * 91.7) - 0.5;
      col += g * uGrain * mix(1.0, 2.2, uNight);

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

const BASE = 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/';

export async function createPostFX(renderer, scene, camera) {
  const api = {
    available: false,
    enabled: true,
    composer: null,
    bloomPass: null,
    gradePass: null,
    setSize(w, h) { if (this.composer) this.composer.setSize(w, h); },
    setNight(nightFactor) {
      if (this.gradePass) this.gradePass.uniforms.uNight.value = nightFactor;
      if (this.bloomPass) this.bloomPass.strength = 0.42 + nightFactor * 0.75;
    },
    setTime(t) { if (this.gradePass) this.gradePass.uniforms.uTime.value = t; },
    toggle() {
      if (!this.available) return false;
      this.enabled = !this.enabled;
      return this.enabled;
    },
    render(dt) {
      if (this.available && this.enabled) this.composer.render(dt);
      else renderer.render(scene, camera);
    },
  };

  try {
    const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { ShaderPass }, { OutputPass }] =
      await Promise.all([
        import(BASE + 'postprocessing/EffectComposer.js'),
        import(BASE + 'postprocessing/RenderPass.js'),
        import(BASE + 'postprocessing/UnrealBloomPass.js'),
        import(BASE + 'postprocessing/ShaderPass.js'),
        import(BASE + 'postprocessing/OutputPass.js'),
      ]);

    const composer = new EffectComposer(renderer);
    composer.setPixelRatio(Math.min(devicePixelRatio, 2));
    composer.setSize(window.innerWidth, window.innerHeight);

    composer.addPass(new RenderPass(scene, camera));

    const bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.55,  // strength
      0.7,   // radius
      0.82,  // threshold — only bright things (muzzle flash, sun, water glints) bloom
    );
    composer.addPass(bloom);

    const grade = new ShaderPass(GradeShader);
    composer.addPass(grade);

    const output = new OutputPass();
    composer.addPass(output);

    api.available = true;
    api.composer = composer;
    api.bloomPass = bloom;
    api.gradePass = grade;
  } catch (err) {
    console.warn('[postfx] EffectComposer unavailable, falling back to direct rendering:', err);
  }

  return api;
}
