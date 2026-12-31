// F34 walkthrough: light is baked in Blender (lightmaps + one 360 degree reflection image per room); three.js only displays it.
import * as THREE from 'three';
import { Reflector } from './lib/Reflector.js';

const $ = id => document.getElementById(id);
const canvas = $('c'), touch = matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('touch', touch);

// ---------- loading, with the plan drawn as progress ----------
const D = await (await fetch('./data/scene.json')).json();
const planSVG = () => {
  const r = D.plan.filter(p => p.id !== 'corr').map(p => p.r), x0 = Math.min(...r.map(a => a[0])) - .3, z0 = Math.min(...r.map(a => a[1])) - .2, x1 = Math.max(...r.map(a => a[2])) + .3, z1 = 11.9 > Math.max(...r.map(a => a[3])) ? 11.9 : Math.max(...r.map(a => a[3])) + .3;
  return [`${x0} ${z0} ${x1 - x0} ${z1 - z0}`, D.walls.map(w => `<rect class="wall" x="${w[0]}" y="${w[1]}" width="${w[2] - w[0]}" height="${w[3] - w[1]}"/>`).join('') + D.wins.map(w => `<rect class="win" x="${w[0]}" y="${w[1]}" width="${w[2] - w[0]}" height="${w[3] - w[1]}"/>`).join('')];
};
const [VB, WALLS] = planSVG();
$('lsvg').setAttribute('viewBox', VB); $('lsvg').innerHTML = WALLS;
const lw = [...$('lsvg').children]; lw.forEach(e => e.style.opacity = .08);
const files = {}, total = D.files.reduce((a, f) => a + f[1], 0); let got = 0;
const progressDay = n => { got += n; const p = Math.min(1, got / total); $('lt').textContent = `Opening F34, ${Math.round(p * 100)}%`; lw.forEach((e, i) => { if (i < p * lw.length) e.style.opacity = 1; }); };
async function load(f, progress = progressDay) {
  const r = await fetch('./' + f); if (!r.ok) throw new Error(f + ' ' + r.status);
  if (!r.body) { const b = await r.blob(); progress(b.size); return b; }
  const rd = r.body.getReader(), parts = []; for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); progress(value.length); }
  return new Blob(parts, { type: r.headers.get('content-type') || '' });
}
const queue = D.files.map(f => f[0]);
await Promise.all([...Array(6)].map(async () => { while (queue.length) { const f = queue.shift(); files[f] = await load(f); } }))
  .catch(e => { $('lt').textContent = 'Could not load. Check the connection and reload.'; throw e; });
const image = f => new Promise((ok, no) => { const i = new Image(), t = /png$/.test(f) ? 'image/png' : 'image/webp'; i.onload = () => { URL.revokeObjectURL(i.src); ok(i); }; i.onerror = no; i.src = URL.createObjectURL(files[f].slice(0, files[f].size, t)); });

// ---------- renderer ----------
const chunk = THREE.ShaderChunk, agx = chunk.tonemapping_pars_fragment;   // AgX with a little more contrast, as in the Blender renders
{ const a = agx.indexOf('vec3 AgXToneMapping'), b = agx.indexOf('return color;', a), body = agx.slice(agx.indexOf('{', a) + 1, b);
  const look = 'color = pow(max(color, 0.0), vec3(1.18)); float agxL = dot(color, vec3(0.2126, 0.7152, 0.0722)); color = agxL + 1.12 * (color - agxL);\n';
  const k = body.indexOf('color = AgXOutsetMatrix');
  chunk.tonemapping_pars_fragment = agx.replace(/vec3 CustomToneMapping\( vec3 color \) \{ return color; \}/, `vec3 CustomToneMapping( vec3 color ) {${body.slice(0, k)}${look}${body.slice(k)} return color; }`); }
const R = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
R.toneMapping = THREE.CustomToneMapping;
const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(60, 1, .03, 600); cam.rotation.order = 'YXZ';
const aniso = Math.min(8, R.capabilities.getMaxAnisotropy());

function floatEquirect(img, scale) {   // 4th-root coded image -> half-float panorama
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const s = g.getImageData(0, 0, c.width, c.height).data, w = c.width, h = c.height, o = new Uint16Array(w * h * 4), lut = new Uint16Array(256);
  for (let i = 0; i < 256; i++) lut[i] = THREE.DataUtils.toHalfFloat((i / 255) ** 4 * scale);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = (y * w + x) * 4, b = ((h - 1 - y) * w + x) * 4; o[b] = lut[s[a]]; o[b + 1] = lut[s[a + 1]]; o[b + 2] = lut[s[a + 2]]; o[b + 3] = 15360; }
  const t = new THREE.DataTexture(o, w, h, THREE.RGBAFormat, THREE.HalfFloatType); t.mapping = THREE.EquirectangularReflectionMapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}
