// Pure helpers that decide how an uploaded 3D model's sprite sheet is placed on the map. No DOM, no three.js.
import { S_X } from "./isoconst.js?v=22";

const norm = (deg) => ((Number(deg) % 360) + 360) % 360;

// Which frame of the sprite sheet to show for a camera turned `yawDeg` and a place turned `rot` degrees.
// (Turning the place by `rot` looks exactly like turning the camera by `rot` the other way round.)
export function frameFor(meta, yawDeg, rot = 0) {
  const step = 360 / meta.frames;
  return Math.round(norm(yawDeg + rot) / step) % meta.frames;
}

// Scale the model (uniformly, so it is never stretched) to sit inside a place that is `w` x `h` grid squares on the
// map and turned `rot` degrees. `maxHeight` (optional) is a ceiling, e.g. under a staircase.
// Returns { s, height }: `s` = grid squares per model unit, `height` = how tall the model ends up (map units).
export function fitModel(meta, w, h, rot = 0, maxHeight = null) {
  const turned = rot === 90 || rot === 270;
  const localW = turned ? h : w; // the place's footprint before it was turned
  const localD = turned ? w : h;
  let s = Math.min(localW / meta.bw, localD / meta.bd);
  if (maxHeight && meta.bh * s > maxHeight) s = maxHeight / meta.bh;
  return { s, height: meta.bh * s };
}

// Where the frame goes in the sheet and how big it is drawn, in SVG units, for a model scaled by `s`.
export function frameLayout(meta, frame, s) {
  const col = frame % meta.cols;
  const row = Math.floor(frame / meta.cols);
  const k = (s * S_X) / meta.ppu; // SVG units per sprite pixel
  return {
    sx: col * meta.frame_w,
    sy: row * meta.frame_h,
    k,
    width: meta.frame_w * k,
    height: meta.frame_h * k,
    anchorX: meta.anchor_x * k,
    anchorY: meta.anchor_y * k,
    sheetW: meta.cols * meta.frame_w,
    sheetH: Math.ceil(meta.frames / meta.cols) * meta.frame_h,
  };
}
