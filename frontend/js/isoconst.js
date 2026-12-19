// The map's 30-degree isometric projection, shared by the map (minimap.js) and the 3D model sprite maker
// (model3d.js). Both MUST use the same numbers, otherwise a model's picture would not sit on the floor.
//
// A grid point (gx, gy, gz) seen by a camera turned `yaw` degrees:
//   rx = dx*cos(yaw) - dy*sin(yaw),  ry = dx*sin(yaw) + dy*cos(yaw)      (dx, dy = distance from the map centre)
//   screen x = rx * S_X,   screen y = ry * S_Y - gz * ISO_Z               (SVG units, y grows downwards)
export const ISO_X = 17.32;
export const ISO_Y = 10;
export const ISO_Z = 16.5;
export const S_X = ISO_X * Math.SQRT2;
export const S_Y = ISO_Y * Math.SQRT2;

// How much the picture is squashed up/down (C1) and how tall one unit of height looks (C2), relative to its width.
export const C1 = S_Y / S_X;
export const C2 = ISO_Z / S_X;