async function rooms(dir) { const pm = new THREE.PMREMGenerator(R), out = []; for (const z of D.zones) { const t = floatEquirect(await image(`${dir}env_${z.id}.webp`), 16); out.push(pm.fromEquirectangular(t)); t.dispose(); } pm.dispose(); return out; }
let envRT = await rooms('data/'); const envs = envRT.map(t => t.texture);
const plain = async f => { const t = new THREE.Texture(await image(f)); t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
const LM = [], LS = []; for (let i = 0; i < D.pages; i++) { LM.push(await plain(`data/lm${i}.webp`)); LS.push(await plain(`data/ls${i}.png`)); }
const texs = {};
for (const m of D.mats) for (const [k, n] of [[m.t, false], [m.n && m.t + '_n', true]]) if (k && !texs[k]) {
  const t = new THREE.Texture(await image(`tex/${k}.webp`)); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; if (!n) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; texs[k] = t; }

// ---------- materials: baked light + room reflections that follow the room's box ----------
const lits = [];   // everything that changes between day and evening
function patch(mat, z, pg, geo, m) {
  const Z = D.zones[z], u = { lmA: { value: pg == null ? null : LM[pg] }, lmS: { value: pg == null ? null : LS[pg] }, bMin: { value: new THREE.Vector3(Z.a[0], 0, Z.a[1]) }, bMax: { value: new THREE.Vector3(Z.b[0], 2.9, Z.b[1]) }, bPos: { value: new THREE.Vector3(...Z.p) }, zl: { value: Z.l } };
  const lit = pg != null; lits.push({ mat, z, pg, u, geo, m });
  mat.onBeforeCompile = s => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute vec2 luv; attribute float lsc; centroid varying vec2 vL; varying float vS; varying vec3 vW;`).replace('#include <project_vertex>', `#include <project_vertex>\nvL = luv; vS = lsc; vW = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\ncentroid varying vec2 vL; varying float vS; varying vec3 vW; uniform sampler2D lmA, lmS; uniform vec3 bMin, bMax, bPos; uniform float zl;`)
      .replace('#include <lights_fragment_maps>', `
        ${lit ? `vec3 L = texture2D(lmA, vL).rgb; L *= L * exp2(texture2D(lmS, vL).r * 14.0 - 10.0) * vS; irradiance += L * PI; float occ = clamp(dot(L, vec3(.33)) / (zl * .8), .12, 1.0);` : 'float occ = 1.0;'}
        vec3 rv = reflect(-geometryViewDir, geometryNormal); rv = normalize(mix(rv, geometryNormal, material.roughness * material.roughness));
        rv = inverseTransformDirection(rv, viewMatrix);
        vec3 ip = clamp(vW, bMin + .01, bMax - .01); vec3 t1 = (bMax - ip) / rv, t2 = (bMin - ip) / rv; vec3 tm = max(t1, t2); float tt = min(min(tm.x, tm.y), tm.z);
        rv = ip + rv * tt - bPos;
        radiance += textureCubeUV(envMap, normalize(rv), material.roughness).rgb * occ;`);
  };
  mat.customProgramCacheKey = () => 'f34' + lit; return mat;
}
const scale = a => Float32Array.from(a, v => 2 ** ((v - 30000) / 2000));
const world = new THREE.Group(); scene.add(world); const solid = [];
const raw = async f => { const s = atob(JSON.parse(await files[f].text())), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); delete files[f]; return a; };
const bin = (await raw('data/geo.json')).buffer, O1 = D.o, Q1 = D.ext / 65535, Q2 = D.ext2 / 65535;
// doors, flaps and drawers are vertex ranges inside the merged meshes; what is inside is only drawn while something in front of it is open
const doors = D.doors.map(d => ({ ...d, parts: [], mirrors: [] })), cells = Array.from({ length: D.cells }, () => []);
const opens = D.opens.map((o, i) => ({ ...o, i, open: false, a: 0, shown: 0, doors: doors.filter(d => d.o === i) }));
const movable = (G, mv) => { const p = G.attributes.position, n = G.attributes.normal, P0 = p.array.slice(), N0 = n.array.slice(); p.setUsage(THREE.DynamicDrawUsage); n.setUsage(THREE.DynamicDrawUsage); for (const [d, s, c] of mv) doors[d].parts.push({ G, P0, N0, s, c }); G.computeBoundingSphere(); G.boundingSphere.radius += 1.3; };
function pose(d, a) {   // hinge upright (y) or lying (z), or slide (d)
  const ang = d.k === 'd' ? 0 : d.v * a, c = Math.cos(ang), s = Math.sin(ang), t = d.k === 'd' ? d.v.map(v => v * a) : [0, 0, 0], [px, py, pz] = d.p, y = d.k === 'y', z = d.k === 'z';
  const turn = (b, i, o, x0, y0, z0, w) => { const x = b[i] - x0, v = b[i + 1] - y0, q = b[i + 2] - z0; o[i] = (y ? c * x + s * q : z ? c * x - s * v : x) + x0 + w[0]; o[i + 1] = (z ? s * x + c * v : v) + y0 + w[1]; o[i + 2] = (y ? c * q - s * x : q) + z0 + w[2]; };
  for (const g of d.parts) { const P = g.G.attributes.position, N = g.G.attributes.normal, m = N.itemSize; for (let i = g.s; i < g.s + g.c; i++) { turn(g.P0, i * 3, P.array, px, py, pz, t); if (ang || a === 0) turn(g.N0, i * m, N.array, 0, 0, 0, [0, 0, 0]); } P.addUpdateRange(g.s * 3, g.c * 3); P.needsUpdate = true; if (d.k !== 'd') { N.addUpdateRange(g.s * m, g.c * m); N.needsUpdate = true; } }
  for (const m of d.mirrors) { const e = [...m.userData.c]; turn(e, 0, e, px, py, pz, t); m.position.set(...e); m.rotation.y = m.userData.ry + (y ? ang : 0); }
}
for (const g of D.groups) {
  const O = g.f ? D.o2 : O1, Q = g.f ? Q2 : Q1;
  const m = D.mats[g.m], v = new Uint16Array(bin, g.v, g.nv * 8), n = new Int8Array(bin, g.n, g.nv * 4), P = new Float32Array(g.nv * 3), U = new Float32Array(g.nv * 2), L = new Uint16Array(g.nv * 2);
  for (let i = 0; i < g.nv; i++) { P[i * 3] = v[i * 8] * Q + O[0]; P[i * 3 + 1] = v[i * 8 + 1] * Q + O[1]; P[i * 3 + 2] = v[i * 8 + 2] * Q + O[2]; U[i * 2] = v[i * 8 + 4] / 65535 * g.us + g.uo[0]; U[i * 2 + 1] = v[i * 8 + 5] / 65535 * g.us + g.uo[1]; L[i * 2] = v[i * 8 + 6]; L[i * 2 + 1] = v[i * 8 + 7]; }
  const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.BufferAttribute(P, 3)); G.setAttribute('normal', new THREE.BufferAttribute(n, 4, true)); G.setAttribute('uv', new THREE.BufferAttribute(U, 2)); G.setAttribute('luv', new THREE.BufferAttribute(L, 2, true));
  G.setAttribute('lsc', new THREE.BufferAttribute(scale(new Uint16Array(bin, g.s, g.nv)), 1)); G.setIndex(new THREE.BufferAttribute(g.i32 ? new Uint32Array(bin, g.i, g.ni) : new Uint16Array(bin, g.i, g.ni), 1));
  const M = new THREE.MeshStandardMaterial({ roughness: m.r, metalness: m.m, envMap: envs[g.z], map: m.t ? texs[m.t] : null, normalMap: m.n ? texs[m.t + '_n'] : null });
  M.color.setRGB(...m.c, THREE.LinearSRGBColorSpace);
  if (m.e) { M.emissive.copy(M.color); M.emissiveIntensity = m.e * .5; }
  if (m.ds) M.side = THREE.DoubleSide;
  if (m.a) { M.alphaTest = .4; M.side = THREE.DoubleSide; }
  if (m.o < 1) { M.transparent = true; M.opacity = m.k === 'sheer' ? .72 : m.o; M.side = THREE.DoubleSide; M.depthWrite = m.k !== 'sheer'; }
  const o = new THREE.Mesh(G, patch(M, g.z, g.pg, G, m)); o.matrixAutoUpdate = false; if (g.f) o.frustumCulled = false; if (m.o < 1) o.renderOrder = 2; world.add(o); if (g.mv) { o.userData.mv = g.mv; movable(G, g.mv); } if (g.w != null) { o.visible = false; o.userData.w = g.w; cells[g.w].push(o); } if (m.k !== 'sheer') solid.push(o);
}
{ // clear panes
  const by = {}; for (const g of D.glass) (by[g[3] + g[2] + (g[4] != null ? 'm' : '')] ||= []).push(g);
  for (const k in by) { const pos = [], nor = [], idx = [], mv = [];
    for (const [a, b, , , dr] of by[k]) { const d = [0, 1, 2].map(i => b[i] - a[i]), ax = d.indexOf(Math.min(...d)), [p, q] = [0, 1, 2].filter(i => i !== ax), c = (a[ax] + b[ax]) / 2, s = pos.length / 3; if (dr != null) mv.push([dr, s, 4]);
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const t = [0, 0, 0]; t[ax] = c; t[p] = u ? b[p] : a[p]; t[q] = v ? b[q] : a[q]; pos.push(...t); const n = [0, 0, 0]; n[ax] = 1; nor.push(...n); } idx.push(s, s + 1, s + 2, s, s + 2, s + 3); }
    const G = new THREE.BufferGeometry(); G.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); G.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); G.setAttribute('luv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2)); G.setIndex(idx);
    const z = by[k][0][3], kind = by[k][0][2], f = kind === 'flute', sm = kind === 'smoke', M = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: f ? .15 : .03, envMap: envs[z], transparent: true, opacity: f ? .10 : sm ? .55 : .06, side: THREE.DoubleSide, depthWrite: false }); if (f) M.color.set(0x667070); if (sm) M.color.set(0x0b0c0d);
    const o = new THREE.Mesh(G, patch(M, z, null)); o.renderOrder = 3; world.add(o); if (mv.length) { movable(G, mv); o.userData.mv = mv; solid.push(o); } } }
