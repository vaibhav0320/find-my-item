// Everything that needs WebGL / three.js lives here, and only the 3D model pages import this file
// (it loads the library on demand, so the rest of the app stays light).
//
// The server never touches a mesh. The browser:
//   1. reads the .glb the person chose (`loadGlb`),
//   2. shows it so they can pick the front (`createViewer`),
//   3. draws it from 16 camera angles with the map's own projection into one picture (`makeSprites`),
//      which the map then shows instead of the plain box shape.
import { C1, C2 } from "./isoconst.js?v=30";

let threePromise = null;
export function loadThree() {
  if (!threePromise) threePromise = import("../vendor/three-bundle.js");
  return threePromise;
}

export const FRAMES = 16;
export const SHEET_COLS = 4;
const MAX_FRAME_PX = 256;
const FRAME_PAD = 3;

export class ModelError extends Error {}

// ---------- reading a .glb ----------
// Plain-word checks here mirror `validate_glb` in backend/app/services/modelfiles.py (keep messages in sync).

const JSON_CHUNK = 0x4e4f534a;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const BLOCKED_EXTENSIONS = [
  ["KHR_draco_mesh_compression", "Draco"],
  ["EXT_meshopt_compression", "Meshopt"],
  ["KHR_texture_basisu", "KTX2"],
];

function modelFileError(message) {
  return new ModelError(message);
}

/** Throws ModelError if the container is not a self-contained glTF 2.0 .glb we can use. */
export function inspectGlb(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 28 || bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) {
    throw modelFileError("That file is not a 3D model we can use. Please choose a .glb file.");
  }
  const view = new DataView(buffer);
  const version = view.getUint32(4, true);
  const total = view.getUint32(8, true);
  if (version !== 2 || total !== bytes.length) {
    throw modelFileError("That 3D model file looks damaged or is too old. Please export it again as .glb (glTF 2.0).");
  }
  const chunkLen = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== JSON_CHUNK || chunkLen > MAX_JSON_BYTES || 20 + chunkLen > bytes.length) {
    throw modelFileError("That 3D model file looks damaged. Please export it again as .glb.");
  }
  let doc;
  try {
    doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + chunkLen)));
  } catch {
    throw modelFileError("That 3D model file looks damaged. Please export it again as .glb.");
  }
  if (!doc || typeof doc !== "object" || !String(doc.asset?.version || "").startsWith("2")) {
    throw modelFileError("That 3D model file is not glTF version 2. Please export it again as .glb.");
  }
  const used = new Set([...(doc.extensionsRequired || []), ...(doc.extensionsUsed || [])]);
  for (const [ext, label] of BLOCKED_EXTENSIONS) {
    if (used.has(ext)) {
      throw modelFileError(
        `This model uses ${label} compression, which we cannot open yet. Please export it again without compression.`,
      );
    }
  }
  for (const kind of ["buffers", "images"]) {
    for (const entry of doc[kind] || []) {
      const uri = entry && entry.uri;
      if (uri != null && !String(uri).startsWith("data:")) {
        throw modelFileError(
          "This model needs other files next to it. Please save it as one single .glb file with everything packed inside.",
        );
      }
    }
  }
  if (!doc.meshes?.length) {
    throw modelFileError("That file does not contain anything to show. Please choose another model.");
  }
}

function messageFromLoaderFailure(err) {
  const text = String(err?.message || err || "").toLowerCase();
  if (text.includes("draco")) {
    return "This model uses Draco compression, which we cannot open yet. Please export it again without compression.";
  }
  if (text.includes("meshopt")) {
    return "This model uses Meshopt compression, which we cannot open yet. Please export it again without compression.";
  }
  if (text.includes("ktx2") || text.includes("basis")) {
    return "This model uses KTX2 textures, which we cannot open yet. Please export it again without compression.";
  }
  if (text.includes("url") && text.includes("forbidden")) {
    return "This model needs other files next to it. Please save it as one single .glb file with everything packed inside.";
  }
  return "We could not show this 3D model. Try exporting it again as one single .glb file without compression.";
}

