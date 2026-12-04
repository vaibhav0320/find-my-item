// Reusable in-page QR scanner (camera + vendored jsQR). Also reused by bulk add/move later.
//
// Browsers only allow the camera on HTTPS or on http://localhost. On a phone using
// http://<laptop-ip>:8080 the camera is blocked, so callers must offer a non-camera way too.
// The servers can run in HTTPS mode (scripts/run_*.sh --https), which is what phones need.
import { button, h } from "./ui.js?v=14";

// The plain-HTTP "set up this phone" page served next to the secure site (scripts/serve_frontend.py).
const SETUP_PORT = window.FMI_SETUP_PORT || 8081;

// Where to go to get a camera-friendly page, or null when this page already is one.
export function secureAddress() {
  if (window.isSecureContext) return null;
  const host = location.hostname;
  const port = location.port ? `:${location.port}` : "";
  return {
    open: `https://${host}${port}${location.pathname}${location.search}`,
    setup: `http://${host}:${SETUP_PORT}/`,
  };
}

// Two big buttons that fix a blocked camera: the secure version of this page, and the one-time phone setup.
export function secureButtons() {
  const where = secureAddress();
  if (!where) return null;
  return h(
    "div",
    { class: "actions" },
    button("Open the secure version of this page", { href: where.open, primary: true, iconName: "scan" }),
    button("First time on this phone? Set it up", { href: where.setup, iconName: "qr" }),
  );
}

// Returns a plain-words reason the camera cannot be used here, or null when it can.
export function cameraProblem() {
  if (!window.isSecureContext) {
    return "The camera needs the secure version of this page. Use the buttons below, or scan the label with the phone's normal camera app, or pick the place from the list.";
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return "This browser cannot use the camera. Please pick the place below.";
  }
  return null;
}

// A label's QR holds /l/<code> (for example /l/BED-1.1); older printed labels may hold a full URL
// (http://<ip>:8000/l/<code> or token) or just the bare code.
export function parsePlaceToken(text) {
  const raw = (text || "").trim();
  if (!raw) return null;
  const direct = raw.match(/^\/l\/([A-Za-z0-9.-]+)\/?$/);
  if (direct) return direct[1];
  try {
    const match = new URL(raw).pathname.match(/^\/l\/([A-Za-z0-9.-]+)\/?$/);
    if (match) return match[1];
  } catch {
    // Not a full URL; fall through to check if it is a bare label code.
  }
  return looksLikeCode(raw) ? raw : null;
}

// True when a scanned value is a label code such as BED-1.1 (so the place can be re-created),
// false for an old random token (which cannot be rebuilt).
export const looksLikeCode = (text) => /^[A-Za-z]{1,6}[1-9]?\d*(-[LWlw]?[1-9]\d*(\.[1-9]\d*)*)?$/.test(text) && !/^[0-9a-f]{12}$/.test(text);

// Big button that opens the "bring this place back" page for a label whose place is not in the app.
export const restoreButton = (code) =>
  button(`Bring ${code.toUpperCase()} back`, { href: `restore.html?code=${encodeURIComponent(code.toUpperCase())}`, primary: true, iconName: "plus" });

let jsQrLoading = null;
function loadJsQr() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  jsQrLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("../vendor/jsQR.js", import.meta.url).href;
    script.onload = () => resolve(window.jsQR);
    script.onerror = () => reject(new Error("The scanner could not be loaded."));
    document.head.append(script);
  });
  return jsQrLoading;
}

function explainCameraError(err) {
  if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
    return "The camera is switched off for this page. Please allow the camera in the browser, then try again.";
  }
  if (err && (err.name === "NotFoundError" || err.name === "OverconstrainedError")) {
    return "No camera was found on this device.";
  }
  return "The camera could not be started. Please pick the place below.";
}

/**
 * createScanner({ onCode, onStateChange }) -> { element, start(), stop(), running }
 * onCode(text) is called for each newly decoded QR text (same text is ignored for 2 seconds).
 * Throws from start() with a plain-words Error message.
 */
export function createScanner({ onCode, onStateChange = () => {} }) {
  const video = h("video", { class: "scanner-video", playsinline: "", muted: "", "aria-label": "Camera view" });
  video.muted = true;
  const frame = h("div", { class: "scanner-frame", "aria-hidden": "true" });
  const element = h("div", { class: "scanner", hidden: true }, video, frame);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  let stream = null;
  let timer = null;
  let lastText = "";
  let lastAt = 0;
  const scanner = { element, running: false };

  function tick() {
    if (!scanner.running) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const hit = window.jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
      if (hit && hit.data) {
        const now = Date.now();
        if (hit.data !== lastText || now - lastAt > 2000) {
          lastText = hit.data;
          lastAt = now;
          onCode(hit.data);
        }
      }
    }
    timer = setTimeout(tick, 150);
  }

  scanner.start = async () => {
    const problem = cameraProblem();
    if (problem) throw new Error(problem);
    await loadJsQr();
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
    } catch (err) {
      throw new Error(explainCameraError(err));
    }
    video.srcObject = stream;
    await video.play();
    element.hidden = false;
    scanner.running = true;
    onStateChange(true);
    tick();
  };

  scanner.stop = () => {
    scanner.running = false;
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    element.hidden = true;
    onStateChange(false);
  };

  window.addEventListener("pagehide", scanner.stop);
  return scanner;
}
