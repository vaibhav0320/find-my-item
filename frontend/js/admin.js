// Household Admin Panel (admin.html) — compact, icon-first controls for admins.
import { DEFAULT_APP_SETTINGS, api } from "./api.js?v=15";
import { loadHomes } from "./homes.js?v=15";
import {
  button,
  errorBox,
  field,
  fill,
  h,
  icon,
  mountShell,
  passwordField,
  pillGroup,
  showError,
  submitWith,
} from "./ui.js?v=15";

const { main } = mountShell({ title: "Admin", backHref: "index.html", activeTab: "home" });

const MIN_MAX_ZOOM = 1.0;
const MAX_MAX_ZOOM = 4.0;
const ZOOM_STEP = 0.25;

const ZOOM_PRESETS = [
  { key: "1", label: "Off" },
  { key: "1.5", label: "150%" },
  { key: "2", label: "200%" },
  { key: "2.5", label: "250%" },
  { key: "3", label: "300%" },
  { key: "4", label: "400%" },
];

const MIN_PHOTO_PX = 600;
const MAX_PHOTO_PX = 2400;
const PHOTO_PX_STEP = 200;

const PHOTO_PX_PRESETS = [
  { key: "800", label: "800" },
  { key: "1000", label: "1000" },
  { key: "1200", label: "1200" },
  { key: "1600", label: "1600" },
  { key: "2000", label: "2000" },
];

const MIN_PHOTO_QUALITY = 50;
const MAX_PHOTO_QUALITY = 95;
const PHOTO_QUALITY_STEP = 5;

const PHOTO_QUALITY_PRESETS = [
  { key: "65", label: "65%" },
  { key: "75", label: "75%" },
  { key: "85", label: "85%" },
  { key: "92", label: "92%" },
];

const clampMaxZoom = (val) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_APP_SETTINGS.map_max_zoom;
  return Math.min(MAX_MAX_ZOOM, Math.max(MIN_MAX_ZOOM, Math.round(num * 100) / 100));
};

const clampPhotoPx = (val) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_APP_SETTINGS.photo_max_px;
  return Math.min(MAX_PHOTO_PX, Math.max(MIN_PHOTO_PX, Math.round(num)));
};

const clampPhotoQuality = (val) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_APP_SETTINGS.photo_quality;
  return Math.min(MAX_PHOTO_QUALITY, Math.max(MIN_PHOTO_QUALITY, Math.round(num)));
};

const estimatePhotoKb = (px, quality) => {
  const areaScale = (px * px) / (1600 * 1600);
  const qScale = Math.pow(quality / 85, 2.2);
  const est = Math.max(25, Math.round((220 * areaScale * qScale) / 10) * 10);
  return `~${est} KB`;
};

function passwordStatusText(authStatus) {
  if (!authStatus) return "—";
  if (authStatus.password_source === "env") return "Env var";
  if (!authStatus.password_configured) return "Not set";
  return authStatus.auth_mode === "always" ? "Always on" : "Wi-Fi bypass";
}

