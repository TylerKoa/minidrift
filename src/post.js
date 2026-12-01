// Post: bloom, tilt-shift (the "tiny diorama" blur), tone mapping, then a soft grade + vignette.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const TiltShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uDir: { value: new THREE.Vector2(1, 0) },
    uFocus: { value: 0.45 },
    uBand: { value: 0.14 },
    uAmount: { value: 1.5 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform vec2 uDir;
    uniform float uFocus;
    uniform float uBand;
    uniform float uAmount;
    varying vec2 vUv;
    void main() {
      float d = abs(vUv.y - uFocus);
      float amt = smoothstep(uBand, uBand + 0.32, d) * uAmount;
      vec2 off = uDir / uRes * amt;
      vec4 sum = texture2D(tDiffuse, vUv) * 0.2270270270;
      sum += texture2D(tDiffuse, vUv + off * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv - off * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv + off * 3.2307692308) * 0.0702702703;
      sum += texture2D(tDiffuse, vUv - off * 3.2307692308) * 0.0702702703;
      gl_FragColor = sum;
    }`,
};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSat: { value: 1.08 },
    uVignette: { value: 0.32 },
    uGrain: { value: 0.018 },
    uTime: { value: 0 },
    uWarm: { value: 0.0 },
  },
  vertexShader: TiltShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSat;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uTime;
    uniform float uWarm;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      float l = dot(c.rgb, vec3(0.299, 0.587, 0.114));
      c.rgb = mix(vec3(l), c.rgb, uSat);
      c.rgb += vec3(0.012, 0.006, -0.004) * uWarm;
      vec2 d = vUv - 0.5;
      c.rgb *= clamp(1.0 - dot(d, d) * uVignette * 2.2, 0.0, 1.0);
      float n = fract(sin(dot(vUv * 913.0 + uTime * 37.0, vec2(12.9898, 78.233))) * 43758.5453);
      c.rgb += (n - 0.5) * uGrain;
      gl_FragColor = c;
    }`,
};

export class Post {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.28, 0.55, 0.95);
    this.tiltH = new ShaderPass(TiltShader);
    this.tiltV = new ShaderPass(TiltShader);
    this.tiltV.uniforms.uDir.value.set(0, 1);
    this.output = new OutputPass();
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.tiltH);
    this.composer.addPass(this.tiltV);
    this.composer.addPass(this.output);
    this.composer.addPass(this.grade);
  }

  setSize(w, h, pr) {
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    const res = new THREE.Vector2(w * pr, h * pr);
    this.tiltH.uniforms.uRes.value.copy(res);
    this.tiltV.uniforms.uRes.value.copy(res);
  }

  setTilt(focus, band, amount) {
    for (const p of [this.tiltH, this.tiltV]) {
      p.uniforms.uFocus.value = focus;
      p.uniforms.uBand.value = band;
      p.uniforms.uAmount.value = amount;
    }
    const on = amount > 0.05;
    this.tiltH.enabled = on;
    this.tiltV.enabled = on;
  }

  setNight(n) {
    this.bloom.strength = 0.22 + n * 0.45;
    this.bloom.threshold = 0.95 - n * 0.25;
  }

  render(dt) {
    this.grade.uniforms.uTime.value += dt;
    this.composer.render(dt);
  }
}