// outside view: one panorama for the windows and balcony, one for the entrance corridor
const skyT = async f => { const t = await plain(f); t.wrapS = THREE.RepeatWrapping; return t; }, sky = await skyT('data/outside.webp'), sky2 = await skyT('data/outside2.webp');
const skyM = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, uniforms: { t: { value: sky }, t2: { value: sky2 }, side: { value: 0 }, k: { value: 1 } }, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position.z = gl_Position.w * .9999998; }',
  fragmentShader: `varying vec3 d; uniform sampler2D t, t2; uniform float k, side; void main(){ vec3 n = normalize(d); float v = asin(clamp(n.y, -1., 1.)) / 3.14159265 + .5; vec2 q = vec2(atan(n.z, n.x) / 6.2831853 + .5, clamp((v - .2) / .6, .002, .998)); bool e = side > 1.5 || n.z < 0. || (side > .5 && n.x > .3); vec3 c = e ? texture2D(t2, q).rgb : texture2D(t, q).rgb; c *= c; c *= c * 16.0 * k; gl_FragColor = vec4(c, 1.0);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n}` });
const skyO = new THREE.Mesh(new THREE.SphereGeometry(100, 48, 24), skyM); skyO.frustumCulled = false; skyO.renderOrder = 1; scene.add(skyO);
// mirrors: live reflection, only for the room you are in
const mirrors = D.mirrors.map(m => {
  const s = new THREE.Shape(), w = m.w / 2, h = m.h / 2, r = m.shape === 'round' ? .08 : .004;
  if (m.shape === 'circle') s.absarc(0, 0, w, 0, Math.PI * 2); else { s.moveTo(-w + r, -h); s.lineTo(w - r, -h); s.quadraticCurveTo(w, -h, w, -h + r); s.lineTo(w, h - r); s.quadraticCurveTo(w, h, w - r, h); s.lineTo(-w + r, h); s.quadraticCurveTo(-w, h, -w, h - r); s.lineTo(-w, -h + r); s.quadraticCurveTo(-w, -h, -w + r, -h); }
  const o = new Reflector(new THREE.ShapeGeometry(s, 24), { textureWidth: 768, textureHeight: Math.round(Math.min(1024, 768 * m.h / m.w)), clipBias: .002, multisample: 2, color: 0x7b7d7d });
  o.position.set(...m.c); o.rotation.y = m.ax === 0 ? m.s * Math.PI / 2 : m.s > 0 ? 0 : Math.PI; o.visible = false; o.userData = m; m.ry = o.rotation.y; if (m.d != null) doors[m.d].mirrors.push(o); scene.add(o); return o; });

