// Extra pictures of an uploaded model, drawn by the browser from its .glb when the stored sheet is not enough:
//   - the saved sheet has only a few angles, so while the map is turned by hand the model would jump between them;
//   - a model made taller or shorter cannot be stretched as a flat picture without also stretching its floor.
// Three.js and the file are only fetched when one of those happens.
import { fetchBinary } from "./api.js?v=30";

export const DETAIL_FRAMES = 64; // one picture every 5.6 degrees
const DETAIL_COLS = 8;

const sprites = new Map(); // "file|percent" -> { sprite: { meta, url, picture } | null, waiting: Set }
const models = new Map(); // file -> promise of the opened model, turned to the same front as the saved picture
let queue = Promise.resolve(); // one drawing at a time: phones only allow a few 3D canvases
let failed = false;

/** True once this device could not draw a model, so the map should stick to the saved pictures' angles. */
export const detailUnavailable = () => failed;

async function decoded(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function savedPicture(path) {
  const url = URL.createObjectURL(new Blob([await fetchBinary(path)], { type: "image/png" }));
  try {
    return await decoded(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openModel(engine, ref) {
  const [buffer, picture] = await Promise.all([fetchBinary(ref.file_url), savedPicture(ref.sprite_url)]);
  const model = await engine.loadGlb(buffer);
  await engine.matchFront(model, ref.meta, picture);
  return model;
}

async function draw(ref, percent) {
  const engine = await import("./model3d.js?v=30");
  if (!models.has(ref.file_url)) models.set(ref.file_url, openModel(engine, ref));
  const model = await models.get(ref.file_url);
  const { canvas, meta } = await engine.makeSprites(model, { frames: DETAIL_FRAMES, cols: DETAIL_COLS, stretch: percent / 100 });
  const url = URL.createObjectURL(await engine.canvasToPng(canvas));
  return { meta, url, picture: await decoded(url) }; // decoded before the map swaps to it, so it does not blink
}

/**
 * The detailed sheet of `ref` (a place's `model`) at `percent` height, or null if there is none (yet).
 * It is only drawn when `wanted`; `onReady` is called once it can be shown. If it cannot be drawn the map keeps
 * using the saved picture.
 */
export function detailedSprite(ref, percent, { wanted, onReady }) {
  const key = `${ref.file_url}|${percent}`;
  let entry = sprites.get(key);
  if (!entry) {
    if (!wanted) return null;
    entry = { sprite: null, waiting: new Set() };
    sprites.set(key, entry);
    queue = queue
      .then(() => draw(ref, percent))
      .then((sprite) => {
        entry.sprite = sprite;
        for (const fn of entry.waiting) fn();
      })
      .catch((err) => {
        failed = true;
        console.warn("Could not redraw a 3D model:", err.message);
      })
      .finally(() => entry.waiting.clear());
  }
  if (!entry.sprite && onReady) entry.waiting.add(onReady);
  return entry.sprite;
}