// Parses an ArrayBuffer. Rejects with a ModelError in plain words.
export async function loadGlb(buffer) {
  inspectGlb(buffer);
  const THREE = await loadThree();
  const manager = new THREE.LoadingManager();
  // Nothing outside the file may be fetched: only pictures packed inside it (blob:/data:) are allowed.
  manager.setURLModifier((url) => (/^(blob:|data:)/.test(url) ? url : ""));
  const loader = new THREE.GLTFLoader(manager);
  // Pictures packed in the file are read through normal <img> loading. (The faster ImageBitmap path would need
  // a wider page security policy for no visible benefit.)
  const saved = window.createImageBitmap;
  window.createImageBitmap = undefined;
  try {
    const gltf = await new Promise((resolve, reject) => loader.parse(buffer, "", resolve, reject));
    return prepare(THREE, gltf.scene);
  } catch (err) {
    if (err instanceof ModelError) throw err;
    throw modelFileError(messageFromLoaderFailure(err));
  } finally {
    window.createImageBitmap = saved;
  }
}

function prepare(THREE, scene) {
  let tris = 0;
  let meshes = 0;
  scene.traverse((node) => {
    if (!node.isMesh) return;
    meshes += 1;
    const geo = node.geometry;
    tris += (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    for (const mat of [].concat(node.material)) {
      mat.side = THREE.DoubleSide; // thin cloth and open shells look right from every side
      if (typeof mat.metalness === "number") mat.metalness = Math.min(mat.metalness, 0.3); // no studio lighting: shiny metal would go black
      if (typeof mat.roughness === "number") mat.roughness = Math.max(mat.roughness, 0.45);
    }
  });
  if (!meshes) throw new ModelError("That file does not contain anything to show. Please choose another model.");
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  if (![size.x, size.y, size.z].every((n) => Number.isFinite(n) && n > 1e-9)) {
    throw new ModelError("That model has no size we can show. Please choose another one.");
  }
  // holder (scaled, turned for each picture) > shifter (puts it on the floor, centred) > pivot (turns to the front) > scene
  const pivot = new THREE.Group();
  pivot.add(scene);
  const shifter = new THREE.Group();
  shifter.add(pivot);
  const holder = new THREE.Group();
  holder.add(shifter);
  const model = { THREE, holder, shifter, pivot, scene, tris: Math.round(tris), front: 0 };
  setFront(model, 0);
  return model;
}

// Turn the model so that its front faces the viewer (0 / 90 / 180 / 270 degrees) and put it on the floor, centred,
// scaled so its longest floor side is 1 unit. Returns { bw, bd, bh } (size in those units).
export function setFront(model, degrees) {
  const { THREE, holder, shifter, pivot } = model;
  model.front = ((degrees % 360) + 360) % 360;
  pivot.rotation.set(0, (model.front * Math.PI) / 180, 0);
  shifter.position.set(0, 0, 0);
  holder.scale.setScalar(1);
  holder.rotation.set(0, 0, 0);
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  const size = box.getSize(new THREE.Vector3());
  const unit = 1 / Math.max(size.x, size.z, 1e-9);
  const centre = box.getCenter(new THREE.Vector3());
  shifter.position.set(-centre.x, -box.min.y, -centre.z); // lift onto the floor, centre the footprint, then shrink
  holder.scale.setScalar(unit);
  holder.updateMatrixWorld(true);
  model.size = { bw: size.x * unit, bd: size.z * unit, bh: size.y * unit };
  return model.size;
}

function addLights(THREE, scene) {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a96, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-0.6, 1.2, 0.9); // from the front-left and above, like the map's own shading
  scene.add(sun);
}