// ---------- walking ----------
const GR = D.grid, bits = await raw('data/walk.json');
const cell = (i, j) => i >= 0 && j >= 0 && i < GR.w && j < GR.h && (bits[(j * GR.w + i) >> 3] >> (7 - ((j * GR.w + i) & 7))) & 1;
const ok = (x, z) => cell(Math.floor((x - GR.x) / GR.c), Math.floor((z - GR.z) / GR.c));
const near = (x, z, max = 2.5) => { const a = Math.floor((x - GR.x) / GR.c), b = Math.floor((z - GR.z) / GR.c); let best = null, bd = 1e9; const n = Math.ceil(max / GR.c); for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) { const d = i * i + j * j; if (d < bd && cell(a + i, b + j)) { bd = d; best = [a + i, b + j]; } } return best; };
const toW = c => [GR.x + (c[0] + .5) * GR.c, GR.z + (c[1] + .5) * GR.c];
// how far each spot is from the nearest thing: tight gaps are allowed, but a walk keeps clear of furniture where it can
const gap = (() => { const W = GR.w, H = GR.h, f = new Float32Array(W * H); for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) f[j * W + i] = cell(i, j) ? 99 : 0; const m = (a, b, d) => { if (f[b] + d < f[a]) f[a] = f[b] + d; }; for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) { const a = j * W + i; m(a, a - 1, 1); m(a, a - W, 1); m(a, a - W - 1, 1.41); m(a, a - W + 1, 1.41); } for (let j = H - 2; j; j--) for (let i = W - 2; i; i--) { const a = j * W + i; m(a, a + 1, 1); m(a, a + W, 1); m(a, a + W + 1, 1.41); m(a, a + W - 1, 1.41); } return f; })();
const room = (x, z) => gap[Math.floor((z - GR.z) / GR.c) * GR.w + Math.floor((x - GR.x) / GR.c)] || 0, EASY = 5;
const clear = (a, b) => { const e = Math.hypot(b[0] - a[0], b[1] - a[1]) > .5 ? Math.min(EASY, room(...a), room(...b)) : 1;  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / .03); for (let i = 0; i <= n; i++) if (room(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) < e) return false; return true; };
function route(from, to) {   // shortest walk around furniture, then straightened
  const W = GR.w, N = W * GR.h, s = near(...from), t = near(...to); if (!s || !t) return []; const S = s[1] * W + s[0], T = t[1] * W + t[0], dist = new Float32Array(N).fill(1e9), prev = new Int32Array(N).fill(-1), bk = [[]]; dist[S] = 0; bk[0].push(S);
  for (let d = 0; d < bk.length; d++) for (let q = 0; q < (bk[d] || []).length; q++) { const c = bk[d][q]; if (Math.round(dist[c] * 5) !== d) continue; if (c === T) { d = 1e9; break; } const x = c % W, y = (c - x) / W;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { if (!(i || j) || !cell(x + i, y + j)) continue; const e = c + j * W + i, nd = dist[c] + (i && j ? 1.414 : 1) * (1 + Math.max(0, EASY - gap[e]) * .8); if (nd < dist[e] - 1e-4) { dist[e] = nd; prev[e] = c; (bk[Math.round(nd * 5)] ||= []).push(e); } } }
  if (prev[T] < 0) return []; const path = []; for (let c = T; c >= 0; c = prev[c]) path.push(toW([c % W, Math.floor(c / W)])); path.reverse();
  const out = []; let a = 0; while (a < path.length - 1) { let b = path.length - 1; while (b > a + 1 && !clear(path[a], path[b])) b = b - a > 40 ? b - 8 : b - 1; out.push(path[b]); a = b; } return out;
}
const EYE = 1.52, me = { x: 0, y: 1.52, z: 0, yaw: 0, pitch: 0, fov: 0 }; let path = [], vx = 0, vz = 0, dirty = 3, expo = 0;
const wake = (n = 3) => { dirty = Math.max(dirty, n); };
function put(p) { path = []; vx = vz = 0; upright(); [me.x, me.z] = p.p; const [x, y, z] = p.look; me.yaw = Math.atan2(-(x - me.x), -(z - me.z)); me.pitch = Math.atan2(y - EYE, Math.hypot(x - me.x, z - me.z)); expo = 0; wake(); }
const go = p => { $('fade').style.opacity = 1; setTimeout(() => { put(p); $('fade').style.opacity = 0; }, 190); };
const zoneAt = () => { const bm = D.zones[7]; if (!(me.x >= bm.a[0] && me.x <= bm.b[0] && me.z >= bm.a[1] && me.z <= bm.b[1])) for (const p of D.plan) if (p.z >= 0 && me.x >= p.r[0] && me.x <= p.r[2] && me.z >= p.r[1] && me.z <= p.r[3]) return p.z; let b = 0, bd = 1e9; D.zones.forEach((Z, i) => { const d = Math.max(Z.a[0] - me.x, me.x - Z.b[0], Z.a[1] - me.z, me.z - Z.b[1], 0); if (d < bd - 1e-6 || (d === bd && i >= 6 && i <= 8)) { bd = d; b = i; } }); return b; };
function wantExpo() { let w = 0, s = 0; for (const Z of D.zones) { const d = Math.max(Z.a[0] - me.x, me.x - Z.b[0], Z.a[1] - me.z, me.z - Z.b[1], 0), k = Math.max(0, 1 - d / .7); w += k; s += k * Math.log((eve ? .33 : /^(lobby|corr)$/.test(Z.id) ? .48 : .60) / Z.l ** .82); } return Math.exp(s / (w || 1)); }

// ---------- sitting: walk up to the seat, settle down, look around; walking or tapping stands you up again ----------
// box: what counts as the seat when tapped; at: [eye x, eye height, eye z, look at x, y, z, dot x, y, z]
const seats = [
  { id: 'sofa', box: [[5.7, 0, 2.02, 8.8, 1.05, 2.9], [5.7, 0, 2.02, 6.58, 1.05, 4.5]], at: [[6.28, 1.12, 3.75, 10.25, 1.12, 4.35, 6.3, .5, 3.75], [7.7, 1.12, 2.6, 10.1, .95, 4.6, 7.7, .5, 2.6]] },
  { id: 'bench', box: [[6.27, 0, 7.6, 6.8, 1.08, 9.26]], at: [[6.66, 1.2, 8.43, 9.2, .85, 8.43, 6.42, .9, 8.43]], from: [[6.72, 7.42], [6.72, 9.44]] },
  { id: 'bay', box: [[3.1, 0, 10.98, 5.12, .95, 11.62]], at: [[3.72, 1.24, 11.27, 5.6, 1.0, 12.3, 4.1, .62, 11.3]] },
  { id: 'master', box: [[3.0, 0, 8.3, 5.14, .95, 10.2]], at: [[3.5, 1.28, 9.25, 6.1, 1.15, 9.3, 4.2, .66, 9.25]] },
  { id: 'gbl', box: [[1.06, 0, 1.05, 3.16, .95, 2.95]], at: [[1.56, 1.28, 2.0, 4.8, 1.0, 1.9, 2.3, .66, 2.0]] },
  { id: 'gbs', box: [[12.36, 0, 4.2, 14.45, .95, 5.8]], at: [[13.95, 1.28, 5.01, 10.6, 1.1, 5.0, 13.2, .66, 5.01]] },
].map(s => ({ ...s, spots: s.at.map(a => ({ s, eye: a.slice(0, 3), look: a.slice(3, 6), p: a.slice(6) })) }));
let spot = null, want = null, ease = null, told = false; const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
function upright() { spot = want = ease = null; me.y = EYE; }
function glide(to, then) { const a = to.yaw == null ? 0 : Math.atan2(Math.sin(to.yaw - me.yaw), Math.cos(to.yaw - me.yaw)); ease = { t: 0, T: calm ? .01 : 1.05, f: [me.x, me.y, me.z, me.yaw, me.pitch], d: [to.x - me.x, to.y - me.y, to.z - me.z, a, to.pitch == null ? 0 : to.pitch - me.pitch], turn: to.yaw != null, then }; wake(); }
function settle(q) { const [x, y, z] = q.eye, [a, b, c] = q.look; vx = vz = 0; path = []; want = null; spot = q; glide({ x, y, z, yaw: Math.atan2(x - a, z - c), pitch: Math.atan2(b - y, Math.hypot(a - x, c - z)) }, () => { if (told) return; told = true; $('hint').textContent = touch ? 'Drag to look around, tap the floor or use the stick to stand up' : 'Drag to look around, click the floor or walk to stand up'; $('hint').style.opacity = 1; setTimeout(() => $('hint').style.opacity = 0, 4500); }); }
let foot = null; const foothold = q => { const l = q.s.from; if (l) return l.reduce((a, b) => Math.hypot(a[0] - me.x, a[1] - me.z) <= Math.hypot(b[0] - me.x, b[1] - me.z) ? a : b); const c = near(q.eye[0], q.eye[2]); return c && toW(c); };   // the floor beside the seat
function sit(q) { if (spot) return stand(() => sit(q)); foot = foothold(q); if (!foot) return; path = route([me.x, me.z], foot); want = q; wake(); }
function stand(then) { if (!spot || ease) return; const [x, z] = foot; glide({ x, y: EYE, z }, () => { spot = null; then && then(); }); }
const seatAt = p => seats.find(s => s.box.some(b => p.every((v, i) => v > b[i] - .04 && v < b[i + 3] + .04)));
const nearestSpot = (s, p) => s.spots.reduce((a, b) => Math.hypot(...a.p.map((v, i) => v - p[i])) <= Math.hypot(...b.p.map((v, i) => v - p[i])) ? a : b);

