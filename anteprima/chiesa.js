// Vista "in chiesa": modello 3D vero della sala, ledwall acceso con il visual dal vivo,
// luce dello schermo che illumina sala, sedie e soffitto (luci ad area colorate come lo schermo) + bagliore (bloom).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export function creaChiesa(box, source, onProgress) {
  const W = 9984, H = 1152;
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  box.appendChild(renderer.domElement);
  RectAreaLightUniformsLib.init();

  const scene = new THREE.Scene(); scene.background = new THREE.Color('#000');
  const camera = new THREE.PerspectiveCamera(50, 16/9, 0.1, 200);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.minDistance = 0.3; controls.maxDistance = 40;

  // luci della sala (regolabili: durante il culto quasi spente)
  const hemi = new THREE.HemisphereLight('#fff4e2', '#3b3028', 0.12); scene.add(hemi);

  // ---- legno acustico a listelli: colonne + pannello scuro dietro il ledwall (nel modello non c'era, al suo posto c'era il ledwall) ----
  let legnoMap = null, legnoPan = null; const EM = v => 1.2 + v * 0.5;   // tarato sullo screenshot di Beniamin: stessa luminosità della parete laterale
  const legno = (scuro) => new THREE.MeshStandardMaterial({ map: legnoMap, color: scuro ? '#8f7666' : '#b0927e', roughness: 0.8, metalness: 0, side: THREE.DoubleSide });
  function pannelloLegno() {
    const w = 23.0, y0 = 0.71, y1 = 4.5, h = y1 - y0;   // dal pavimento del palco al bordo alto del ledwall, larghezza del MAIN
    const map = legnoMap.clone(); map.wrapS = map.wrapT = THREE.RepeatWrapping; map.repeat.set(w * 1.17, h * 0.167); map.needsUpdate = true;
    const m = legno(true); m.map = map; m.side = THREE.FrontSide;
    // il pannello sta dietro le luci dello schermo, che illuminano solo verso la sala: un filo di luce propria per vederlo anche a luci spente
    m.emissive.set('#8f7666'); m.emissiveMap = map; m.emissiveIntensity = EM(hemi.intensity); legnoPan = m;
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m); p.position.set(14.15 + w / 2, y0 + h / 2, -27.78); scene.add(p);
  }

  // ---- modello della sala ----
  const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
  loader.load(location.hostname === 'ledwall-visuals.github.io' ? '../chiesa3d.glb?v=2' : '/_blob/eaa7ece9acce4afe79aa51d7057062b2', g => {
    g.scene.updateMatrixWorld(true);
    const zonaLed = [new THREE.Box3(new THREE.Vector3(14.0, 1.4, -27.95), new THREE.Vector3(37.3, 4.6, -27.45)),
                     new THREE.Box3(new THREE.Vector3(13.2, 2.4, -27.4), new THREE.Vector3(14.2, 4.6, -24.2))];
    const bb = new THREE.Box3();
    g.scene.traverse(o => {
      if (!o.isMesh) return;
      const ms = [].concat(o.material);
      if (ms.some(m => m.name === 'Sfondo ledwall')) { o.visible = false; return; }
      if (!o.isInstancedMesh) {
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        bb.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
        if (zonaLed.some(z => z.containsBox(bb))) { o.visible = false; return; }
      }
      if (ms.some(m => /Deck/.test(m.name))) {   // listelli di legno acustico (colonne e pareti del palco)
        const m0 = ms.find(m => /Deck/.test(m.name)); if (m0.map && !legnoMap) legnoMap = m0.map;
        if (!o.isInstancedMesh && bb.max.x - bb.min.x < 1.5 && bb.max.z - bb.min.z < 1.5) { o.material = legno(); return; }   // colonne
      }
      ms.forEach(m => { m.metalness = 0; m.roughness = Math.max(0.55, m.roughness ?? 1); if (m.emissive) m.emissive.set(0); if (!o.geometry.attributes.normal) m.flatShading = true; });
    });
    scene.add(g.scene); if (legnoMap) pannelloLegno(); onProgress && onProgress(1);
  }, ev => { if (ev.total && onProgress) onProgress(ev.loaded / ev.total); },
  err => { console.error(err); onProgress && onProgress(-1); });

  // ---- ledwall: tre superfici che prendono la loro parte del canvas 9984x1152 ----
  const tex = new THREE.CanvasTexture(source); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true;   // con le mipmap niente righe/moiré da lontano
  const ledMat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  ledMat.color.setScalar(0.9);   // i LED sono più luminosi di tutto il resto: un po' sopra 1 per il bagliore
  const cab = new THREE.MeshStandardMaterial({ color: '#050505', roughness: 0.6 });
  function pannello(o, dx, wM, hM, px0, py0, pxW, pxH) {
    const nrm = new THREE.Vector3(0, 1, 0).cross(dx).negate();
    const geo = new THREE.PlaneGeometry(wM, hM); const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (px0 + uv.getX(i) * pxW) / W, 1 - (py0 + (1 - uv.getY(i)) * pxH) / H);
    const m = new THREE.Mesh(geo, ledMat);
    const grp = new THREE.Group(); grp.position.copy(o);
    grp.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(dx, new THREE.Vector3(0, 1, 0), nrm));
    m.position.set(wM / 2, -hM / 2, 0.04); grp.add(m);   // ben staccato dal cabinet: niente z-fighting
    const back = new THREE.Mesh(new THREE.BoxGeometry(wM + 0.02, hM + 0.02, 0.08), cab); back.position.set(wM / 2, -hM / 2, -0.03); grp.add(back);
    scene.add(grp); return { grp, nrm };
  }
  const X = new THREE.Vector3(1, 0, 0);
  // MAIN: 46 moduli da x 14.15 a 37.15, file alte y 2.5–4.5; fila bassa solo moduli 11–24 (canvas x 3264–5952)
  pannello(new THREE.Vector3(14.15, 4.5, -27.68), X, 23, 2, 1152, 0, 8832, 768);
  pannello(new THREE.Vector3(14.15 + (3264 - 1152) / 192 * 0.5, 2.5, -27.68), X, 7, 1, 3264, 768, 2688, 384);
  // BAND: parete di sinistra, girata verso la sala (canvas x 0–1152, due file alte)
  const bandA = new THREE.Vector3(13.31, 4.5, -24.34), bandB = new THREE.Vector3(14.10, 4.5, -27.23);
  const bandDx = bandB.clone().sub(bandA).normalize();
  const band = pannello(bandA.clone().addScaledVector(new THREE.Vector3(0, 1, 0).cross(bandDx).negate(), 0.04), bandDx, 3, 2, 0, 0, 1152, 768);

  // ---- la luce che esce dallo schermo: luci ad area con il colore medio di ogni zona ----
  const zone = [];   // {light, px0, py0, pxW, pxH}
  function zona(center, dx, wM, hM, px0, py0, pxW, pxH) {
    const L = new THREE.RectAreaLight('#fff', 0, wM, hM);
    const nrm = new THREE.Vector3(0, 1, 0).cross(dx).negate();
    L.position.copy(center).addScaledVector(nrm, 0.05); L.lookAt(L.position.clone().add(nrm));
    scene.add(L); zone.push({ L, px0, py0, pxW, pxH, area: wM * hM });
  }
  const segs = 4;
  for (let s = 0; s < segs; s++) {
    const w = 23 / segs, x0 = 14.15 + s * w;
    zona(new THREE.Vector3(x0 + w / 2, 3.5, -27.66), X, w, 2, 1152 + s * 8832 / segs, 0, 8832 / segs, 768);
  }
  zona(new THREE.Vector3(14.15 + (3264 - 1152) / 192 * 0.5 + 3.5, 2.0, -27.66), X, 7, 1, 3264, 768, 2688, 384);
  zona(bandA.clone().lerp(bandB, 0.5).setY(3.5), bandDx, 3, 2, 0, 0, 1152, 768);

  const tiny = document.createElement('canvas'); tiny.width = 52; tiny.height = 6;
  const tctx = tiny.getContext('2d', { willReadFrequently: true });
  let potenza = 1;
  function aggiornaLuci() {
    tctx.drawImage(source, 0, 0, 52, 6); const d = tctx.getImageData(0, 0, 52, 6).data;
    for (const z of zone) {
      const x0 = Math.floor(z.px0 / W * 52), x1 = Math.max(x0 + 1, Math.round((z.px0 + z.pxW) / W * 52));
      const y0 = Math.floor(z.py0 / H * 6), y1 = Math.max(y0 + 1, Math.round((z.py0 + z.pxH) / H * 6));
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * 52 + x) * 4; r += d[o]; g += d[o + 1]; b += d[o + 2]; n++; }
      const c = new THREE.Color(r / n / 255, g / n / 255, b / n / 255); c.convertSRGBToLinear();
      const lum = Math.max(c.r, c.g, c.b);
      if (lum > 0.001) z.L.color.setRGB(c.r / lum, c.g / lum, c.b / lum); z.L.intensity = lum * 9 * potenza;
    }
  }

  // ---- bagliore ----
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 256), 0.25, 0.4, 0.98); composer.addPass(bloom);
  composer.addPass(new OutputPass());
  let usaBloom = true;

  const viste = {
    regia: [[28.4, 1.9, -2.2], [25.6, 2.8, -27.7]],
    sala: [[25.6, 1.3, -12], [25.6, 2.9, -27.7]],
    prima: [[24.5, 1.15, -21.5], [25.2, 3.0, -27.7]],
    lato: [[34, 1.4, -18], [21, 3, -27.5]],
    band: [[19, 1.4, -19.5], [13.8, 3.3, -25.6]],
  };
  const vai = n => { const [p, t] = viste[n]; camera.position.set(...p); controls.target.set(...t); controls.update(); };
  vai('sala');

  function size() { const w = box.clientWidth || 800, h = box.clientHeight || 450; renderer.setSize(w, h, false); composer.setSize(w, h);
    camera.aspect = w / h; camera.fov = w < h * 1.2 ? 70 : 50; camera.updateProjectionMatrix(); }
  new ResizeObserver(size).observe(box); size();

  return {
    vai,
    sorgente(c) { source = c; tex.image = c; tex.dispose(); tex.needsUpdate = true; },
    luciSala(v) { hemi.intensity = v; if (legnoPan) legnoPan.emissiveIntensity = EM(v); },
    potenzaLed(v) { potenza = v; ledMat.color.setScalar(0.4 + 0.5 * v); },
    bagliore(on) { usaBloom = on; },
    qualita(alta) { renderer.setPixelRatio(alta ? Math.min(1.5, devicePixelRatio || 1) : 0.75); size(); zone.forEach((z, i) => { z.L.visible = alta || i === 1 || i === 2; }); },
    frame() { tex.needsUpdate = true; aggiornaLuci(); controls.update(); if (usaBloom) composer.render(); else renderer.render(scene, camera); },
  };
}