function makeRenderer(THREE, canvas, antialias = true) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias, alpha: true, preserveDrawingBuffer: true });
  } catch {
    throw new ModelError("This device cannot show 3D pictures. Please try another phone, tablet or computer.");
  }
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  return renderer;
}

// ---------- the interactive viewer (drag to turn, pinch / scroll to zoom) ----------

// `container` receives a <canvas>. Returns { setModel, showFront, resize, dispose }.
export async function createViewer(container, { autoRotate = false } = {}) {
  const THREE = await loadThree();
  const canvas = document.createElement("canvas");
  canvas.className = "model-canvas";
  container.append(canvas);
  const renderer = makeRenderer(THREE, canvas);
  const scene = new THREE.Scene();
  addLights(THREE, scene);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  const controls = new THREE.OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.autoRotate = autoRotate;
  controls.autoRotateSpeed = 1.6;
  let current = null;
  let frame = 0;
  let alive = true;

  const showFront = () => {
    const h = current ? current.size.bh : 0.5;
    controls.target.set(0, h / 2, 0);
    camera.position.set(0, h * 0.55 + 0.35, 2.4);
    controls.update();
  };
  const resize = () => {
    const w = Math.max(1, container.clientWidth);
    const hgt = Math.max(1, container.clientHeight || Math.round(w * 0.78));
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, hgt, false);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
  };
  const tick = () => {
    if (!alive) return;
    frame = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  ro?.observe(container);
  resize();
  tick();

  return {
    setModel(model) {
      if (current) scene.remove(current.holder);
      current = model;
      scene.add(model.holder);
      showFront();
    },
    refit() {
      showFront();
    },
    showFront,
    resize,
    dispose() {
      alive = false;
      cancelAnimationFrame(frame);
      ro?.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.forceContextLoss?.();
      canvas.remove();
    },
  };
}

// ---------- the map pictures ----------

// Draws the model from FRAMES camera angles, laid out in one sheet, using the map's projection so the picture
// lines up with the floor. Returns { canvas, meta } where `meta` is what the server stores (see schemas.ModelMeta).
// `stretch` makes it taller (> 1) or shorter without changing its floor size; `only` draws just those frames.
export async function makeSprites(model, { frames = FRAMES, cols = SHEET_COLS, stretch = 1, only = null, onProgress = () => {} } = {}) {
  const { THREE, holder, size } = model;
  const { bw, bd } = size;
  const bh = size.bh * stretch;
  const hw = bw / 2;
  const hd = bd / 2;

  // How much room one picture needs: the biggest outline over all camera angles (at 1 pixel per unit).
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < frames; k++) {
    const yaw = (k * 2 * Math.PI) / frames;
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    for (const [x, z] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      for (const y of [0, bh]) {
        const rx = x * cos - z * sin;
        const ry = x * sin + z * cos;
        const sx = rx;
        const sy = ry * C1 - y * C2;
        minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
      }
    }
  }
  const ppu = (MAX_FRAME_PX - 2 * FRAME_PAD) / Math.max(maxX - minX, maxY - minY);
  const frameW = Math.ceil((maxX - minX) * ppu) + 2 * FRAME_PAD;
  const frameH = Math.ceil((maxY - minY) * ppu) + 2 * FRAME_PAD;
  const anchorX = -minX * ppu + FRAME_PAD;
  const anchorY = -minY * ppu + FRAME_PAD;

  const stage = document.createElement("canvas");
  stage.width = frameW;
  stage.height = frameH;
  const renderer = makeRenderer(THREE, stage);
  renderer.setPixelRatio(1);
  renderer.setSize(frameW, frameH, false);

  const scene = new THREE.Scene();
  addLights(THREE, scene);
  scene.add(holder);

  // A camera that squashes the world exactly like the map: view x = rx, view y = C2*height - C1*ry, depth = ry.
  const radius = Math.hypot(hw, hd) + bh + 1;
  const camera = new THREE.OrthographicCamera(
    -anchorX / ppu, (frameW - anchorX) / ppu, anchorY / ppu, (anchorY - frameH) / ppu, 0.05, radius * 3,
  );
  const view = new THREE.Matrix4().set(
    1, 0, 0, 0,
    0, C2, -C1, 0,
    0, 0, 1, -radius,
    0, 0, 0, 1,
  );
  camera.matrixWorldAutoUpdate = false;
  camera.matrixAutoUpdate = false;
  camera.matrixWorldInverse.copy(view);
  camera.matrixWorld.copy(view).invert();
  camera.updateProjectionMatrix();

  const rows = Math.ceil(frames / cols);
  const sheet = document.createElement("canvas");
  sheet.width = cols * frameW;
  sheet.height = rows * frameH;
  const ctx = sheet.getContext("2d");
  const saved = holder.rotation.y;
  try {
    holder.scale.y = holder.scale.x * stretch;
    for (const k of only ?? Array.from({ length: frames }, (_, i) => i)) {
      // turning the camera by `yaw` is turning the model the other way round
      holder.rotation.y = -((k * 2 * Math.PI) / frames);
      holder.updateMatrixWorld(true);
      renderer.render(scene, camera);
      ctx.drawImage(stage, (k % cols) * frameW, Math.floor(k / cols) * frameH);
      onProgress((k + 1) / frames);
      await new Promise((resolve) => setTimeout(resolve, 0)); // let the page breathe (progress, taps)
    }
  } finally {
    holder.rotation.y = saved;
    holder.scale.y = holder.scale.x;
    holder.updateMatrixWorld(true);
    scene.remove(holder);
    renderer.dispose();
    renderer.forceContextLoss?.();
  }

  const meta = {
    v: 1,
    frames,
    cols,
    frame_w: frameW,
    frame_h: frameH,
    anchor_x: Number(anchorX.toFixed(2)),
    anchor_y: Number(anchorY.toFixed(2)),
    ppu: Number(ppu.toFixed(3)),
    bw: Number(bw.toFixed(4)),
    bd: Number(bd.toFixed(4)),
    bh: Number(bh.toFixed(4)),
    tris: model.tris,
  };
  return { canvas: sheet, meta };
}