const keys = new Set(), K = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr', ShiftLeft: 'run', ShiftRight: 'run' };
addEventListener('keydown', e => { if (e.metaKey || e.ctrlKey || e.altKey) return; const k = K[e.code]; if (k && !/^(BUTTON)$/.test(document.activeElement?.tagName) || (k && /^Key/.test(e.code))) { keys.add(k); path = path.length && k !== 'run' && k !== 'tl' && k !== 'tr' ? [] : path; if (/Arrow/.test(e.code)) e.preventDefault(); wake(); } if (e.code === 'Escape') panel(null); if (e.code === 'KeyE' && !e.repeat) { const o = nearest(); if (o) o.spots ? sit(o.q) : toggle(o); } });
addEventListener('keyup', e => keys.delete(K[e.code])); addEventListener('blur', () => keys.clear());
let look = null, stick = { id: null, x: 0, y: 0 }; const pts = new Map(); let pinch = 0;
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); canvas.focus({ preventScroll: true }); pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size === 1) look = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false }; else { look && (look.moved = true); pinch = 0; } });
canvas.addEventListener('pointermove', e => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
  if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom((pinch - d) * .12); pinch = d; return; }
  if (!look || look.id !== e.pointerId) return; const dx = e.clientX - look.x, dy = e.clientY - look.y; look.x = e.clientX; look.y = e.clientY; if (Math.hypot(e.clientX - look.sx, e.clientY - look.sy) > 6) look.moved = true;
  if (look.moved) { const k = cam.fov * Math.PI / 180 / innerHeight * (touch ? 1.35 : 1); me.yaw += dx * k; me.pitch = Math.max(-1.3, Math.min(1.3, me.pitch + dy * k)); wake(); } });
