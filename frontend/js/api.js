// The only place that knows where the backend lives.
// - Two-server laptop / home mode (:8080 frontend): talks to port 8000 on the same host.
// - Single-port Docker / cloud PaaS / reverse proxy (:80, :443, etc.): same origin ("").
// - Override explicitly via window.FMI_API_BASE before this module loads (see js/config.js).
function resolveApiBase() {
  if (window.FMI_API_BASE !== undefined) return window.FMI_API_BASE;
  if (location.port === "8080") return `${location.protocol}//${location.hostname}:8000`;
  return "";
}

export const API_BASE = resolveApiBase();

const TOKEN_KEY = "fmi_auth_token";

export function getAuthToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setAuthToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: HttpOnly cookie still carries the session on same-site origins */
  }
}

export function clearAuthToken() {
  setAuthToken("");
  forgetActiveHome();
}

// The "which home am I looking at" choice belongs to one account, so it never carries over to the next one.
function forgetActiveHome() {
  try {
    localStorage.removeItem("fmi_active_home_id");
  } catch {
    /* storage unavailable: nothing to forget */
  }
}

// The session cookie does the work when the page and the API share one address. Only the two-server
// home setup (page on :8080, API on :8000) needs the token for <img> and download links, so only then
// is it kept in this browser's storage.
async function rememberToken(out) {
  forgetActiveHome();
  if (out?.token && API_BASE) setAuthToken(out.token);
  // Home ids are per account (not always 1), so start on this account's first home.
  try {
    const homes = await request("/api/homes", { redirectOnAuth: false });
    if (Array.isArray(homes) && homes.length) {
      const start = homes.find((x) => x.is_default) || homes[0]; // the home the person chose to open first
      localStorage.setItem("fmi_active_home_id", String(start.id));
    }
  } catch {
    /* the pages pick a home themselves if this did not work */
  }
}

const APP_SETTINGS_KEY = "fmi_app_settings";
export const DEFAULT_APP_SETTINGS = Object.freeze({
  map_max_zoom: 2.5,
  photo_max_px: 1600,
  photo_quality: 85,
});
let settingsInflight = null;

function sanitizeAppSettings(raw) {
  const num = Number(raw?.map_max_zoom);
  const zoom = Number.isFinite(num)
    ? Math.min(4.0, Math.max(1.0, Math.round(num * 100) / 100))
    : DEFAULT_APP_SETTINGS.map_max_zoom;
  const pxNum = Number(raw?.photo_max_px);
  const photoMaxPx = Number.isFinite(pxNum)
    ? Math.min(2400, Math.max(600, Math.round(pxNum)))
    : DEFAULT_APP_SETTINGS.photo_max_px;
  const qNum = Number(raw?.photo_quality);
  const photoQuality = Number.isFinite(qNum)
    ? Math.min(95, Math.max(50, Math.round(qNum)))
    : DEFAULT_APP_SETTINGS.photo_quality;
  return {
    map_max_zoom: zoom,
    photo_max_px: photoMaxPx,
    photo_quality: photoQuality,
  };
}

export function getCachedAppSettings() {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS };
    return sanitizeAppSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveCachedAppSettings(raw) {
  const clean = sanitizeAppSettings(raw);
  try {
    localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(clean));
  } catch {
    /* private mode */
  }
  return clean;
}

export async function loadAppSettings({ force = false } = {}) {
  if (!force && settingsInflight) return settingsInflight;
  settingsInflight = request("/api/settings")
    .then((out) => saveCachedAppSettings(out))
    .catch(() => getCachedAppSettings())
    .finally(() => {
      settingsInflight = null;
    });
  return settingsInflight;
}

// Builds a full URL for <img> tags and file downloads, attaching the fallback session token
// when signed in from outside home so cross-origin browsers (e.g. Safari ITP) load photos too.
export function mediaUrl(path) {
  if (!path) return "";
  const token = getAuthToken();
  if (!token) return API_BASE + path;
  const sep = path.includes("?") ? "&" : "?";
  return `${API_BASE}${path}${sep}auth=${encodeURIComponent(token)}`;
}

