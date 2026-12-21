// Shared pieces for 3D models: a thumbnail drawn from the sprite sheet, and the "Choose a 3D look" dialog.
// (No WebGL here: the sprite sheet is an ordinary picture, so the map and these lists stay light.)
import { api, mediaUrl } from "./api.js?v=22";
import { button, errorBox, fill, h, icon } from "./ui.js?v=22";

export const fmtMb = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// A square picture of the model (the same angle the map starts at), contained inside `size` pixels.
export function modelThumb(model, size = 96) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const canvas = h("canvas", {
    class: "model-thumb",
    width: Math.round(size * dpr),
    height: Math.round(size * dpr),
    role: "img",
    "aria-label": model.name,
  });
  canvas.style.width = `${size / 16}rem`;
  canvas.style.height = `${size / 16}rem`;
  const meta = model.meta;
  const img = new Image();
  img.onload = () => {
    const frame = Math.round(45 / (360 / meta.frames)) % meta.frames;
    const sx = (frame % meta.cols) * meta.frame_w;
    const sy = Math.floor(frame / meta.cols) * meta.frame_h;
    const ctx = canvas.getContext("2d");
    const scale = Math.min(canvas.width / meta.frame_w, canvas.height / meta.frame_h);
    const w = meta.frame_w * scale;
    const hgt = meta.frame_h * scale;
    ctx.drawImage(img, sx, sy, meta.frame_w, meta.frame_h, (canvas.width - w) / 2, (canvas.height - hgt) / 2, w, hgt);
  };
  img.src = mediaUrl(model.sprite_url);
  return canvas;
}

const SHARE_TEXT = {
  private: null,
  pending: "Waiting for approval",
  public: "Shared with everyone",
  rejected: "Not accepted",
};

export function shareChip(status) {
  const text = SHARE_TEXT[status];
  return text ? h("span", { class: `user-tag share-${status}` }, text) : null;
}

// Opens a dialog to choose the 3D look of one place. `place` = { id, name, model }.
// Calls onChanged(updatedPlaceDetail) after a change. Uses .auth-modal (never `.sheet`).
export function openModelPicker(place, onChanged = () => {}) {
  const previous = document.activeElement;
  const err = errorBox();
  const body = h("div", {}, h("div", { class: "loading-state", role: "status" }, h("span", { class: "loading-spinner", "aria-hidden": "true" }), h("span", {}, "Loading…")));
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };

  const choose = async (payload) => {
    err.hidden = true;
    try {
      const updated = await api.locations.setModel(place.id, payload);
      close();
      onChanged(updated);
    } catch (ex) {
      err.show(ex.message);
    }
  };

  const currentKey = place.model ? `${place.model.kind}:${place.model.id}` : "none";
  const pickTile = (key, label, thumbEl, payload, sub = null) =>
    h(
      "button",
      {
        type: "button",
        class: "model-tile" + (key === currentKey ? " selected" : ""),
        "aria-pressed": String(key === currentKey),
        onclick: () => choose(payload),
      },
      thumbEl,
      h("span", { class: "model-tile-name" }, label),
      sub ? h("span", { class: "muted small" }, sub) : null,
      key === currentKey ? h("span", { class: "user-tag admin" }, "In use") : null,
    );

  const plainTile = pickTile("none", "Plain box shape", h("div", { class: "model-thumb plain" }, icon("box", 40)), {}, "No 3D model");

  (async () => {
    try {
      const [mine, library] = await Promise.all([api.models.list(), api.library.list()]);
      fill(
        body,
        h("div", { class: "model-grid" }, plainTile),
        h("h3", {}, "My models"),
        mine.length
          ? h("div", { class: "model-grid" }, mine.map((m) => pickTile(`private:${m.id}`, m.name, modelThumb(m, 88), { model_id: m.id })))
          : h("p", { class: "muted" }, "You have not added a 3D model yet."),
        h("h3", {}, "Library (for everyone)"),
        library.length
          ? h("div", { class: "model-grid" }, library.map((m) => pickTile(`public:${m.id}`, m.name, modelThumb(m, 88), { public_model_id: m.id }, m.category)))
          : h("p", { class: "muted" }, "The library is empty for now."),
        h("div", { class: "actions" }, button("Add my own 3D model", { href: `model-new.html?next=${encodeURIComponent(location.pathname.split("/").pop() + location.search)}`, iconName: "plus" })),
      );
    } catch (ex) {
      fill(body, h("p", { class: "notice error" }, ex.message));
    }
  })();

  const dialog = h(
    "div",
    { class: "auth-modal model-picker", role: "dialog", "aria-modal": "true", "aria-labelledby": "model-picker-title" },
    h("h2", { id: "model-picker-title" }, `3D look for ${place.name}`),
    h("p", { class: "muted" }, "Choose how this place looks on the map."),
    err,
    body,
    h("div", { class: "actions" }, button("Close", { onclick: close })),
  );
  const overlay = h("div", { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) close(); } }, dialog);
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
}

// A small dialog that asks for one line of text (rename, reason ...). Resolves the text, or null if cancelled.
export function askText({ title, label, value = "", confirmLabel = "Save", maxLength = 80, required = true, help = null }) {
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const err = errorBox();
    const input = h("input", { type: "text", id: "ask-text", maxlength: String(maxLength), value, autocomplete: "off" });
    const finish = (answer) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (previous && previous.focus) previous.focus();
      resolve(answer);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); finish(null); }
    };
    const form = h(
      "form",
      {
        class: "auth-modal",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "ask-title",
        onsubmit: (e) => {
          e.preventDefault();
          const text = input.value.trim();
          if (required && !text) return err.show("Please type something first.");
          finish(text);
        },
      },
      h("h2", { id: "ask-title" }, title),
      err,
      h("div", { class: "field" }, h("label", { for: "ask-text" }, label), input, help ? h("div", { class: "help" }, help) : null),
      h("div", { class: "actions" }, button(confirmLabel, { type: "submit", primary: true, iconName: "save" }), button("Cancel", { onclick: () => finish(null) })),
    );
    const overlay = h("div", { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) finish(null); } }, form);
    document.addEventListener("keydown", onKey, true);
    document.body.append(overlay);
    input.focus();
    input.select();
  });
}