const up = e => { pts.delete(e.pointerId); if (look && look.id === e.pointerId) { if (!look.moved && e.type === 'pointerup' && performance.now() - look.t < 450) tap(e.clientX, e.clientY); look = null; } };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
const zoom = d => { me.fov = Math.max(-28, Math.min(12, me.fov + d)); size(); }; canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.sign(e.deltaY) * 2.5); }, { passive: false });
const ray = new THREE.Raycaster();
function bounds(d) { const b = [9e9, 9e9, 9e9, -9e9, -9e9, -9e9]; for (const g of d.parts) { const P = g.G.attributes.position.array; for (let i = g.s; i < g.s + g.c; i++) for (let k = 0; k < 3; k++) { const v = P[i * 3 + k]; if (v < b[k]) b[k] = v; if (v > b[k + 3]) b[k + 3] = v; } } d.box = b; }
function toggle(o) { o.open = !o.open; wake(); }
function swing(dt) {   // doors and drawers ease open and shut
  let moving = false;
  for (const o of opens) { const t = o.open ? 1 : 0; if (o.a === t) continue; const e = t - o.a; o.a = Math.abs(e) < .003 ? t : o.a + e * (1 - Math.exp(-dt * 5)); o.doors.forEach(d => { pose(d, o.a); if (o.a === 1) bounds(d); }); moving = true; }
  if (moving) cells.forEach((l, c) => { const v = opens.some(o => o.a > 0 && o.c.includes(c)); l.forEach(m => { m.visible = v; }); });
  return moving;
}
// where each item sits when shut: its door front, taken back by the depth of the unit
for (const o of opens) { const b = [9e9, 9e9, 9e9, -9e9, -9e9, -9e9]; for (const d of o.doors) for (const g of d.parts) for (let i = g.s; i < g.s + g.c; i++) for (let k = 0; k < 3; k++) { const v = g.P0[i * 3 + k]; b[k] = Math.min(b[k], v); b[k + 3] = Math.max(b[k + 3], v); } for (const k of [0, 2]) { if (o.n[k] > 0) b[k] = b[k + 3] - o.h; if (o.n[k] < 0) b[k + 3] = b[k] + o.h; } o.box = b; }
const units = []; for (const o of opens) (units[o.u] ||= []).push(o);
const away = (b, p) => Math.hypot(...[0, 1, 2].map(k => Math.max(b[k] - p[k], 0, p[k] - b[k + 3])));
const enter = (b, p, d) => { let a = 0, z = 1e9; for (let i = 0; i < 3; i++) { if (Math.abs(d[i]) < 1e-9) { if (p[i] < b[i] || p[i] > b[i + 3]) return -1; continue; } const s = (b[i] - p[i]) / d[i], t = (b[i + 3] - p[i]) / d[i]; a = Math.max(a, Math.min(s, t)); z = Math.min(z, Math.max(s, t)); } return a <= z ? a : -1; };
function openAt(h) {   // a door or drawer itself; or, to close, anything of an open unit: what is inside, its shelves, top or sides
  if (h.distance > 4.5) return null; const u = h.object.userData, v = h.face?.a, p = h.point.toArray(); if (u.mv) { const m = u.mv.find(m => v >= m[1] && v < m[1] + m[2]); if (m) return opens[doors[m[0]].o]; }
  const on = opens.filter(o => o.open), closest = l => l.sort((a, b) => away(a.box, p) - away(b.box, p))[0] || null; if (!on.length) return null;
  if (u.w != null) { const l = on.filter(o => o.c.includes(u.w)); if (l.length) return closest(l); }
  const d = ray.ray.direction.toArray(), c = cam.position.toArray(); let best = null, bd = h.distance + .05; for (const o of on) { const t = enter(o.box, c, d); if (t >= 0 && t < bd) { bd = t; best = o; } } if (best) return best;   // seen through its opening
  return closest(on.filter(o => units[o.u].some(q => away(q.box, p) < .06)));
}
const seam = h => { const c = cam.position.toArray(), d = ray.ray.direction.toArray(); let b = null, bd = Math.min(4.5, h.distance - .03); for (const o of opens) { if (o.open || o.a) continue; const t = enter(o.box, c, d); if (t > 0 && t < bd) { bd = t; b = o; } } return b; };   // a tap that slips through the gap between two shut doors
// one small pulsing dot per unit, gone while anything in that unit is open
const dots = opens.map(() => { const e = document.createElement('i'); e.className = 'dot'; $('dots').append(e); return e; }), v3 = new THREE.Vector3();
const hidden = (p, q) => D.occ.concat(opens.flatMap(o => o.open && o.a === 1 ? o.doors.map(d => d.box) : [])).some(b => { let a = 0, z = .97; for (let i = 0; i < 3; i++) { const d = q[i] - p[i], lo = b[i], hi = b[i + 3]; if (Math.abs(d) < 1e-6) { if (p[i] < lo || p[i] > hi) return false; continue; } const s = (lo - p[i]) / d, t = (hi - p[i]) / d; a = Math.max(a, Math.min(s, t)); z = Math.min(z, Math.max(s, t)); if (a >= z) return false; } return true; });
const sdots = seats.map(() => { const e = document.createElement('i'); e.className = 'dot'; $('dots').append(e); return e; });
function placeDots() {
  const c = [me.x, me.y, me.z], seen = [];
  for (const o of opens) { o.xy = null; if (o.open || o.a > .02) continue; const d = o.p.map((v, i) => c[i] - v), l = Math.hypot(...d); if (l > 3.6 || (d[0] * o.n[0] + d[1] * o.n[1] + d[2] * o.n[2]) < .12 * l) continue; v3.set(...o.p).project(cam); if (v3.z > 1 || Math.abs(v3.x) > .98 || Math.abs(v3.y) > .97) continue; if (hidden(c, o.p.map((v, i) => v + o.n[i] * .03))) continue; seen.push([l, o, (v3.x + 1) / 2 * innerWidth, (1 - v3.y) / 2 * innerHeight]); }
  for (const [l, o, x, y] of seen) { o.xy = [x, y]; o.far = l; }
  units.forEach(U => { const l = U.some(o => o.open || o.a > .02) ? [] : U.filter(o => o.xy && o.far < 3.2), k = l.find(o => o.shown) || l.find(o => o.r) || l.sort((a, b) => a.far - b.far)[0]; for (const o of U) o.dot = o === k; });
  opens.forEach((o, i) => { const e = dots[i], on = o.dot; if (on) e.style.transform = `translate(${o.xy[0].toFixed(1)}px,${o.xy[1].toFixed(1)}px)`; if (on !== !!o.shown) { e.classList.toggle('on', on); o.shown = on; } });
  seats.forEach((s, i) => { const e = sdots[i], q = nearestSpot(s, c), l = Math.hypot(...q.p.map((v, i) => v - c[i])); s.q = q; s.dot = false;
    if (!ease && !want && spot?.s !== s && l < 2.8) { v3.set(...q.p).project(cam); if (v3.z < 1 && Math.abs(v3.x) < .98 && Math.abs(v3.y) < .97 && !hidden(c, q.p)) { s.dot = true; s.p = q.p; s.xy = [(v3.x + 1) / 2 * innerWidth, (1 - v3.y) / 2 * innerHeight]; e.style.transform = `translate(${s.xy[0].toFixed(1)}px,${s.xy[1].toFixed(1)}px)`; } }
    if (s.dot !== !!s.shown) { e.classList.toggle('on', s.dot); s.shown = s.dot; } });
}
const nearest = () => { let b = null, bd = 1e9; for (const o of [...opens, ...seats.filter(s => s.dot)]) { const d = [o.p[0] - me.x, o.p[1] - me.y, o.p[2] - me.z], l = Math.hypot(...d); if (l > 3) continue; v3.set(...o.p).project(cam); if (v3.z > 1 || Math.abs(v3.x) > 1.1 || Math.abs(v3.y) > 1.1 || !o.open && !o.xy) continue; const s = Math.hypot(v3.x, v3.y); if (s < bd) { bd = s; b = o; } } return b; };   // the one closest to where you look
function tap(x, y) { if (!$('places').hidden || !$('plan').hidden) return panel(null); ray.setFromCamera(new THREE.Vector2(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2), cam); const h = ray.intersectObjects(solid, false).find(h => h.object.visible); let o = h && (openAt(h) || seam(h)), od = touch ? 26 : 16; if (!o) for (const q of [...opens, ...seats]) if (q.dot) { const d = Math.hypot(q.xy[0] - x, q.xy[1] - y); if (d < od) { od = d; o = q; } } if (o) return o.spots ? sit(o.q) : toggle(o); if (!h) return spot ? stand() : undefined; const p = h.point, s = h.distance < 4.5 && seatAt(p.toArray()); if (s) return spot?.s === s ? stand() : sit(nearestSpot(s, p.toArray())); if (h.face && p.y > .3) { const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); p.x += n.x * .3; p.z += n.z * .3; } const c = near(p.x, p.z); if (c) { const w = () => { want = null; path = route([me.x, me.z], toW(c)); wake(); }; spot ? stand(w) : w(); } else if (spot) stand(); }
const st = $('stick'), knob = st.firstElementChild, setK = (x, y) => { stick.x = x; stick.y = y; knob.style.transform = `translate(${x * 32}px,${y * 32}px)`; wake(); };
st.addEventListener('pointerdown', e => { st.setPointerCapture(e.pointerId); stick.id = e.pointerId; path = []; mv(e); }); const mv = e => { if (stick.id !== e.pointerId) return; const r = st.getBoundingClientRect(); let x = (e.clientX - r.left - 56) / 44, y = (e.clientY - r.top - 56) / 44; const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } setK(x, y); };
st.addEventListener('pointermove', mv); for (const t of ['pointerup', 'pointercancel']) st.addEventListener(t, () => { stick.id = null; setK(0, 0); });

