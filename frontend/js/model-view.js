// Look at a 3D model all around. Opened from "My models", the library, a place, or the administration page.
//   model-view.html?place=<id>                   (the model a place uses)
//   model-view.html?kind=private|public&id=<id>  (my models / the library)
//   model-view.html?kind=admin-private|admin-public&id=<id>  (administrators)
import { api, fetchBinary } from "./api.js?v=19";
import { button, fill, h, mountShell, params, showError } from "./ui.js?v=19";

const SAFE_BACK = /^[a-z0-9-]+\.html(\?[A-Za-z0-9=&%._-]*)?$/i;
const FILE_PATHS = {
  private: (id) => `/api/models/${id}/file`,
  public: (id) => `/api/library/${id}/file`,
  "admin-private": (id) => `/api/admin/models/private/${id}/file`,
  "admin-public": (id) => `/api/admin/models/public/${id}/file`,
};
const defaultBack = { "admin-private": "admin-models.html", "admin-public": "admin-models.html", public: "models.html", private: "models.html" };

let viewer = null;

async function start() {
  const placeId = Number(params.get("place"));
  const kind = params.get("kind") || "private";
  const modelId = Number(params.get("id"));
  const requestedBack = params.get("back") || "";
  const back = SAFE_BACK.test(requestedBack)
    ? requestedBack
    : placeId
      ? `location.html?id=${placeId}`
      : defaultBack[kind] || "models.html";
  const { main } = mountShell({ title: "3D model", backHref: back, activeTab: "home", homeSwitcher: false });
  try {
    let title = (params.get("name") || "").slice(0, 80);
    let path;
    if (placeId) {
      const place = await api.locations.get(placeId);
      if (!place.model) throw new Error("This place does not use a 3D model.");
      path = place.model.file_url;
      title = place.model.name;
    } else if (FILE_PATHS[kind] && Number.isInteger(modelId) && modelId > 0) {
      path = FILE_PATHS[kind](modelId);
    } else {
      throw new Error("We could not tell which model to show.");
    }
    document.querySelector("h1").textContent = title || "3D model";
    const stage = h("div", { class: "model-viewer" });
    fill(
      main,
      h(
        "section",
        { class: "card" },
        h("div", { class: "loading-state", role: "status" }, h("span", { class: "loading-spinner", "aria-hidden": "true" }), h("span", {}, "Opening the model…")),
      ),
    );
    const [engine, buffer] = await Promise.all([import("./model3d.js?v=19"), fetchBinary(path)]);
    const model = await engine.loadGlb(buffer);
    fill(
      main,
      h(
        "section",
        { class: "card" },
        h("p", { class: "muted" }, "Drag to look around. Pinch or scroll to zoom."),
        stage,
        h("div", { class: "actions" }, button("Look from the front", { iconName: "eye", onclick: () => viewer.showFront() }), button("Back", { href: back, iconName: "back" })),
      ),
    );
    viewer = await engine.createViewer(stage, { autoRotate: true });
    viewer.setModel(model);
  } catch (ex) {
    showError(main, ex, start);
  }
}

window.addEventListener("pagehide", () => viewer?.dispose());
start();