// The server keeps the .glb as it was uploaded, not which side was chosen as the front. Find it again by drawing
// each possibility and keeping the one that looks most like the saved picture.
export async function matchFront(model, meta, picture) {
  const fits = [0, 90, 180, 270].map((front) => {
    const { bw, bd } = setFront(model, front);
    return { front, off: Math.abs(bw - meta.bw) + Math.abs(bd - meta.bd) };
  });
  const closest = Math.min(...fits.map((f) => f.off));
  const views = [0, 1, 2, 3].map((quarter) => Math.floor((quarter * meta.frames) / 4));
  const size = 48;
  const small = document.createElement("canvas");
  small.width = size;
  small.height = size;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  const pixels = (source, sheetMeta, frame) => {
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(
      source,
      (frame % sheetMeta.cols) * sheetMeta.frame_w, Math.floor(frame / sheetMeta.cols) * sheetMeta.frame_h,
      sheetMeta.frame_w, sheetMeta.frame_h, 0, 0, size, size,
    );
    return ctx.getImageData(0, 0, size, size).data;
  };

  let best = null;
  for (const { front } of fits.filter((f) => f.off <= closest + 0.02)) {
    setFront(model, front);
    const drawn = await makeSprites(model, { frames: meta.frames, cols: meta.cols, only: views });
    let diff = 0;
    for (const frame of views) {
      const want = pixels(picture, meta, frame);
      const got = pixels(drawn.canvas, drawn.meta, frame);
      for (let i = 0; i < want.length; i++) diff += Math.abs(want[i] - got[i]);
    }
    if (!best || diff < best.diff) best = { front, diff };
  }
  setFront(model, best.front);
  return best.front;
}

export const canvasToPng = (canvas) =>
  new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new ModelError("We could not make the map picture."))), "image/png"),
  );
