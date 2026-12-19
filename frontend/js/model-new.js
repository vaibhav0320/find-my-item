// Add a 3D model: choose a .glb -> see it -> say which side is the front -> name it -> save.
// The browser makes the map pictures; the server only stores the files.
import { api, modelForm } from "./api.js?v=19";
import { button, errorBox, fill, h, icon, mountShell, params, showError } from "./ui.js?v=19";

const toLibrary = params.get("library") === "1"; // administrators adding straight to the public library
const SAFE_NEXT = /^[a-z0-9-]+\.html(\?[A-Za-z0-9=&%._-]*)?$/i;
const requested = params.get("next") || "";
const next = SAFE_NEXT.test(requested) ? requested : toLibrary ? "admin-models.html" : "models.html";
const MAX_MB = 25;
const BIG_TRIANGLES = 300_000;

const { main } = mountShell({
  title: toLibrary ? "Add to the library" : "Add a 3D model",
  backHref: next,
  activeTab: "home",
  homeSwitcher: false,
});

const err = errorBox();
let viewer = null;
let model = null;
let glbBuffer = null;

function stopViewer() {
  viewer?.dispose();
  viewer = null;
}
window.addEventListener("pagehide", stopViewer);

function cleanName(fileName) {
  return fileName.replace(/\.[^.]*$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function chooseStep() {
  const input = h("input", { type: "file", accept: ".glb,model/gltf-binary", hidden: true });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    input.value = "";
    if (file) await openFile(file);
  });
  fill(
    main,
    h(
      "section",
      { class: "card" },
      h("h2", {}, "Choose your 3D model"),
      h("p", {}, "Pick one .glb file from your phone or computer. Next you will see it and choose which side is the front."),
      err,
      h("div", { class: "actions" }, h("span", { class: "file-button" }, button("Choose a .glb file", { primary: true, iconName: "plus", onclick: () => input.click() }), input)),
      h("p", { class: "muted small" }, `The file must be one single .glb of up to ${MAX_MB} MB. Only add models you are allowed to use.`),
      toLibrary
        ? h("p", { class: "muted small" }, "This model goes straight into the library that every person on this server can use.")
        : h("p", { class: "muted small" }, "Only you can use this model unless you share it later. Administrators of this server can see the models you add."),
    ),
  );
}

async function openFile(file) {
  err.hidden = true;
  if (!/\.glb$/i.test(file.name)) return err.show("Please choose a file that ends in .glb.");
  if (file.size > MAX_MB * 1024 * 1024) return err.show(`That file is too big. Please choose one under ${MAX_MB} MB.`);
  fill(main, h("div", { class: "loading-state", role: "status" }, h("span", { class: "loading-spinner", "aria-hidden": "true" }), h("span", {}, "Opening your model…")));
  try {
    const engine = await import("./model3d.js?v=19");
    glbBuffer = await file.arrayBuffer();
    model = await engine.loadGlb(glbBuffer);
    await previewStep(engine, cleanName(file.name));
  } catch (ex) {
    stopViewer();
    chooseStep();
    err.show(ex.message || "We could not open this 3D model.");
  }
}

async function previewStep(engine, startName) {
  stopViewer();
  const stage = h("div", { class: "model-viewer" });
  const nameInput = h("input", { type: "text", id: "model-name", maxlength: "80", value: startName, autocomplete: "off" });
  const categoryInput = toLibrary ? h("input", { type: "text", id: "model-category", maxlength: "40", placeholder: "For example Sofas", autocomplete: "off" }) : null;
  const status = h("p", { class: "muted", role: "status", "aria-live": "polite" });
  const saveBtn = button("Save model", { primary: true, iconName: "save", type: "submit" });

  const turn = (delta) => {
    engine.setFront(model, model.front + delta);
    viewer.refit();
  };

  const form = h(
    "form",
    {
      class: "card",
      onsubmit: async (e) => {
        e.preventDefault();
        err.hidden = true;
        const name = nameInput.value.trim();
        if (!name) return err.show("Please give the model a name.");
        saveBtn.disabled = true;
        try {
          status.textContent = "Making the picture for your map…";
          const { canvas, meta } = await engine.makeSprites(model, {
            onProgress: (p) => { status.textContent = `Making the picture for your map… ${Math.round(p * 100)}%`; },
          });
          const sprite = await engine.canvasToPng(canvas);
          status.textContent = "Saving…";
          const payload = {
            name,
            meta,
            sprite,
            glb: new Blob([glbBuffer], { type: "model/gltf-binary" }),
            category: categoryInput ? categoryInput.value.trim() : "",
          };
          await (toLibrary ? api.admin.models.upload(modelForm(payload)) : api.models.add(modelForm(payload)));
          stopViewer();
          location.href = next;
        } catch (ex) {
          saveBtn.disabled = false;
          status.textContent = "";
          viewer?.setModel(model); // making the pictures borrowed the model: put it back in the preview
          err.show(ex.message || "We could not save this model.");
        }
      },
    },
    h("h2", {}, "Which side is the front?"),
    h("p", {}, "Drag the model to look around. Then turn it until the front (for a sofa: where you sit) faces you."),
    stage,
    h(
      "div",
      { class: "actions" },
      button("Turn left", { iconName: "rotateLeft", onclick: () => turn(-90) }),
      button("Turn right", { iconName: "rotateRight", onclick: () => turn(90) }),
      button("Look from the front", { iconName: "eye", onclick: () => viewer.showFront() }),
    ),
    model.tris > BIG_TRIANGLES
      ? h("p", { class: "notice" }, "This model is very detailed. It may be slow on a phone, but it will still work.")
      : null,
    err,
    h("div", { class: "field" }, h("label", { for: "model-name" }, "Name"), nameInput),
    categoryInput ? h("div", { class: "field" }, h("label", { for: "model-category" }, "Group (optional)"), categoryInput) : null,
    h("div", { class: "actions" }, saveBtn, button("Choose another file", { onclick: () => { stopViewer(); chooseStep(); } })),
    status,
  );
  fill(main, form);
  viewer = await engine.createViewer(stage);
  viewer.setModel(model);
}

chooseStep();