// ---------- panels ----------
const names = { living: 'Living', dining: 'Dining', kitchen: 'Kitchen', master: 'Master Bedroom', gbl: 'Guest Bedroom Large', gbs: 'Guest Bedroom Small', passage: 'Passage', bathc: 'Common bath', bathm: 'Master bath', bathg: 'Guest bath', balcony: 'Balcony', lobby: 'Entrance', corr: '3rd floor corridor' };
function panel(id) { $('hint').style.opacity = 0; for (const [p, b] of [['places', 'bPlaces'], ['plan', 'bPlan']]) { const on = p === id && $(p).hidden; $(p).hidden = !on; $(b).setAttribute('aria-expanded', on); } wake(); }
$('bPlaces').onclick = () => panel('places'); $('bPlan').onclick = () => panel('plan');
D.places.forEach(p => { const b = document.createElement('button'); b.textContent = p.name; b.dataset.id = p.id; b.onclick = () => { go(p); panel(null); try { history.replaceState(null, '', '#' + p.id); } catch { } }; $('places').append(b); });
const lab = { living: ['Living', 8.4, 4.1], 'bedroom-1': ['Master', 4.6, 8.9], 'bedroom-2': ['Guest Large', 3.3, 2.2], 'bedroom-3': ['Guest Small', 12.4, 5.1], kitchen: ['Kitchen', 11, 10.5], dining: ['Dining', 8.1, 8.2], balcony: ['Balcony', 7.8, 10.75] };
$('plan').innerHTML = `<svg viewBox="${VB}" role="img" aria-label="Floor plan. Tap to go there.">${D.furn.map(f => `<rect class="furn" x="${f[0]}" y="${f[1]}" width="${f[2] - f[0]}" height="${f[3] - f[1]}"/>`).join('')}${WALLS}${Object.values(lab).map(l => `<text class="lab" x="${l[1]}" y="${l[2]}">${l[0]}</text>`).join('')}<g id="dot"><path d="M0 0L-.42 -.95A1.05 1.05 0 0 1 .42 -.95Z" fill="#1c1c1c" opacity=".22"/><circle r=".17" fill="#1c1c1c" stroke="#fff" stroke-width=".05"/></g></svg>`;
const psvg = $('plan').firstElementChild; psvg.addEventListener('click', e => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(psvg.getScreenCTM().inverse()), c = near(p.x, p.y, 1.5); if (!c) return; const [x, z] = toW(c); $('fade').style.opacity = 1; setTimeout(() => { path = []; upright(); me.x = x; me.z = z; me.pitch = -.05; expo = 0; wake(); $('fade').style.opacity = 0; }, 190); });
const full = document.documentElement.requestFullscreen; if (!full || touch && /iPhone/.test(navigator.userAgent)) $('bFull').hidden = true; else $('bFull').onclick = () => document.fullscreenElement ? document.exitFullscreen() : full.call(document.documentElement).catch(() => { $('bFull').hidden = true; });

// ---------- day / evening: only one set of light sits in graphics memory at a time ----------
const bEve = $('bEve'); let eve = false, busyLight = false; const dayL = D.zones.map(z => z.l); let eveD = null;
async function setLight(on) {
  if (busyLight || on === eve) return; busyLight = true; const dir = on ? 'data/eve/' : 'data/', label = bEve.textContent;
  try {
    if (on && !eveD) { const q = D.efiles.map(f => f[0]), sum = D.efiles.reduce((a, f) => a + f[1], 0); let n = 0; const prog = k => { n += k; bEve.textContent = Math.min(99, Math.round(n / sum * 100)) + '%'; };
      await Promise.all([...Array(6)].map(async () => { while (q.length) { const f = q.shift(); if (!files[f]) files[f] = await load(f, prog); } }));
      const j = JSON.parse(await files['data/eve/light.json'].text()), s = atob(j.s), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); eveD = { l: j.l, s: new Uint16Array(b.buffer) }; }
    const fade = $('fade'); fade.style.background = on ? '#15161c' : '#fff'; fade.style.opacity = 1; await new Promise(r => setTimeout(r, 220));
    const swap = async (o, f, wrap) => { const t = await plain(f); if (wrap) t.wrapS = THREE.RepeatWrapping; o.dispose(); return t; };
    for (let i = 0; i < D.pages; i++) { LM[i] = await swap(LM[i], `${dir}lm${i}.webp`); LS[i] = await swap(LS[i], `${dir}ls${i}.png`); }
    skyM.uniforms.t.value = await swap(skyM.uniforms.t.value, dir + 'outside.webp', 1); skyM.uniforms.t2.value = await swap(skyM.uniforms.t2.value, dir + 'outside2.webp', 1);
    envRT.forEach(t => t.dispose()); envRT = await rooms(dir); D.zones.forEach((z, i) => { z.l = on ? eveD.l[i] : dayL[i]; });
    let o = 0, k = 0; for (const x of lits) { x.mat.envMap = envRT[x.z].texture; x.u.zl.value = D.zones[x.z].l; if (x.pg == null) continue; x.u.lmA.value = LM[x.pg]; x.u.lmS.value = LS[x.pg];
      const g = D.groups[k++], src = on ? eveD.s.subarray(o, o + g.nv) : new Uint16Array(bin, g.s, g.nv); o += g.nv; x.geo.attributes.lsc.array.set(scale(src)); x.geo.attributes.lsc.needsUpdate = true;
      const e = on ? x.m.ee * .5 : x.m.e * .5; x.mat.emissive.setRGB(...(e ? x.m.c : [0, 0, 0]), THREE.LinearSRGBColorSpace); x.mat.emissiveIntensity = e || 1; }
    eve = on; expo = 0; document.body.classList.toggle('eve', on); wake(6); setTimeout(() => { fade.style.opacity = 0; setTimeout(() => { fade.style.background = '#fff'; }, 250); }, 120); bEve.textContent = on ? 'Day' : 'Evening';
  } catch (e) { console.error(e); bEve.textContent = label; $('fade').style.opacity = 0; $('hint').textContent = 'Evening could not load. Check the connection and try again.'; $('hint').style.opacity = 1; setTimeout(() => $('hint').style.opacity = 0, 5000); }
  busyLight = false;
}
bEve.onclick = () => { panel(null); setLight(!eve); };

