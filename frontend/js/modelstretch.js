// An uploaded model made taller or shorter. A flat sprite cannot be stretched upwards without also stretching
// the floor under it, so the browser draws the model again from its .glb. Three.js and the file are only fetched
// when a place on the map really has its own height.
import { fetchBinary } from "./api.js?v=27";

const sprites = new Map(); // "file|percent" -> { sprite: { meta, url } | null, waiting: Set }
const models = new Map(); // file -> promise of the opened model, turned to the same front as the saved picture
let queue = Promise.resolve(); // one drawing at a time: phones only allow a few 3D canvases

async function pictureFrom(path) {
  const url = URL.createObjectURL(new Blob([await fetchBinary(path)], { type: "image/png" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openModel(engine, ref) {
  const [buffer, picture] = await Promise.all([fetchBinary(ref.file_url), pictureFrom(ref.sprite_url)]);
  const model = await engine.loadGlb(buffer);
  await engine.matchFront(model, ref.meta, picture);
  return model;
}

async function draw(ref, percent) {
  const engine = await import("./model3d.js?v=27");
  if (!models.has(ref.file_url)) models.set(ref.file_url, openModel(engine, ref));
  const model = await models.get(ref.file_url);
  const { frames, cols } = ref.meta;
  const { canvas, meta } = await engine.makeSprites(model, { frames, cols, stretch: percent / 100 });
  return { meta, url: URL.createObjectURL(await engine.canvasToPng(canvas)) };
}

/**
 * The sprite sheet of `ref` (a place's `model`) at `percent` height, or null while it is being drawn.
 * `onReady` is called once it can be shown. If it cannot be drawn the map keeps the normal height.
 */
export function stretchedSprite(ref, percent, onReady) {
  const key = `${ref.file_url}|${percent}`;
  let entry = sprites.get(key);
  if (!entry) {
    entry = { sprite: null, waiting: new Set() };
    sprites.set(key, entry);
    queue = queue
      .then(() => draw(ref, percent))
      .then((sprite) => {
        entry.sprite = sprite;
        for (const fn of entry.waiting) fn();
      })
      .catch((err) => console.warn("Could not redraw a 3D model at its new height:", err.message))
      .finally(() => entry.waiting.clear());
  }
  if (!entry.sprite && onReady) entry.waiting.add(onReady);
  return entry.sprite;
}