// Pages that work without being signed in (no redirect to the sign-in page while on them).
function isPublicPage() {
  return /(?:^|\/)(?:welcome|login|signup|verify|forgot)\.html$/i.test(location.pathname);
}

function redirectToLogin() {
  clearAuthToken();
  if (isPublicPage()) return;
  const page = (location.pathname.split("/").pop() || "index.html") + location.search;
  // A plain visit to the front door (no deep link) gets the landing page; deep links still go to sign-in.
  if (page === "index.html") {
    location.replace("welcome.html");
    return;
  }
  location.replace(`login.html?next=${encodeURIComponent(page)}`);
}

function parseErrorBody(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function apiErrorMessage(status, body) {
  if (body && typeof body.detail === "string" && body.detail.trim()) return body.detail.trim();
  if (body && Array.isArray(body.detail) && body.detail.length) {
    const first = body.detail[0];
    if (typeof first === "string") return first;
    if (first && typeof first.msg === "string") return first.msg;
  }
  if (status === 413) {
    return "That photo or file is too large. Please choose a smaller one and try again.";
  }
  if (status === 507) {
    return "The server is out of storage space. Please delete some photos or things you no longer need.";
  }
  return "Something went wrong. Please check what you typed and try again.";
}

async function request(path, { method = "GET", body, redirectOnAuth = true } = {}) {
  const isForm = body instanceof FormData; // the browser sets the multipart header itself
  const headers = {};
  if (body && !isForm) headers["Content-Type"] = "application/json";
  const token = getAuthToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: "include",
      headers: Object.keys(headers).length ? headers : undefined,
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new Error("Cannot reach the home server. Please check that it is switched on.");
  }
  if (!res.ok) {
    const isAuthEndpoint = path.startsWith("/api/auth/");
    if (redirectOnAuth && !isAuthEndpoint && (res.status === 401 || res.status === 403)) {
      if (!isPublicPage()) {
        redirectToLogin();
        return new Promise(() => {}); // wait quietly while the browser opens login.html
      }
    }
    const err = parseErrorBody(await res.text());
    throw Object.assign(new Error(apiErrorMessage(res.status, err)), { status: res.status });
  }
  return res.status === 204 ? null : res.json();
}

// Downloads a file (a .glb 3D model) as bytes. `path` is an API path such as /api/models/3/file.
export async function fetchBinary(path) {
  let res;
  try {
    res = await fetch(mediaUrl(path), { credentials: "include" });
  } catch {
    throw new Error("Cannot reach the home server. Please check that it is switched on.");
  }
  if (!res.ok) throw new Error("We could not load that 3D model.");
  return res.arrayBuffer();
}

