// Which property (city flat, beach house, ...) is active on this device.
import { api } from "./api.js?v=15";

const ACTIVE_HOME_KEY = "fmi_active_home_id";
let homesCache = null;
let homesInflight = null;

export function getActiveHomeId() {
  try {
    const raw = localStorage.getItem(ACTIVE_HOME_KEY);
    if (!raw) return 1;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 1;
  } catch {
    return 1;
  }
}

export function setActiveHomeId(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n <= 0) return;
  try {
    localStorage.setItem(ACTIVE_HOME_KEY, String(n));
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new CustomEvent("fmi-home-changed", { detail: { homeId: n } }));
}

export function homeScope() {
  return { home_id: getActiveHomeId() };
}

export async function loadHomes({ force = false } = {}) {
  if (!force && homesCache) return homesCache;
  if (!force && homesInflight) return homesInflight;
  homesInflight = api.homes
    .list()
    .then((rows) => {
      homesCache = rows;
      const active = getActiveHomeId();
      if (!rows.some((h) => h.id === active) && rows.length) {
        setActiveHomeId(rows[0].id);
      }
      return rows;
    })
    .finally(() => {
      homesInflight = null;
    });
  return homesInflight;
}

export function activeHomeName(homes) {
  const id = getActiveHomeId();
  const match = homes.find((h) => h.id === id);
  return match ? match.name : "My home";
}

export function homeById(homes, id) {
  return homes.find((h) => h.id === id);
}

/** Remember this home when opening a place or item from search / QR. */
export function adoptHomeFromRecord(record) {
  if (record?.home_id) setActiveHomeId(record.home_id);
}