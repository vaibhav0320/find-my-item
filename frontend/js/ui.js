// Small UI kit: tiny element builder + the shared pieces (thumbnail, code chip, tiles, rows, shell).
// All user text goes through textContent, never innerHTML.
import { api, mediaUrl } from "./api.js?v=30";
import { activeRole, chooseDefaultHome, getActiveHomeId, loadHomes, setActiveHomeId } from "./homes.js?v=30";

// `html:` is only for our own static SVG icons. Anything else (or anything that looks like script) is refused,
// so user text can never be turned into markup by accident.
const SVG_ONLY = /^<svg[\s>][\s\S]*<\/svg>$/;
const SVG_FORBIDDEN = /<script|<foreignObject|<iframe|\son[a-z]+\s*=|javascript:|<a[\s>]|href\s*=/i;
function trustedSvg(markup) {
  if (typeof markup !== "string" || !SVG_ONLY.test(markup.trim()) || SVG_FORBIDDEN.test(markup)) {
    throw new Error("html: only accepts static <svg> markup.");
  }
  return markup;
}

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "html") node.innerHTML = trustedSvg(value);
    // The page policy (CSP) forbids style="" attributes, but setting styles through the DOM is allowed.
    else if (key === "style" && typeof value === "string") node.style.cssText = value;
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

// Replace everything inside `parent`. Unlike the raw DOM replaceChildren(), this skips
// null / undefined / false and flattens arrays (the raw one would print the word "null").
export function fill(parent, ...children) {
  parent.replaceChildren(
    ...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  );
}

export const params = new URLSearchParams(location.search);
export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** Which way a room item faces on the floor-plan grid (0 = south / toward the door wall in most rooms). */
export const MAP_FACING = { 0: "↓ South", 90: "← West", 180: "↑ North", 270: "→ East" };

// Kinds of cabinet / interior furniture offered on the add, edit, and map screens.
export const CABINET_TYPES = [
  "Cabinet",
  "Wardrobe",
  "Cupboard",
  "Drawer",
  "Shelf",
  "Table",
  "Desk",
  "Sofa",
  "Bed",
  "Chair",
  "Lamp",
  "Rug",
  "TV unit",
  "Fridge",
  "Plant",
  "Box",
  "Other",
];

// ---------- text size (remembered on this device) ----------
const TEXT_SIZES = [
  { key: "normal", label: "Normal text" },
  { key: "large", label: "Large text" },
  { key: "xlarge", label: "Extra large text" },
];
const SIZE_KEY = "fmi_text_size";
function savedTextSize() {
  try {
    const v = localStorage.getItem(SIZE_KEY);
    return TEXT_SIZES.some((s) => s.key === v) ? v : "normal";
  } catch {
    return "normal"; // storage can be blocked (private mode); the choice then lasts for this page only
  }
}
function applyTextSize(key) {
  const root = document.documentElement;
  root.classList.toggle("text-large", key === "large");
  root.classList.toggle("text-xlarge", key === "xlarge");
}
applyTextSize(savedTextSize()); // runs as soon as this module loads, before anything is drawn

// ---------- icons (picture + label always go together) ----------
const ICONS = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  door: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><circle cx="15" cy="12" r="1"/>',
  box: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M3 12h18"/>',
  loft: '<rect x="3" y="3" width="18" height="8" rx="1.5"/><path d="M12 3v8"/><path d="M8 15l4 4 4-4"/>',
  wall: '<path d="M3 3h18"/><rect x="4" y="6" width="16" height="10" rx="1.5"/><path d="M12 6v10"/>',
  download: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 19h16"/>',
  camera:
    '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20v1"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.2-4.2"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M4 12h16"/>',
  map: '<polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/>',
  print: '<path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.6-1.5"/>',
  eye: '<path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M17.9 17.9A10.9 10.9 0 0 1 12 19c-6.2 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9"/><path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c6.2 0 10 7 10 7a18.5 18.5 0 0 1-2.2 3.2"/><path d="M1 1l22 22"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3"/><path d="M17 6l3 3"/><path d="M14 9l2 2"/>',
  rotateLeft: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  rotateRight: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  shelf: '<path d="M4 4v16M20 4v16M4 8h16M4 14h16M4 19h16"/>',
  table: '<path d="M3 9h18"/><path d="M5 9v10M19 9v10"/><path d="M3 7h18v2H3z"/>',
  sofa: '<path d="M4 12V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><rect x="2" y="11" width="20" height="6" rx="2"/><path d="M5 17v3M19 17v3"/>',
  bed: '<path d="M3 7v12M21 11v8M3 15h18"/><path d="M3 11h18v4H3z"/><rect x="5" y="8" width="5" height="3" rx="1"/>',
  save:
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
  fit: '<path d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4"/>',
  pin: '<path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  users:
    '<circle cx="9" cy="8" r="3.2"/><path d="M3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1"/><circle cx="17" cy="9" r="2.4"/><path d="M17 14.2a4 4 0 0 1 4 3.8V20"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  settings:
    '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
};