// Multipart form for a new 3D model: the .glb, the sprite sheet picture the browser drew, and its details.
export function modelForm({ name, glb, sprite, meta, category }) {
  const form = new FormData();
  form.append("name", name);
  form.append("meta", JSON.stringify(meta));
  if (category) form.append("category", category);
  form.append("glb", glb, "model.glb");
  form.append("sprite", sprite, "sprites.png");
  return form;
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
  health: () => request("/api/health", { redirectOnAuth: false }),
  settings: {
    get: () => loadAppSettings({ force: true }),
    update: async (body) => {
      const out = await request("/api/settings", { method: "PATCH", body });
      return saveCachedAppSettings(out);
    },
  },
  auth: {
    // -> { authenticated, email, signups_open }  (never fails because you are signed out)
    status: () => request("/api/auth/status", { redirectOnAuth: false }),
    // -> { email, storage_used_bytes, storage_limit_bytes, items, items_limit, places, ... }
    me: () => request("/api/auth/me", { redirectOnAuth: false }),
    // Step 1: emails a 6-digit code. Nothing is created until verify().
    signup: ({ email, password }) =>
      request("/api/auth/signup", { method: "POST", body: { email, password }, redirectOnAuth: false }),
    resend: ({ email }) =>
      request("/api/auth/resend", { method: "POST", body: { email }, redirectOnAuth: false }),
    // Step 2: the code creates the account and signs you in.
    verify: async ({ email, code }) => {
      const out = await request("/api/auth/verify", { method: "POST", body: { email, code }, redirectOnAuth: false });
      await rememberToken(out);
      return out;
    },
    login: async ({ email, password, remember = true }) => {
      const out = await request("/api/auth/login", {
        method: "POST",
        body: { email, password, remember },
        redirectOnAuth: false,
      });
      await rememberToken(out);
      return out;
    },
    logout: async () => {
      try {
        await request("/api/auth/logout", { method: "POST", redirectOnAuth: false });
      } finally {
        clearAuthToken();
      }
    },
    forgot: ({ email }) =>
      request("/api/auth/forgot", { method: "POST", body: { email }, redirectOnAuth: false }),
    reset: ({ email, code, new_password }) =>
      request("/api/auth/reset", { method: "POST", body: { email, code, new_password }, redirectOnAuth: false }),
    changePassword: async ({ current_password, new_password }) => {
      const out = await request("/api/auth/password", {
        method: "POST",
        body: { current_password, new_password },
        redirectOnAuth: false,
      });
      await rememberToken(out);
      return out;
    },
    deleteAccount: async ({ password, delete_shared = false }) => {
      await request("/api/auth/account", { method: "DELETE", body: { password, delete_shared }, redirectOnAuth: false });
      clearAuthToken();
    },
  },
  // Administrators only. A 403 here means "not an administrator", never "sign in again".
  admin: {
    overview: () => request("/api/admin/overview", { redirectOnAuth: false }),
    users: () => request("/api/admin/users", { redirectOnAuth: false }),
    update: (id, patch) => request(`/api/admin/users/${id}`, { method: "PATCH", body: patch, redirectOnAuth: false }),
    signOut: (id) => request(`/api/admin/users/${id}/signout`, { method: "POST", redirectOnAuth: false }),
    // 3D models: the public library, waiting shares, and every account's private models (admins only)
    models: {
      list: () => request("/api/admin/models", { redirectOnAuth: false }),
      log: () => request("/api/admin/models/log", { redirectOnAuth: false }),
      upload: (form) => request("/api/admin/models", { method: "POST", body: form, redirectOnAuth: false }),
      edit: (id, body) => request(`/api/admin/models/public/${id}`, { method: "PATCH", body, redirectOnAuth: false }),
      approve: (id) => request(`/api/admin/models/public/${id}/approve`, { method: "POST", redirectOnAuth: false }),
      reject: (id, reason) =>
        request(`/api/admin/models/public/${id}/reject`, { method: "POST", body: { reason: reason || null }, redirectOnAuth: false }),
      unpublish: (id, reason) =>
        request(`/api/admin/models/public/${id}/unpublish`, { method: "POST", body: { reason: reason || null }, redirectOnAuth: false }),
      removePublic: (id) => request(`/api/admin/models/public/${id}`, { method: "DELETE", redirectOnAuth: false }),
      removePrivate: (id) => request(`/api/admin/models/private/${id}`, { method: "DELETE", redirectOnAuth: false }),
    },
  },
  // My 3D models (private) and the public library
  models: {
    list: () => request("/api/models"),
    add: (form) => request("/api/models", { method: "POST", body: form }),
    rename: (id, name) => request(`/api/models/${id}`, { method: "PATCH", body: { name } }),
    remove: (id) => request(`/api/models/${id}`, { method: "DELETE" }),
    share: (id) => request(`/api/models/${id}/publish`, { method: "POST" }),
    withdraw: (id) => request(`/api/models/${id}/publish`, { method: "DELETE" }),
  },
  library: {
    list: () => request("/api/library"),
  },
  // A plain link: the browser downloads a zip with your data (data.json) and your photos.
  backupUrl: () => mediaUrl("/api/backup"),
  invitations: {
    list: () => request("/api/invitations"),
    accept: (id) => request(`/api/invitations/${id}/accept`, { method: "POST" }),
    decline: (id) => request(`/api/invitations/${id}`, { method: "DELETE" }),
  },
  homes: {
    list: () => request("/api/homes"),
    create: (body) => request("/api/homes", { method: "POST", body }),
    setDefault: (homeId) => request("/api/homes/default", { method: "PUT", body: { home_id: homeId } }),
    members: {
      list: (homeId) => request(`/api/homes/${homeId}/members`),
      invite: (homeId, body) => request(`/api/homes/${homeId}/members`, { method: "POST", body }),
      setRole: (homeId, memberId, role) =>
        request(`/api/homes/${homeId}/members/${memberId}`, { method: "PATCH", body: { role } }),
      remove: (homeId, memberId) => request(`/api/homes/${homeId}/members/${memberId}`, { method: "DELETE" }),
      leave: (homeId) => request(`/api/homes/${homeId}/members/me`, { method: "DELETE" }),
      transfer: (homeId, body) => request(`/api/homes/${homeId}/transfer`, { method: "POST", body }),
    },
  },
  locations: {
    // parent: undefined -> all, "null" -> top-level rooms, number -> children
    // or pass { parent_id, home_id }
    list: (parentOrOpts) => {
      const opts =
        parentOrOpts !== null && typeof parentOrOpts === "object"
          ? parentOrOpts
          : { parent_id: parentOrOpts };
      return request("/api/locations" + qs(opts));
    },
    get: (id) => request(`/api/locations/${id}`),
    create: (body) => request("/api/locations", { method: "POST", body }),
    // Bring back a place under the code already printed on its label. body: { code, name, type?, hint? }
    restore: (body) => request("/api/locations/restore", { method: "POST", body }),
    // body: any of { name, type, hint }. The label code and position can never change.
    update: (id, body) => request(`/api/locations/${id}`, { method: "PATCH", body }),
    remove: (id) => request(`/api/locations/${id}`, { method: "DELETE" }),
    // The 3D look on the map. body: { model_id } (mine) | { public_model_id } (library) | {} (plain box shape)
    setModel: (id, body) => request(`/api/locations/${id}/model`, { method: "PUT", body }),
    turnOnMap: (id, direction = "right") =>
      request(`/api/locations/${id}/turn-on-map`, { method: "POST", body: { direction } }),
    uploadPhoto: (id, file) => request(`/api/locations/${id}/photo`, { method: "POST", body: fileForm(file) }),
    removePhoto: (id) => request(`/api/locations/${id}/photo`, { method: "DELETE" }),
    items: (id, recursive = false) =>
      request(`/api/locations/${id}/items` + qs({ recursive: recursive || undefined })),
    byToken: (token) => request(`/api/locations/by-token/${encodeURIComponent(token)}`),
    byCode: (code) => request(`/api/locations/by-code/${encodeURIComponent(code.trim())}`),
    nextCode: (parentId, position) =>
      request("/api/locations/next-code" + qs({ parent_id: parentId, position })),
    // positions: [{ id, unplaced?, floor_id, x, y, w, h, door_side, door_offset, doors?: [{ side, offset, width? }] }];
    // containers?: [{ id, unplaced?, x, y, w, h, rot, height }] (room-relative interior items; height in %). -> all rooms
    saveMapLayout: (positions, containers = undefined, home_id = undefined) =>
      request(
        "/api/locations/map-layout" + qs({ home_id }),
        {
          method: "PUT",
          body: containers ? { positions, containers } : { positions },
        },
      ),
  },
  floors: {
    // -> [{ id, name, level, stairs_x, stairs_y, stairs: [{ x, y, direction }] }] sorted bottom to top
    list: (opts = {}) => request("/api/floors" + qs(opts)),
    create: (body, home_id) => request("/api/floors" + qs({ home_id }), { method: "POST", body }),
    // body: any of { name, level, stairs_x, stairs_y, stairs: [{ x, y, direction }] }
    update: (id, body) => request(`/api/floors/${id}`, { method: "PATCH", body }),
    remove: (id) => request(`/api/floors/${id}`, { method: "DELETE" }),
  },
  // -> { query, items, places, item_total, place_total }
  search: (q, opts = {}) => request("/api/search" + qs({ q, ...opts })),
  items: {
    // opts: { ids: "3,5,8", location_id, unplaced: true, q, sort: "name"|"recent", limit }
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