function openPasswordDialog(authStatus, onSaved) {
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

  let content;
  if (authStatus?.password_source === "env") {
    content = h(
      "div",
      { class: "auth-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "auth-modal-title" },
      h("h2", { id: "auth-modal-title" }, "Outside-home password"),
      h("p", { class: "muted small" }, "Managed via FMI_AUTH_PASSWORD environment variable."),
      h(
        "div",
        { class: "admin-toolbar" },
        button("Close", { primary: true, iconName: "close", iconOnly: true, onclick: close }),
      ),
    );
  } else {
    const err = errorBox();
    const hasExisting = authStatus?.password_source === "db";
    const currentPw = hasExisting
      ? passwordField("Current password", {
          id: "pw-current",
          placeholder: "Current password",
          autocomplete: "current-password",
        })
      : null;
    const newPw = passwordField(hasExisting ? "New password" : "Password", {
      id: "pw-new",
      placeholder: "Min 4 characters",
      autocomplete: "new-password",
    });

    content = h(
      "form",
      {
        class: "auth-modal",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "auth-modal-title",
        onsubmit: (e) =>
          submitWith(e, err, async () => {
            if (hasExisting && !currentPw.getValue().trim()) {
              throw new Error("Enter current password.");
            }
            const nextVal = newPw.getValue().trim();
            if (nextVal.length < 4) {
              throw new Error("Password must be at least 4 characters.");
            }
            await api.auth.setPassword({
              current_password: hasExisting ? currentPw.getValue() : null,
              new_password: nextVal,
            });
            close();
            if (onSaved) onSaved();
          }),
      },
      h("h2", { id: "auth-modal-title" }, "Outside-home password"),
      err,
      currentPw ? currentPw.element : null,
      newPw.element,
      h(
        "div",
        { class: "admin-toolbar" },
        button("Save password", { type: "submit", primary: true, iconName: "save", iconOnly: true }),
        button("Cancel", { iconName: "close", iconOnly: true, onclick: close }),
      ),
    );
  }

  const overlay = h(
    "div",
    { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) close(); } },
    content,
  );
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  const firstFocus = overlay.querySelector("input, button");
  if (firstFocus) firstFocus.focus();
}

async function load() {
  try {
    const [initial, authStatus] = await Promise.all([
      api.settings.get(),
      api.auth.status().catch(() => null),
    ]);
    renderAdmin(initial, authStatus);
  } catch (err) {
    showError(main, err, load);
  }
}