// ---------- frame ----------
let ratio = 0; const top_ = Math.min(devicePixelRatio || 1, 2);
function size() { const w = innerWidth, h = innerHeight, a = w / h; cam.aspect = a; cam.fov = Math.max(24, Math.min(88, (a < 1 ? 74 : 60) + me.fov)); cam.updateProjectionMatrix(); R.setPixelRatio(ratio || top_); R.setSize(w, h, false); wake(); }
addEventListener('resize', size);
let last = performance.now(), slow = 0, zNow = -1;
function step(dt) {
  if (keys.has('tl')) me.yaw += dt * 1.7; if (keys.has('tr')) me.yaw -= dt * 1.7;
  let f = (keys.has('f') ? 1 : 0) - (keys.has('b') ? 1 : 0) - stick.y, s = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0) + stick.x; const l = Math.hypot(f, s); if (l > 1) { f /= l; s /= l; }
  if (ease) { const e = ease; e.t = Math.min(1, e.t + dt / e.T); const k = e.t * e.t * (3 - 2 * e.t); [me.x, me.y, me.z] = [0, 1, 2].map(i => e.f[i] + e.d[i] * k); if (e.turn && !look) { me.yaw = e.f[3] + e.d[3] * k; me.pitch = e.f[4] + e.d[4] * k; } else e.turn = false; if (e.t === 1) { ease = null; e.then && e.then(); } return true; }
  if (l > .05) want = null; if (spot) { vx = vz = 0; if (l > .05) stand(); return keys.has('tl') || keys.has('tr') || l > 0; }
  if (want && !path.length) { settle(want); return true; }
  const v = keys.has('run') ? 3 : 1.55; let tx = (-Math.sin(me.yaw) * f + Math.cos(me.yaw) * s) * v, tz = (-Math.cos(me.yaw) * f - Math.sin(me.yaw) * s) * v;
  if (path.length) { const [px, pz] = path[0], dx = px - me.x, dz = pz - me.z, d = Math.hypot(dx, dz); if (d < .08) path.shift(); else { const sp = Math.min(1.9, .5 + d * (path.length > 1 ? 4 : 2)); tx = dx / d * sp; tz = dz / d * sp; if (d > .5 && !look) { let a = Math.atan2(-dx, -dz) - me.yaw; a = Math.atan2(Math.sin(a), Math.cos(a)); me.yaw += a * Math.min(1, dt * 2.2); } } }
  const k = 1 - Math.exp(-dt * 11); vx += (tx - vx) * k; vz += (tz - vz) * k;
  if (path.length) { me.x += vx * dt; me.z += vz * dt; const t = near(me.x, me.z, .3); if (!ok(me.x, me.z) && t) [me.x, me.z] = toW(t); }
  else { const nx = me.x + vx * dt, nz = me.z + vz * dt; if (ok(nx, nz)) { me.x = nx; me.z = nz; } else if (ok(nx, me.z)) { me.x = nx; vz = 0; } else if (ok(me.x, nz)) { me.z = nz; vx = 0; } else { const t = near(nx, nz, .12), w = t && toW(t), dx = w ? w[0] - me.x : 0, dz = w ? w[1] - me.z : 0, l = Math.hypot(dx, dz), st = Math.hypot(vx, vz) * dt; if (l > .004 && dx * vx + dz * vz > .25 * l * Math.hypot(vx, vz)) { const m = Math.min(1, st / l), qx = me.x + dx * m, qz = me.z + dz * m; if (ok(qx, qz)) { me.x = qx; me.z = qz; } else { me.x = w[0]; me.z = w[1]; } } else vx = vz = 0; } }
  return Math.hypot(vx, vz) > .004 || path.length || keys.has('tl') || keys.has('tr') || l > 0;
}
function frame(t) {
  requestAnimationFrame(frame); const raw = t - last; last = t; const dt = Math.min(.05, raw / 1000); if (step(dt)) wake(4); if (swing(dt)) wake(3);
  const we = wantExpo(); expo = expo ? expo * Math.exp((Math.log(we) - Math.log(expo)) * Math.min(1, dt * 2.6)) : we; if (Math.abs(we / expo - 1) > .01) wake();
  if (dirty <= 0) { slow = 0; return; } dirty--;
  if (raw < 200) slow = slow * .9 + raw * .1; if (slow > 30 && (ratio || top_) > 1 && touch | slow > 45) { ratio = Math.max(1, (ratio || top_) - .25); slow = 16; size(); }
  cam.position.set(me.x, me.y, me.z); cam.rotation.set(me.pitch, me.yaw, 0); R.toneMappingExposure = expo; skyM.uniforms.k.value = Math.min(1, 1.15 * expo ** -.72);
  const z = zoneAt(); skyM.uniforms.side.value = /^(lobby|corr)$/.test(D.zones[z].id) ? 2 : z === 0 && me.z < 5 ? 1 : 0; if (z !== zNow) { zNow = z; $('here').textContent = z === 0 && me.z > 6.7 ? names.dining : names[D.zones[z].id]; document.querySelectorAll('#places button').forEach(b => b.setAttribute('aria-current', b.dataset.id === D.zones[z].id)); }
  if (z === 0) { const n = me.z > 6.7 ? names.dining : names.living; if ($('here').textContent !== n) $('here').textContent = n; }
  let best = null, bd = 9; for (const m of mirrors) { m.visible = false; const u = m.userData, e = m.matrixWorld.elements, dx = me.x - e[12], dz = me.z - e[14], d = Math.hypot(dx, dz), front = dx * e[8] + dz * e[10] > .05; if (front && d < 5 && (u.z === z || d < 2.2) && d < bd) { bd = d; best = m; } } if (best) best.visible = true;
  if (!$('plan').hidden) $('dot').setAttribute('transform', `translate(${me.x} ${me.z}) rotate(${-me.yaw * 180 / Math.PI})`);
  R.render(scene, cam); placeDots();
}
canvas.addEventListener('webglcontextrestored', () => wake(30)); document.addEventListener('visibilitychange', () => wake(10));
const start = D.places.find(p => '#' + p.id === location.hash) || D.places[0]; put(start); size();
addEventListener('hashchange', () => { const p = D.places.find(p => '#' + p.id === location.hash); if (p) go(p); });
$('here').hidden = $('bar').hidden = false; requestAnimationFrame(frame);
requestAnimationFrame(() => requestAnimationFrame(() => { $('load').style.opacity = 0; setTimeout(() => $('load').remove(), 750); $('hint').textContent = touch ? 'Drag to look, tap the floor or use the stick to walk, tap a dot to open things or sit down' : 'Drag to look, W A S D to walk, click the floor to go there, click a dot to open things or sit down'; $('hint').style.opacity = 1; setTimeout(() => $('hint').style.opacity = 0, 7000); }));
window.__f34 = { seats, sit, stand, spot: () => spot && !ease ? spot.s.id : null, units, opens, cells, near, toW, ok, room, toggle, tap, doors, scene, lits, me, put, D, wake, setLight, light: () => eve, cam, R, route, frame, go: id => put(D.places.find(p => p.id === id)), busy: () => dirty };