export function icon(name, size = 22) {
  return h("span", {
    class: "icon",
    "aria-hidden": "true",
    html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.box}</svg>`,
  });
}

export function locationIconName(loc) {
  if (loc.kind === "room") return "door";
  const t = (loc.type || "").toLowerCase();
  if (t === "shelf") return "shelf";
  if (t === "table" || t === "desk") return "table";
  if (t === "sofa") return "sofa";
  if (t === "bed") return "bed";
  if (loc.position === "Loft") return "loft";
  if (loc.position === "Wall") return "wall";
  return "box";
}

export function thumbTone(entity, fallback) {
  if (entity?.kind === "room" || fallback === "door") return "tone-room";
  if (entity?.position === "Loft" || fallback === "loft") return "tone-loft";
  if (entity?.position === "Wall" || fallback === "wall") return "tone-wall";
  if (entity?.kind === "container" || fallback === "box") return "tone-floor";
  return "tone-item";
}

// Small square picture. Falls back to a tinted squircle with a type icon when there is no photo.
export function thumb(
  entity,
  { size = 44, fallback = "box", imgClass = "", fullUrl = null, alt = "", onChangeFile = null, onRemove = null } = {},
) {
  const tone = thumbTone(entity, fallback);
  const interactive = Boolean((entity.has_photo && (fullUrl || onChangeFile || onRemove)) || (!entity.has_photo && onChangeFile));
  const box = h("div", {
    class: `thumb ${tone}` + (entity.has_photo ? " has-img" : " empty") + (interactive ? " zoomable" : ""),
    style: `width:${size}px;height:${size}px`,
  });
  if (entity.has_photo && entity.thumb_url) {
    box.append(
      h("img", {
        class: imgClass || null,
        src: mediaUrl(entity.thumb_url),
        alt: alt || "",
        width: size,
        height: size,
        loading: "lazy",
      }),
    );
    if (interactive) {
      box.setAttribute("role", "button");
      box.setAttribute("tabindex", "0");
      box.setAttribute("title", "Tap to view or edit photo");
      const open = (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPhotoSheet(mediaUrl(fullUrl || entity.thumb_url), alt || entity.name || "Photo", {
          onChangeFile,
          onRemove,
        });
      };
      box.addEventListener("click", open);
      box.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") open(e);
      });
    }
  } else {
    box.append(icon(fallback, Math.round(size * 0.5)));
    if (onChangeFile) {
      const input = h("input", { type: "file", accept: "image/*", hidden: true });
      input.addEventListener("change", async () => {
        const files = [...input.files];
        input.value = "";
        if (files.length) await onChangeFile(files);
      });
      box.append(input);
      box.setAttribute("role", "button");
      box.setAttribute("tabindex", "0");
      box.setAttribute("title", "Tap to add a photo");
      const pick = (e) => {
        if (e.target === input) return;
        e.preventDefault();
        e.stopPropagation();
        input.click();
      };
      box.addEventListener("click", pick);
      box.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") pick(e);
      });
    }
  }
  return box;
}

export const codeChip = (code, position = null) =>
  h("span", { class: "code-chip" + (position ? ` pos-${position.toLowerCase()}` : "") }, code);

export const UNPLACED_ITEM_LABEL = "No place assigned yet";

// ---------- list pieces ----------
export function formatItemPath(item) {
  const steps = (item.location_path || []).map((p) => (p.code ? `${p.name} (${p.code})` : p.name));
  if (!steps.length) {
    const base = UNPLACED_ITEM_LABEL;
    return item.home_name ? `${item.home_name} · ${base}` : base;
  }
  if (item.floor_name) steps.unshift(item.floor_name);
  const path = steps.join(" › ");
  return item.home_name ? `${item.home_name} · ${path}` : path;
}

export function locationTile(loc) {
  const bits = [];
  if (loc.home_name) bits.push(loc.home_name);
  if (loc.type) bits.push(loc.type);
  if (loc.child_count) bits.push(plural(loc.child_count, "area"));
  bits.push(plural(loc.item_count || 0, "item"));
  const fallback = locationIconName(loc);
  const tone = thumbTone(loc, fallback);
  const imgSrc = loc.photo_url || loc.thumb_url;
  const hasImg = Boolean(loc.has_photo && imgSrc);
  return h(
    "a",
    { class: `tile ${tone}`, href: `location.html?id=${loc.id}` },
    h(
      "div",
      { class: `thumb tile-media ${tone}` + (hasImg ? " has-img" : " empty") },
      hasImg
        ? h("img", { src: mediaUrl(imgSrc), alt: loc.name, loading: "lazy" })
        : icon(fallback, 36),
    ),
    h(
      "div",
      { class: "tile-body" },
      h("div", { class: "tile-name" }, loc.name),
      codeChip(loc.code, loc.position),
      h("div", { class: "muted small tile-meta" }, bits.join(" · ")),
    ),
  );
}

export function itemRow(item, { showWhere = true, onPin = null, isPinned = false } = {}) {
  const hasPlace = Boolean(item.location_id && item.location_path?.length);
  const where = formatItemPath(item);
  const textCol = h(
    "div",
    { class: "row-text" },
    h(
      "div",
      { class: "row-title" },
      item.name,
      item.quantity > 1 ? h("span", { class: "qty-pill" }, ` × ${item.quantity}`) : null,
    ),
    showWhere && where ? h("div", { class: "row-where" + (hasPlace ? "" : " unplaced") }, where) : null,
  );
  if (!onPin || !hasPlace) {
    return h(
      "a",
      { class: "row", href: `item.html?id=${item.id}` },
      thumb(item, { size: 84, fallback: "camera" }),
      textCol,
      icon("chevron", 20),
    );
  }
  return h(
    "div",
    { class: "row row-with-pin" + (isPinned ? " is-pinned" : "") },
    h(
      "a",
      { class: "row-main-link", href: `item.html?id=${item.id}` },
      thumb(item, { size: 84, fallback: "camera" }),
      textCol,
    ),
    h(
      "button",
      {
        type: "button",
        class: "btn small row-pin-btn" + (isPinned ? " active" : ""),
        "aria-pressed": String(Boolean(isPinned)),
        "aria-label": isPinned ? `Hide ${item.name} on map` : `Show ${item.name} on map`,
        title: isPinned ? "Pinned on map" : "Show on map",
        onclick: () => onPin(item),
      },
      icon("pin", 18),
      h("span", { class: "row-pin-label" }, isPinned ? "Pinned" : "Map"),
    ),
  );
}

// Toggle buttons: exactly one option is selected. options = [{ key, label }]
export function pillGroup(options, value, onChange) {
  const wrap = h("div", { class: "pills", role: "group" });
  const paint = () =>
    fill(wrap, 
      ...options.map((o) =>
        h(
          "button",
          {
            type: "button",
            class: "pill",
            "aria-pressed": String(o.key === value),
            onclick: () => { value = o.key; paint(); onChange(value); },
          },
          o.label,
        ),
      ),
    );
  paint();
  return wrap;
}

// "- 3 +" number chooser. Returns { element, get, set }.
export function stepper(initial = 1, { min = 1, max = 9999, onChange = () => {} } = {}) {
  let value = initial;
  const shown = h("span", { class: "value", "aria-live": "polite" }, String(value));
  const set = (n) => {
    value = Math.max(min, Math.min(max, n));
    shown.textContent = String(value);
    onChange(value);
  };
  const element = h(
    "div",
    { class: "stepper" },
    h("button", { type: "button", class: "btn", "aria-label": "One less", onclick: () => set(value - 1) }, icon("minus", 22)),
    shown,
    h("button", { type: "button", class: "btn", "aria-label": "One more", onclick: () => set(value + 1) }, icon("plus", 22)),
  );
  return { element, get: () => value, set };
}

// A labelled form row: heading, the control, optional small help text.
export function field(label, control, help) {
  return h("div", { class: "field" }, h("label", {}, label), control, help ? h("div", { class: "help" }, help) : null);
}

// Password box with a big "Show" / "Hide" button so typing on a phone is easy to check.
export function passwordField(label, { id = null, placeholder = "", autocomplete = "current-password", help = null } = {}) {
  let shown = false;
  const input = h("input", {
    type: "password",
    id,
    placeholder,
    autocomplete,
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
  });
  const toggleBtn = h("button", {
    type: "button",
    class: "btn small pw-toggle",
    "aria-pressed": "false",
    "aria-label": "Show password",
  });
  const paintToggle = () => {
    input.type = shown ? "text" : "password";
    toggleBtn.setAttribute("aria-pressed", String(shown));
    toggleBtn.setAttribute("aria-label", shown ? "Hide password" : "Show password");
    fill(toggleBtn, icon(shown ? "eyeOff" : "eye", 20), shown ? "Hide" : "Show");
  };
  toggleBtn.addEventListener("click", () => {
    shown = !shown;
    paintToggle();
    input.focus();
  });
  paintToggle();
  const row = h("div", { class: "pw-row" }, input, toggleBtn);
  const labelEl = h("label", id ? { for: id } : {}, label);
  const wrap = h("div", { class: "field" }, labelEl, row, help ? h("div", { class: "help" }, help) : null);
  return { element: wrap, input, getValue: () => input.value };
}

// Red box for form problems; call box.show("message").
export function errorBox() {
  const box = h("div", { class: "notice error", role: "alert", hidden: true });
  box.show = (msg) => { box.textContent = msg; box.hidden = false; box.scrollIntoView({ block: "center" }); };
  return box;
}

// Runs `work` when a form is submitted: blocks double taps and shows problems in `err`.
// `work` should throw an Error with a plain-words message when something is wrong.
export async function submitWith(event, err, work) {
  event.preventDefault();
  err.hidden = true;
  const btn = event.submitter;
  const original = btn ? [...btn.childNodes] : [];
  if (btn) {
    btn.disabled = true;
    if (btn.classList.contains("btn-icon")) {
      fill(btn, h("span", { class: "loading-spinner btn-spinner", "aria-hidden": "true" }));
    } else {
      fill(btn, "Saving…"); // visible progress; the page changes or the old label returns below
    }
  }
  try {
    await work();
  } catch (ex) {
    err.show(ex.message);
    if (btn) {
      btn.disabled = false;
      fill(btn, original);
    }
  }
}

// Our own "Are you sure?" sheet (replaces the browser's confirm()). Resolves true / false.
// The destructive choice is red; Cancel is the default (first focus and Escape).
export function confirmSheet(message, { confirmLabel = "Yes", danger = false, cancelLabel = "Cancel" } = {}) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const close = (answer) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (previous && previous.focus) previous.focus();
      resolve(answer);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); close(false); }
      if (e.key === "Tab") { // keep focus inside the sheet
        const btns = [...overlay.querySelectorAll("button")];
        const i = btns.indexOf(document.activeElement);
        e.preventDefault();
        btns[(i + (e.shiftKey ? btns.length - 1 : 1)) % btns.length].focus();
      }
    };
    const cancel = h("button", { type: "button", class: "btn block", onclick: () => close(false) }, cancelLabel);
    const overlay = h(
      "div",
      { class: "sheet-backdrop", onclick: (e) => { if (e.target === overlay) close(false); } },
      h(
        "div",
        { class: "sheet", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "sheet-msg" },
        h("p", { id: "sheet-msg", class: "sheet-message" }, message),
        h("button", { type: "button", class: "btn block " + (danger ? "danger" : "primary"), onclick: () => close(true) }, confirmLabel),
        cancel,
      ),
    );
    document.addEventListener("keydown", onKey, true);
    document.body.append(overlay);
    cancel.focus();
  });
}

export function emptyState(message, ...actions) {
  return h("div", { class: "empty-state" }, h("p", {}, message), ...actions);
}

// Pages that only change things, and links into them: hidden for people who may only look.
const WRITE_HREF = /^(add|edit|bulk-add|bulk-move|restore)\.html|^map\.html\?room=/;

export const button = (
  label,
  { href, primary = false, danger = false, small = false, iconName, onclick, type, iconOnly = false, needsEdit = false } = {},
) => {
  const cls =
    "btn" +
    (needsEdit || (href && WRITE_HREF.test(href)) ? " needs-edit" : "") +
    (primary ? " primary" : "") +
    (danger ? " danger" : "") +
    (small || iconOnly ? " small" : "") +
    (iconOnly ? " btn-icon" : "");
  const iconSize = 20;
  const kids = iconOnly ? [icon(iconName, iconSize)] : [iconName ? icon(iconName, iconSize) : null, label];
  const a11y = iconOnly ? { "aria-label": label, title: label } : {};
  return href
    ? h("a", { class: cls, href, ...a11y }, ...kids)
    : h("button", { class: cls, type: type || "button", onclick, ...a11y }, ...kids);
};

// ---------- photos ----------
// Opens a full-size photo in a clean modal when a user taps a thumbnail to inspect or edit it.
export function openPhotoSheet(
  src,
  alt = "Photo",
  { onChangeFile = null, onRemove = null, changeLabel = "Change photo", removeLabel = "Remove photo" } = {},
) {
  const previous = document.activeElement;
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  const closeBtn = button("Close", { small: true, onclick: close });
  const editBtns = h(
    "div",
    { class: "photo-modal-actions" },
    onChangeFile
      ? fileButton(changeLabel, {
          small: true,
          onFiles: async (files) => {
            close();
            await onChangeFile(files);
          },
        })
      : null,
    onRemove
      ? button(removeLabel, {
          small: true,
          danger: true,
          needsEdit: true,
          iconName: "trash",
          onclick: async () => {
            close();
            await onRemove();
          },
        })
      : null,
    closeBtn,
  );
  const overlay = h(
    "div",
    { class: "photo-backdrop", onclick: (e) => { if (e.target === overlay) close(); } },
    h(
      "div",
      { class: "photo-modal", role: "dialog", "aria-modal": "true", "aria-label": alt },
      h("img", { class: "photo-modal-img", src, alt }),
      editBtns,
    ),
  );
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  closeBtn.focus();
}

// Compact thumbnail image for detail pages (`url` is an API path such as /api/photos/3).
// Tapping opens the full photo in a modal sheet.
export const photoImg = (url, alt, { size = 72 } = {}) =>
  h("img", {
    class: "photo-big",
    src: mediaUrl(url),
    alt,
    width: size,
    height: size,
    loading: "lazy",
    title: "Tap to view full photo",
    onclick: () => openPhotoSheet(mediaUrl(url), alt),
  });

// A button that opens the phone's camera / gallery. onFiles(files) runs with the chosen pictures.
export function fileButton(label, { multiple = false, onFiles, primary = false, small = false }) {
  const input = h("input", { type: "file", accept: "image/*", multiple: multiple || null, hidden: true });
  const btn = button(label, { iconName: "camera", primary, small, onclick: () => input.click() });
  input.addEventListener("change", async () => {
    const files = [...input.files];
    input.value = "";
    if (files.length) await onFiles(files);
  });
  return h("span", { class: "file-button needs-edit" }, btn, input);
}

// Photo chooser for forms: shows previews with a Remove button; read the result with getFiles().
export function photoPicker({ multiple = false, max = 10 } = {}) {
  let files = [];
  let urls = [];
  const strip = h("div", { class: "photo-strip" });
  const paint = () => {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = files.map((f) => URL.createObjectURL(f));
    fill(strip, 
      ...files.map((_, i) =>
        h(
          "div",
          { class: "photo-tile" },
          h("img", { src: urls[i], alt: "Chosen photo", width: 112, height: 112 }),
          h("button", { type: "button", class: "btn small", onclick: () => { files.splice(i, 1); paint(); } }, "Remove"),
        ),
      ),
    );
  };
  const pick = fileButton(multiple ? "Take or choose photos" : "Take or choose a photo", {
    multiple,
    onFiles: (chosen) => {
      files = multiple ? [...files, ...chosen].slice(0, max) : [chosen[0]];
      paint();
    },
  });
  return { element: h("div", {}, strip, pick), getFiles: () => files };
}

// ---------- page shell ----------
const TABS = [
  { key: "home", label: "Home", href: "index.html", icon: "home" },
  { key: "search", label: "Search", href: "search.html", icon: "search" },
  { key: "items", label: "All items", href: "items.html", icon: "list" },
  { key: "add", label: "Add", href: "add.html", icon: "plus", needsEdit: true },
  { key: "scan", label: "Scan", href: "scan.html", icon: "scan" },
];

// Three "A" buttons of growing size; the choice is saved and applied on every page.
function textSizeControl() {
  let current = savedTextSize();
  const wrap = h("div", { class: "text-size", role: "group", "aria-label": "Text size" });
  const paint = () =>
    fill(
      wrap,
      TEXT_SIZES.map((s, i) =>
        h(
          "button",
          {
            type: "button",
            class: `size-btn size-${i}`,
            "aria-label": s.label,
            title: s.label,
            "aria-pressed": String(s.key === current),
            onclick: () => {
              current = s.key;
              try { localStorage.setItem(SIZE_KEY, current); } catch { /* not saved, still applied */ }
              applyTextSize(current);
              paint();
            },
          },
          "A",
        ),
      ),
    );
  paint();
  return wrap;
}

function burgerMenuControl() {
  let open = false;
  const path = location.pathname;
  const isPage = (name) => new RegExp(`(?:^|/)${name}\\.html$`, "i").test(path);
  const whoSlot = h("div", { class: "burger-who muted small", hidden: true });
  const signOutSlot = h("div", {});
  const adminSlot = h("div", { hidden: true }); // only filled in for administrators
  const invitesSlot = h("div", {}); // "Invitations (n)" while some wait for an answer
  const sharingSlot = h("div", {}); // "Sharing" for the active home, filled in once the homes are known

  const closeMenu = () => {
    if (!open) return;
    open = false;
    popup.hidden = true;
    burgerBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
  };

  const onOutside = (e) => {
    if (!wrap.contains(e.target)) closeMenu();
  };

  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu();
      burgerBtn.focus();
    }
  };

  const toggleMenu = () => {
    if (open) {
      closeMenu();
      return;
    }
    open = true;
    popup.hidden = false;
    burgerBtn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKey, true);
  };

  const burgerBtn = h(
    "button",
    {
      type: "button",
      class: "size-btn burger-btn",
      "aria-label": "Menu",
      title: "Menu",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      onclick: toggleMenu,
    },
    icon("menu", 22),
  );

  const menuLink = (href, iconName, label, active) =>
    h(
      "a",
      { class: "burger-item" + (active ? " active" : ""), role: "menuitem", href, onclick: closeMenu },
      icon(iconName, 20),
      h("span", {}, label),
    );

  const popup = h(
    "div",
    { class: "burger-popup", role: "menu", hidden: true },
    whoSlot,
    menuLink("account.html", "key", "My account", isPage("account")),
    sharingSlot,
    invitesSlot,
    menuLink("models.html", "sofa", "3D models", isPage("models") || isPage("model-new") || isPage("model-view")),
    menuLink("admin.html", "settings", "Settings", isPage("admin")),
    adminSlot,
    signOutSlot,
  );

  fill(
    signOutSlot,
    h(
      "button",
      {
        type: "button",
        class: "burger-item danger",
        role: "menuitem",
        onclick: async () => {
          closeMenu();
          const ok = await confirmSheet("Sign out on this device?", { confirmLabel: "Sign out" });
          if (!ok) return;
          await api.auth.logout();
          location.replace("login.html");
        },
      },
      icon("lock", 20),
      h("span", {}, "Sign out"),
    ),
  );

  const paintSharing = (homes) => {
    const home = homes.find((x) => x.id === getActiveHomeId()) || homes[0];
    if (!home) return;
    fill(sharingSlot, menuLink(`home-members.html?home=${home.id}`, "users", "Sharing", isPage("home-members")));
  };
  loadHomes().then(paintSharing).catch(() => {});
  api.invitations
    .list()
    .then((list) => {
      if (list.length) fill(invitesSlot, menuLink("index.html#invitations", "users", `Invitations (${list.length})`, false));
    })
    .catch(() => {});
  window.addEventListener("fmi-home-changed", () => loadHomes().then(paintSharing).catch(() => {}));

  api.auth
    .status()
    .then((st) => {
      if (st && st.authenticated && st.email) {
        whoSlot.textContent = st.email;
        whoSlot.hidden = false;
        if (st.is_superadmin) {
          adminSlot.hidden = false;
          fill(
            adminSlot,
            menuLink("admin-users.html", "settings", "Site administration", isPage("admin-users")),
            menuLink("admin-models.html", "sofa", "3D models administration", isPage("admin-models")),
          );
        }
      }
    })
    .catch(() => {});

  const wrap = h("div", { class: "burger-menu-wrap" }, burgerBtn, popup);
  return wrap;
}

function homeSwitcherBar() {
  const wrap = h("div", { class: "home-switcher field", hidden: true });
  const paint = () =>
    loadHomes()
      .then((homes) => {
        if (homes.length <= 1) {
          wrap.hidden = true;
          return;
        }
        wrap.hidden = false;
        const pills = homes.map((home) => ({
          key: String(home.id),
          label:
            home.name +
            (home.role === "viewer" ? " (view only)" : home.is_owner ? "" : " (shared)") +
            (home.is_default ? " \u2605" : ""),
        }));
        const active = homes.find((x) => x.id === getActiveHomeId());
        const startingHome =
          active && !active.is_default
            ? button("Make this my starting home", {
                small: true,
                iconName: "pin",
                onclick: async () => {
                  await chooseDefaultHome(active.id);
                  paint();
                },
              })
            : h("p", { class: "muted small" }, "\u2605 is the home that opens first.");
        fill(
          wrap,
          h("div", { class: "label" }, "Which home?"),
          pillGroup(pills, String(getActiveHomeId()), (key) => setActiveHomeId(Number(key))),
          startingHome,
        );
      })
      .catch(() => {});
  paint();
  window.addEventListener("fmi-home-changed", paint);
  return wrap;
}

// Pages that only change things: people who may only look get a short explanation instead.
const WRITE_PAGE = /(?:^|\/)(add|edit|bulk-add|bulk-move|restore)\.html$/i;

function guardViewOnly(header) {
  const note = h(
    "div",
    { class: "notice view-only-note", role: "status", hidden: true },
    "You can look at this home but not change it.",
  );
  header.append(note);
  const paint = () => {
    const viewer = activeRole() === "viewer";
    note.hidden = !viewer;
    document.documentElement.classList.toggle("view-only-page", viewer && WRITE_PAGE.test(location.pathname));
  };
  loadHomes().then(paint).catch(() => {});
  window.addEventListener("fmi-home-changed", paint);
}

export function mountShell({ title, backHref = null, crumbs = null, activeTab = "home", hideTabs = false, homeSwitcher = true }) {
  const header = document.getElementById("header");
  const main = document.getElementById("main");
  const nav = document.getElementById("nav");
  document.title = `${title} · Find My Item`;

  // Replace the raw HTML fallback with a clear progress indicator while this page fetches its data.
  if (!main.childElementCount && main.textContent.trim() === "Loading…") {
    fill(
      main,
      h(
        "div",
        { class: "loading-state", role: "status" },
        h("span", { class: "loading-spinner", "aria-hidden": "true" }),
        h("span", {}, "Loading…"),
      ),
    );
  }

  fill(header,
    h(
      "div",
      { class: "header-top" },
      backHref ? h("a", { class: "back", href: backHref }, icon("back", 22), "Back") : h("span", {}),
      h(
        "div",
        { class: "header-actions" },
        textSizeControl(),
        hideTabs ? null : burgerMenuControl(),
      ),
    ),
    h("h1", {}, title),
    hideTabs || !homeSwitcher ? null : homeSwitcherBar(),
    crumbs && crumbs.length
      ? h(
          "nav",
          { class: "crumbs", "aria-label": "You are here" },
          h("a", { class: "crumb", href: "index.html" }, "Home"),
          crumbs.map((c, i) =>
            i === crumbs.length - 1
              ? h("span", { class: "crumb current", "aria-current": "page" }, c.name)
              : h("a", { class: "crumb", href: c.href || `location.html?id=${c.id}` }, c.name),
          ),
        )
      : null,
  );

  if (!hideTabs && homeSwitcher) guardViewOnly(header);

  nav.hidden = Boolean(hideTabs);
  if (hideTabs) {
    fill(nav);
  } else {
    fill(nav, 
      ...TABS.map((t) =>
        h(
          "a",
          { class: "tab" + (t.key === activeTab ? " active" : "") + (t.needsEdit ? " needs-edit" : ""), href: t.href, "aria-current": t.key === activeTab ? "page" : null },
          icon(t.icon, 26),
          t.label,
        ),
      ),
    );
  }
  return { main };
}

export function showError(main, error, retry) {
  fill(main, 
    h(
      "div",
      { class: "notice error", role: "alert" },
      h("p", {}, error.message || String(error)),
      retry ? button("Try again", { onclick: retry }) : null,
    ),
  );
}
