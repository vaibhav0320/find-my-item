// The only place that knows where the backend lives.
// Default: same machine/host that served this page, port 8000 (works from a phone on the LAN).
// Override by setting window.FMI_API_BASE before this module loads (see js/config.js).
export const API_BASE =
  window.FMI_API_BASE || `${location.protocol}//${location.hostname}:8000`;

async function request(path, { method = "GET", body } = {}) {
  const isForm = body instanceof FormData; // the browser sets the multipart header itself
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new Error("Cannot reach the home server. Please check that it is switched on.");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const detail = typeof err.detail === "string" ? err.detail : null;
    throw new Error(detail || "Something went wrong. Please check what you typed and try again.");
  }
  return res.status === 204 ? null : res.json();
}

const fileForm = (file) => {
  const form = new FormData();
  form.append("file", file);
  return form;
};

const qs = (params) => {
  const clean = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return clean.length ? "?" + new URLSearchParams(clean).toString() : "";
};

export const api = {
  health: () => request("/api/health"),
  // A plain link: the browser downloads the zip (database + photos).
  backupUrl: () => API_BASE + "/api/backup",
  locations: {
    // parent: undefined -> all, "null" -> top-level rooms, number -> children
    list: (parent) => request("/api/locations" + qs({ parent_id: parent })),
    get: (id) => request(`/api/locations/${id}`),
    create: (body) => request("/api/locations", { method: "POST", body }),
    // Bring back a place under the code already printed on its label. body: { code, name, type?, hint? }
    restore: (body) => request("/api/locations/restore", { method: "POST", body }),
    // body: any of { name, type, hint }. The label code and position can never change.
    update: (id, body) => request(`/api/locations/${id}`, { method: "PATCH", body }),
    remove: (id) => request(`/api/locations/${id}`, { method: "DELETE" }),
    uploadPhoto: (id, file) => request(`/api/locations/${id}/photo`, { method: "POST", body: fileForm(file) }),
    removePhoto: (id) => request(`/api/locations/${id}/photo`, { method: "DELETE" }),
    items: (id, recursive = false) =>
      request(`/api/locations/${id}/items` + qs({ recursive: recursive || undefined })),
    byToken: (token) => request(`/api/locations/by-token/${encodeURIComponent(token)}`),
    byCode: (code) => request(`/api/locations/by-code/${encodeURIComponent(code.trim())}`),
    nextCode: (parentId, position) =>
      request("/api/locations/next-code" + qs({ parent_id: parentId, position })),
    // positions: [{ id, unplaced?, floor_id, x, y, w, h, door_side, door_offset, doors?: [{ side, offset }] }]; x,y,w,h all null = automatic. -> all rooms
    saveMapLayout: (positions) =>
      request("/api/locations/map-layout", { method: "PUT", body: { positions } }),
  },
  floors: {
    // -> [{ id, name, level, stairs_x, stairs_y, stairs: [{ x, y, direction }] }] sorted bottom to top
    list: () => request("/api/floors"),
    create: (body) => request("/api/floors", { method: "POST", body }),
    // body: any of { name, level, stairs_x, stairs_y, stairs: [{ x, y, direction }] }
    update: (id, body) => request(`/api/floors/${id}`, { method: "PATCH", body }),
    remove: (id) => request(`/api/floors/${id}`, { method: "DELETE" }),
  },
  // -> { query, items, places, item_total, place_total }
  search: (q) => request("/api/search" + qs({ q })),
  items: {
    // opts: { ids: "3,5,8", location_id, q, sort: "name"|"recent", limit }
    list: (opts = {}) => request("/api/items" + qs(opts)),
    get: (id) => request(`/api/items/${id}`),
    create: (body) => request("/api/items", { method: "POST", body }),
    // body: any of { name, description, quantity, tags, location_id } -> the updated item
    update: (id, body) => request(`/api/items/${id}`, { method: "PATCH", body }),
    // body: { location_id, items: [{ name, quantity, ... }] } -> created items, same order
    bulkCreate: (body) => request("/api/items/bulk", { method: "POST", body }),
    // body: { item_ids: [...], location_id } -> moved items
    move: (body) => request("/api/items/move", { method: "POST", body }),
    remove: (id) => request(`/api/items/${id}`, { method: "DELETE" }),
    uploadPhoto: (id, file) => request(`/api/items/${id}/photos`, { method: "POST", body: fileForm(file) }),
  },
  photos: {
    remove: (id) => request(`/api/photos/${id}`, { method: "DELETE" }),
  },
};