function renderAdmin(initial, initialAuthStatus) {
  let authStatus = initialAuthStatus;
  let maxZoom = clampMaxZoom(initial?.map_max_zoom ?? DEFAULT_APP_SETTINGS.map_max_zoom);
  let photoMaxPx = clampPhotoPx(initial?.photo_max_px ?? DEFAULT_APP_SETTINGS.photo_max_px);
  let photoQuality = clampPhotoQuality(initial?.photo_quality ?? DEFAULT_APP_SETTINGS.photo_quality);

  const err = errorBox();
  const savedNote = h("div", { class: "notice auth-saved-note", role: "status", hidden: true });
  const systemSlot = h("div", {});
  const formSlot = h("div", {});

  function markEdited() {
    savedNote.hidden = true;
    err.hidden = true;
  }

  function setMaxZoom(nextVal) {
    maxZoom = clampMaxZoom(nextVal);
    markEdited();
    paintForm();
  }

  function setPhotoMaxPx(nextVal) {
    photoMaxPx = clampPhotoPx(nextVal);
    markEdited();
    paintForm();
  }

  function setPhotoQuality(nextVal) {
    photoQuality = clampPhotoQuality(nextVal);
    markEdited();
    paintForm();
  }

  function resetAllDefaults() {
    maxZoom = DEFAULT_APP_SETTINGS.map_max_zoom;
    photoMaxPx = DEFAULT_APP_SETTINGS.photo_max_px;
    photoQuality = DEFAULT_APP_SETTINGS.photo_quality;
    markEdited();
    paintForm();
  }

  function paintSystemCard() {
    fill(
      systemSlot,
      h(
        "section",
        { class: "card admin-section-card admin-compact-list" },
        h(
          "div",
          { class: "admin-row" },
          h(
            "div",
            { class: "admin-row-info" },
            icon("key", 20),
            h("span", { class: "admin-row-label" }, "Outside-home password"),
            h("span", { class: "admin-chip" }, passwordStatusText(authStatus)),
          ),
          button("Edit outside-home password", {
            iconName: "edit",
            iconOnly: true,
            onclick: () =>
              openPasswordDialog(authStatus, async () => {
                authStatus = await api.auth.status().catch(() => authStatus);
                savedNote.textContent = "Outside-home password saved.";
                savedNote.hidden = false;
                paintSystemCard();
              }),
          }),
        ),
        h(
          "div",
          { class: "admin-row" },
          h(
            "div",
            { class: "admin-row-info" },
            icon("box", 20),
            h("span", { class: "admin-row-label" }, "Backup"),
            h("span", { class: "admin-chip" }, "DB + photos"),
          ),
          button("Save a backup copy", {
            href: api.backupUrl(),
            iconName: "download",
            iconOnly: true,
          }),
        ),
        h(
          "div",
          { class: "admin-row" },
          h(
            "div",
            { class: "admin-row-info" },
            icon("qr", 20),
            h("span", { class: "admin-row-label" }, "Print labels"),
            h("span", { class: "admin-chip" }, "Rooms & places"),
          ),
          button("Print labels", {
            href: "labels.html",
            iconName: "qr",
            iconOnly: true,
          }),
        ),
        paintAddHomeRow(),
      ),
    );
  }

  function paintAddHomeRow() {
    const nameInput = h("input", {
      type: "text",
      placeholder: "For example: Beach house",
      autocomplete: "off",
      maxlength: "80",
      "aria-label": "New home name",
    });
    const homeErr = errorBox();
    return h(
      "div",
      { class: "admin-row admin-row-stack" },
      h(
        "div",
        { class: "admin-row-info" },
        icon("door", 20),
        h("span", { class: "admin-row-label" }, "Add new home"),
      ),
      h(
        "form",
        {
          class: "admin-inline-form",
          onsubmit: (e) =>
            submitWith(e, homeErr, async () => {
              if (!nameInput.value.trim()) throw new Error("Please type a name for the home.");
              await api.homes.create({ name: nameInput.value.trim() });
              await loadHomes({ force: true });
              nameInput.value = "";
              savedNote.textContent = "New home added. Use the home switcher at the top of any page.";
              savedNote.hidden = false;
            }),
        },
        field("Home name", nameInput),
        homeErr,
        button("Add home", { type: "submit", primary: true, iconName: "plus" }),
      ),
    );
  }

  function paintForm() {
    const zoomPresetKey = ZOOM_PRESETS.some((p) => Number(p.key) === maxZoom) ? String(maxZoom) : "";
    const pxPresetKey = PHOTO_PX_PRESETS.some((p) => Number(p.key) === photoMaxPx) ? String(photoMaxPx) : "";
    const qualityPresetKey = PHOTO_QUALITY_PRESETS.some((p) => Number(p.key) === photoQuality) ? String(photoQuality) : "";

    const decZoomBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Lower maximum zoom",
        title: "Lower maximum zoom",
        onclick: () => setMaxZoom(maxZoom - ZOOM_STEP),
      },
      icon("minus", 20),
    );
    decZoomBtn.disabled = maxZoom <= MIN_MAX_ZOOM;

    const incZoomBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Raise maximum zoom",
        title: "Raise maximum zoom",
        onclick: () => setMaxZoom(maxZoom + ZOOM_STEP),
      },
      icon("plus", 20),
    );
    incZoomBtn.disabled = maxZoom >= MAX_MAX_ZOOM;

    const decPxBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Lower photo size",
        title: "Lower photo size",
        onclick: () => setPhotoMaxPx(photoMaxPx - PHOTO_PX_STEP),
      },
      icon("minus", 20),
    );
    decPxBtn.disabled = photoMaxPx <= MIN_PHOTO_PX;

    const incPxBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Raise photo size",
        title: "Raise photo size",
        onclick: () => setPhotoMaxPx(photoMaxPx + PHOTO_PX_STEP),
      },
      icon("plus", 20),
    );
    incPxBtn.disabled = photoMaxPx >= MAX_PHOTO_PX;

    const decQualityBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Lower photo quality",
        title: "Lower photo quality",
        onclick: () => setPhotoQuality(photoQuality - PHOTO_QUALITY_STEP),
      },
      icon("minus", 20),
    );
    decQualityBtn.disabled = photoQuality <= MIN_PHOTO_QUALITY;

    const incQualityBtn = h(
      "button",
      {
        type: "button",
        class: "btn small btn-icon",
        "aria-label": "Raise photo quality",
        title: "Raise photo quality",
        onclick: () => setPhotoQuality(photoQuality + PHOTO_QUALITY_STEP),
      },
      icon("plus", 20),
    );
    incQualityBtn.disabled = photoQuality >= MAX_PHOTO_QUALITY;

    const allAtDefaults =
      maxZoom === DEFAULT_APP_SETTINGS.map_max_zoom &&
      photoMaxPx === DEFAULT_APP_SETTINGS.photo_max_px &&
      photoQuality === DEFAULT_APP_SETTINGS.photo_quality;

    const resetBtn = button("Reset to defaults", {
      iconName: "rotateLeft",
      iconOnly: true,
      onclick: resetAllDefaults,
    });
    resetBtn.disabled = allAtDefaults;

    const zoomDisplay = maxZoom <= 1 ? "Off" : `${Math.round(maxZoom * 100)}%`;

    fill(
      formSlot,
      h(
        "form",
        {
          class: "admin-form",
          onsubmit: (ev) =>
            submitWith(ev, err, async () => {
              const updated = await api.settings.update({
                map_max_zoom: maxZoom,
                photo_max_px: photoMaxPx,
                photo_quality: photoQuality,
              });
              maxZoom = clampMaxZoom(updated.map_max_zoom);
              photoMaxPx = clampPhotoPx(updated.photo_max_px);
              photoQuality = clampPhotoQuality(updated.photo_quality);
              const zoomTxt = maxZoom <= 1 ? "Off" : `${Math.round(maxZoom * 100)}%`;
              savedNote.textContent = `Saved · Zoom ${zoomTxt} · Photos ${photoMaxPx} px @ ${photoQuality}%`;
              savedNote.hidden = false;
              paintForm();
            }),
        },
        h(
          "div",
          { class: "admin-settings-head" },
          h("span", { class: "admin-settings-title" }, "Server settings"),
          h(
            "div",
            { class: "admin-toolbar" },
            resetBtn,
            button("Save settings", { type: "submit", primary: true, iconName: "save", iconOnly: true }),
          ),
        ),
        err,
        h(
          "section",
          { class: "card admin-section-card" },
          h(
            "div",
            { class: "admin-card-bar" },
            h("div", { class: "admin-card-bar-left" }, icon("map", 20), h("h2", { class: "admin-card-title" }, "Map max zoom")),
            h("span", { class: "admin-chip" }, zoomDisplay),
          ),
          pillGroup(ZOOM_PRESETS, zoomPresetKey, (key) => setMaxZoom(Number(key))),
          h(
            "div",
            { class: "stepper admin-zoom-stepper" },
            decZoomBtn,
            h("span", { class: "value admin-zoom-readout", "aria-live": "polite" }, zoomDisplay),
            incZoomBtn,
          ),
        ),
        h(
          "section",
          { class: "card admin-section-card" },
          h(
            "div",
            { class: "admin-card-bar" },
            h("div", { class: "admin-card-bar-left" }, icon("camera", 20), h("h2", { class: "admin-card-title" }, "Photo uploads")),
            h("span", { class: "admin-chip" }, estimatePhotoKb(photoMaxPx, photoQuality)),
          ),
          h(
            "div",
            { class: "admin-subfield" },
            h("div", { class: "admin-sublabel" }, "Max size (px)"),
            pillGroup(PHOTO_PX_PRESETS, pxPresetKey, (key) => setPhotoMaxPx(Number(key))),
            h(
              "div",
              { class: "stepper admin-zoom-stepper" },
              decPxBtn,
              h("span", { class: "value admin-zoom-readout", "aria-live": "polite" }, `${photoMaxPx} px`),
              incPxBtn,
            ),
          ),
          h(
            "div",
            { class: "admin-subfield" },
            h("div", { class: "admin-sublabel" }, "JPEG quality"),
            pillGroup(PHOTO_QUALITY_PRESETS, qualityPresetKey, (key) => setPhotoQuality(Number(key))),
            h(
              "div",
              { class: "stepper admin-zoom-stepper" },
              decQualityBtn,
              h("span", { class: "value admin-zoom-readout", "aria-live": "polite" }, `${photoQuality}%`),
              incQualityBtn,
            ),
          ),
        ),
      ),
    );
  }

  paintSystemCard();
  paintForm();

  fill(main, savedNote, systemSlot, formSlot);
}

load();
