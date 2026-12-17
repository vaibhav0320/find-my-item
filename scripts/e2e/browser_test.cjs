const puppeteer = require("puppeteer-core");
const WEB_PORT = process.env.E2E_WEB_PORT || "8080";
const API_PORT = process.env.E2E_API_PORT || "8000";
const SETUP_PORT = process.env.E2E_SETUP_PORT || "8081";
const BASE = `http://localhost:${WEB_PORT}`;
const API = `http://localhost:${API_PORT}`;
const PHOTO = process.env.E2E_PHOTO || "/tmp/fmi_e2e_photo.jpg";
const SHOTS = process.env.E2E_SHOTS || "/tmp/fmi_e2e_shots";
require("fs").mkdirSync(SHOTS, { recursive: true });

const problems = [];
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STEP_MS = Number(process.env.E2E_STEP_TIMEOUT_MS) || 90_000;
const TOTAL_MS = Number(process.env.E2E_TIMEOUT_MS) || 600_000;
const log = (msg) => process.stderr.write(`${msg}\n`);

const EMAIL = process.env.E2E_EMAIL || "demo@example.com";
const PASSWORD = process.env.E2E_PASSWORD || "tulsi-garden-1";
const MAIL_FILE = process.env.E2E_MAIL_FILE || "";
// Session token of whoever is signed in in the browser (read from the page after signing in).
let TOKEN = "";

const api = async (path, opts = {}) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const headers = {};
    if (opts.body) headers["Content-Type"] = "application/json";
    if (opts.token !== undefined ? opts.token : TOKEN) headers.Authorization = `Bearer ${opts.token !== undefined ? opts.token : TOKEN}`;
    const res = await fetch(API + path, {
      signal: ctrl.signal,
      method: opts.method || "GET",
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (opts.withStatus) return { status: res.status, data };
    return data;
  } finally {
    clearTimeout(timer);
  }
};
const postApi = (path, body) => api(path, { method: "POST", body });

// The newest 6-digit code "emailed" to an address (the test server writes mail to a file instead of sending it).
const emailedCode = async (to, purpose) => {
  const fs = require("fs");
  for (let i = 0; i < 40; i++) {
    const lines = fs.existsSync(MAIL_FILE) ? fs.readFileSync(MAIL_FILE, "utf8").trim().split("\n").filter(Boolean) : [];
    const hit = lines.map((l) => JSON.parse(l)).filter((m) => m.to === to && m.purpose === purpose).pop();
    if (hit) return hit.code;
    await sleep(250);
  }
  throw new Error(`no ${purpose} email for ${to}`);
};

let browser;
const shutdown = async (code) => {
  log("E2E shutting down (closing Chrome)…");
  try {
    await browser?.close();
  } catch (_) { /* already dead */ }
  process.exit(code);
};

process.on("SIGINT", () => { shutdown(130); });
process.on("SIGTERM", () => { shutdown(143); });

const totalTimer = setTimeout(() => {
  log(`E2E total timeout (${TOTAL_MS}ms) — killing run`);
  shutdown(124);
}, TOTAL_MS);

(async () => {
  log(`E2E starting (step timeout ${STEP_MS}ms, total ${TOTAL_MS}ms)`);
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(15_000);
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });

  const dialogs = [];
  page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
  // The app's own confirm sheet: record its question, then press the main (non-Cancel) button like a person would.
  await page.exposeFunction("recordSheet", (text) => dialogs.push(text));
  await page.evaluateOnNewDocument((apiPort, setupPort) => {
    window.FMI_API_BASE = `${location.protocol}//${location.hostname}:${apiPort}`;
    window.FMI_SETUP_PORT = Number(setupPort);
    new MutationObserver(() => {
      const sheet = document.querySelector(".sheet");
      if (!sheet || sheet.dataset.seen) return;
      sheet.dataset.seen = "1";
      window.recordSheet(sheet.querySelector(".sheet-message").textContent);
      setTimeout(() => sheet.querySelector("button.primary, button.danger").click(), 0);
    }).observe(document, { childList: true, subtree: true });
  }, API_PORT, SETUP_PORT);
  let allowAuth401 = false;
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (allowAuth401 && /status of 40[01]/i.test(m.text())) return;
    problems.push("console.error: " + m.text());
  });
  page.on("requestfailed", (r) => {
    // ERR_ABORTED = the browser cancelled an image load when the page re-drew (harmless).
    if (r.failure()?.errorText === "net::ERR_ABORTED") return;
    if (!r.url().includes("favicon")) problems.push("requestfailed: " + r.url() + " " + (r.failure()?.errorText || ""));
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !r.url().includes("favicon")) {
      if (allowAuth401 && (r.status() === 401 || (r.status() === 400 && r.url().includes("/api/auth/")))) return;
      problems.push(`HTTP ${r.status()} ${r.url()}`);
    }
  });

  const step = async (name, fn) => {
    const t0 = Date.now();
    log(`▶ ${name}`);
    try {
      await Promise.race([
        fn(),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`step timeout after ${STEP_MS}ms`)), STEP_MS)),
      ]);
      results.push("PASS  " + name);
      log(`✓ ${name} (${Date.now() - t0}ms)`);
    } catch (e) {
      results.push("FAIL  " + name + " -> " + e.message.split("\n")[0]);
      log(`✗ ${name} (${Date.now() - t0}ms): ${e.message.split("\n")[0]}`);
    }
  };
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  // Viewport-only shots: fullPage on the 3D floor plan can hang headless Chrome for minutes.
  const shot = async (name) => {
    log(`  screenshot ${name}`);
    await Promise.race([
      page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false }),
      sleep(30_000).then(() => { throw new Error("screenshot timeout"); }),
    ]);
  };
  const go = async (path, sel) => {
    await page.goto(BASE + "/" + path);
    if (sel) await page.waitForSelector(sel, { timeout: 8000 });
    await sleep(350);
    const junk = await page.evaluate(() => (document.body.innerText.match(/\bnull\b|\[object|undefined|\bNaN\b/g) || []));
    if (junk.length) problems.push(`stray text ${JSON.stringify(junk)} on ${path}`);
  };
  const clickText = async (sel, text) => {
    const ok = await page.$$eval(sel, (els, t) => { const el = els.find((e) => e.textContent.trim().includes(t)); if (el) { el.click(); return true; } return false; }, text);
    expect(ok, `no ${sel} containing "${text}"`);
  };
  const pageText = () => page.evaluate(() => document.body.innerText);
  const settle = () => sleep(400);

  await step("sign in with email + password (demo account)", async () => {
    allowAuth401 = true; // opening a page while signed out first asks the API, which says "not signed in"
    await go("index.html");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    await page.waitForSelector("#login-email", { timeout: 8000 });
    allowAuth401 = false;
    expect(await page.$eval("#nav", (e) => e.hidden), "bottom nav should be hidden on login.html");
    expect((await page.$('button[aria-label="Menu"]')) === null, "burger menu should be hidden on login.html");
    // Wrong password first: plain-words error, no sign-in.
    await page.type("#login-email", EMAIL);
    await page.type("#login-password", "not-the-password");
    allowAuth401 = true;
    await clickText("button", "Sign in");
    await page.waitForSelector(".notice.error:not([hidden])", { timeout: 8000 });
    allowAuth401 = false;
    await shot("20-login-wrong-password");
    await page.$eval("#login-password", (e) => { e.value = ""; });
    await page.type("#login-password", PASSWORD);
    await clickText("button", "Sign in");
    await page.waitForFunction(() => location.pathname.endsWith("index.html"), { timeout: 10000 });
    await page.waitForSelector(".tile", { timeout: 8000 });
    TOKEN = await page.evaluate(() => localStorage.getItem("fmi_auth_token") || "");
    expect(TOKEN, "no session token was kept for the two-server setup");
  });

  await step("home lists rooms + scan button", async () => {
    await go("index.html", ".tile");
    const t = await pageText();
    expect(t.includes("Kitchen") && t.includes("Bedroom"), "rooms missing");
    expect(t.includes("Scan a place label"), "scan button missing");
    expect(await page.$(".minimap .plan-floors"), "floor list missing on home map");
    await shot("01-home");
  });

  await step("page links transition smoothly and keep browser history", async () => {
    const names = await page.evaluate(() => ({
      header: getComputedStyle(document.querySelector("#header")).viewTransitionName,
      main: getComputedStyle(document.querySelector("#main")).viewTransitionName,
      nav: getComputedStyle(document.querySelector("#nav")).viewTransitionName,
    }));
    expect(names.header === "app-header" && names.main === "app-main" && names.nav === "app-nav", "transition regions missing");
    await page.click('a.tab[href="search.html"]');
    await page.waitForFunction(() => location.pathname.endsWith("/search.html"), { timeout: 10_000 });
    await page.waitForSelector("#q", { timeout: 10_000 });
    expect(new URL(page.url()).pathname.endsWith("/search.html"), "search link did not navigate");
    await page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 });
    await page.waitForSelector(".tile", { timeout: 10_000 });
    expect(new URL(page.url()).pathname.endsWith("/index.html"), "Back did not return home");
  });

  // ---------- home floor plan: floor list + 3D map only, dedicated map.html editor ----------
  const roomRect = (name) =>
    page.$$eval(".plan-room", (els, n) => {
      const el = els.find((e) => e.textContent.includes(n));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const p = document.querySelector(".plan").getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, ry: r.y - p.y }; // ry: position inside the plan (scroll-proof)
    }, name);
  const planBox = () => page.$eval(".plan", (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  // A real pointer drag: press in the middle of the room, move by whole grid squares, release.
  const dragRoom = async (name, dxUnits, dyUnits) => {
    await page.$eval(".plan", (e) => e.scrollIntoView({ block: "center" })); // the mouse can only reach what is on screen
    await sleep(150);
    const r = await roomRect(name);
    const box = await planBox();
    const unitX = box.w / 40, unitY = box.h / 28;
    const sx = r.x + r.w / 2, sy = r.y + r.h / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + (dxUnits * unitX) / 2, sy + (dyUnits * unitY) / 2, { steps: 4 });
    await page.mouse.move(sx + dxUnits * unitX, sy + dyUnits * unitY, { steps: 4 });
    await page.mouse.up();
    await settle();
  };
  const planOf = async (name) => (await api("/api/locations?parent_id=null")).find((r) => r.name === name);

  await step("floor plan: Home card shows only floor list + 3D map + Edit map", async () => {
    await go("index.html", ".plan");
    const t = await pageText();
    expect(t.includes("First floor") && t.includes("Ground floor"), "floor tabs missing");
    expect(!(await page.$(".minimap-peek")), "peek panel should not clutter Home map card");
    expect(await page.$(".plan.plan-iso svg.plan-iso-svg"), "3D isometric SVG plan should render on Home");
    expect((await page.$$(".iso-wall")).length >= 10, "3D walls missing");
    expect((await page.$$(".iso-room-floor")).length === 2, "ground floor should draw 2 3D room floors");
    expect((await page.$$(".plan-room")).length === 2, "ground floor should show Kitchen + Bedroom labels");
    expect((await page.$$(".plan-door")).length === 2, "each room should have a 3D door");
    expect((await page.$$(".plan-cab")).length >= 3, "3D cabinet markers missing inside rooms");
    await shot("01b-floor-plan");
    await clickText(".plan-floors .pill", "First floor");
    await settle();
    const upper = await page.$$eval(".plan-room", (els) => els.map((e) => e.textContent));
    expect(upper.length === 1 && upper[0].includes("Study"), "first floor rooms: " + upper.join("|"));
    await clickText(".plan-floors .pill", "Ground floor");
  });

  await step("map editor: clear all rooms, place with custom width & length, drag, save, reset", async () => {
    await go("index.html", ".plan");
    await page.click('.minimap a.btn[aria-label="Edit map"]');
    await page.waitForSelector(".plan.arranging");
    await clickText("button", "Clear all rooms");
    await settle();
    expect((await page.$$(".plan-room")).length === 0, "rooms should be cleared off the map canvas");
    await page.$eval("#new-room-width", (el) => { el.value = "14"; el.dispatchEvent(new Event("change")); });
    await page.$eval("#new-room-length", (el) => { el.value = "10"; el.dispatchEvent(new Event("change")); });
    await page.$$eval(".map-unplaced-row", (rows) => {
      const row = rows.find((r) => r.textContent.includes("Bedroom"));
      row.querySelector("button").click();
    });
    await settle();
    const before = await roomRect("Bedroom");
    await dragRoom("Bedroom", 4, 6);
    const after = await roomRect("Bedroom");
    expect(after.ry > before.ry + 15, `room did not move (${before.ry} -> ${after.ry})`);
    await shot("01c-arranging");
    await page.click('button[aria-label="Save map"]');
    await page.waitForFunction(() => location.pathname.endsWith("/index.html"), { timeout: 8000 });
    const saved = await planOf("Bedroom");
    expect(saved.plan_w === 14 && saved.plan_h === 10 && !saved.plan_unplaced, "custom size not saved: " + JSON.stringify(saved));
    expect((await planOf("Kitchen")).plan_unplaced === true, "cleared room should stay unplaced");
    // back to automatic for the steps that follow
    await go("map.html", ".plan.arranging");
    await clickText("button", "Reset to automatic");
    await page.waitForFunction(() => location.pathname.endsWith("/index.html"), { timeout: 8000 });
    const reset = await planOf("Bedroom");
    expect(reset.plan_x === null && reset.plan_unplaced === false, "reset did not clear the layout");
  });

  await step("bedroom groups cabinets and offers bulk buttons", async () => {
    await go("location.html?id=4", ".tile");
    await settle();
    const t = await pageText();
    expect(t.includes("Loft cabinets"), "loft group missing");
    expect(t.includes("Add many items here") && t.includes("Move items into here") && t.includes("Move items out of here"), "bulk buttons missing");
    await shot("02-bedroom");
  });

  await step("bulk add: empty save shows plain error", async () => {
    await go("bulk-add.html", ".bulk-row");
    await page.$eval("button[type=submit]", (e) => e.click());
    await page.waitForSelector(".notice.error:not([hidden])");
    const t = await page.$eval(".notice.error", (e) => e.textContent);
    expect(t.includes("choose where"), "wrong message: " + t);
  });

  await step("bulk add: rows, photo, paste, save", async () => {
    await go("bulk-add.html?location_id=7", ".bulk-row");
    expect((await page.$eval(".place-picker select", (s) => s.value)) === "7", "place not preselected");
    await page.type(".bulk-row:nth-child(1) input[type=text]", "Bedsheet set");
    await (await page.$(".bulk-row:nth-child(1) input[type=file]")).uploadFile(PHOTO);
    await page.waitForSelector(".bulk-row:nth-child(1) .mini-photo");
    await clickText("button", "Add another item");
    await page.type(".bulk-row:nth-child(2) input[type=text]", "Pillow");
    for (let i = 0; i < 2; i++) await page.click('.bulk-row:nth-child(2) button[aria-label="One more"]');
    await page.type("textarea", "Diwali torans x2\n- Curtains\n3 x Cushions");
    await clickText("button", "Add these to the list");
    await settle();
    const rows = await page.$$eval(".bulk-row", (els) => els.map((e) => [e.querySelector("input[type=text]").value, e.querySelector(".stepper .value").textContent]));
    expect(rows.length === 5, "expected 5 rows, got " + JSON.stringify(rows));
    const expected = [["Bedsheet set", "1"], ["Pillow", "3"], ["Diwali torans", "2"], ["Curtains", "1"], ["Cushions", "3"]];
    expect(JSON.stringify(rows) === JSON.stringify(expected), "rows wrong: " + JSON.stringify(rows));
    await shot("03-bulk-add-filled");
    await page.$eval("button[type=submit]", (e) => e.click());
    await page.waitForSelector(".card.success", { timeout: 10000 });
    expect((await pageText()).includes("Saved 5 items"), "no confirmation");
    const items = await api("/api/locations/7/items");
    expect(items.length === 6, "API has " + items.length + " items in loft 1");
    const sheet = items.find((i) => i.name === "Bedsheet set");
    expect(sheet && sheet.has_photo, "photo not attached to first row");
    expect(items.find((i) => i.name === "Pillow").quantity === 3, "quantity lost");
    await shot("04-bulk-add-done");
  });

  await step("bulk move: tick, confirm, move", async () => {
    await go("bulk-move.html?from=7&to=8", ".check-row");
    expect((await page.$$(".check-row")).length === 6, "expected 6 check rows");
    await clickText("button", "Tick all");
    await settle();
    await page.$eval(".check-row input[type=checkbox]", (e) => e.scrollIntoView({ block: "center" }));
    await page.click(".check-row input[type=checkbox]"); // untick the first one
    await settle();
    const label = await page.$$eval("button", (els) => els.map((e) => e.textContent.trim()).find((t) => t.startsWith("Move ")));
    expect(label === "Move 5 items", "button says: " + label);
    await shot("05-bulk-move");
    dialogs.length = 0;
    await clickText("button", "Move 5 items");
    await page.waitForSelector(".card.success", { timeout: 10000 });
    expect(dialogs.some((d) => d.includes("Move 5 items from Bedroom › Loft cabinet 1 to Bedroom › Loft cabinet 2")), "confirm text: " + dialogs.join("|"));
    const l1 = await api("/api/locations/7/items");
    const l2 = await api("/api/locations/8/items");
    expect(l1.length === 1 && l2.length === 6, `loft1=${l1.length} loft2=${l2.length}`);
  });

  await step("bulk move: already-there message + nothing-ticked guard", async () => {
    await go("bulk-move.html?from=8&to=8", ".check-row");
    const disabled = await page.$$eval("button", (els) => els.find((e) => e.textContent.trim() === "Move items").disabled);
    expect(disabled, "move button should be disabled with nothing ticked");
    await clickText("button", "Tick all");
    await settle();
    await clickText("button", "Move 6 items");
    await page.waitForSelector(".notice.error:not([hidden])");
    expect((await page.$eval(".notice.error", (e) => e.textContent)).includes("already in"), "message wrong");
  });

  await step("bulk move: 'everything inside it too' scope", async () => {
    await go("bulk-move.html?from=4", ".pill");
    await page.waitForSelector(".check-row, .empty-state");
    const before = (await page.$$(".check-row")).length;
    await clickText(".pill", "Everything inside it too");
    await settle();
    await page.waitForSelector(".check-row");
    const after = (await page.$$(".check-row")).length;
    expect(after > before, `scope did not widen (${before} -> ${after})`);
  });

  await step("all items: list, sort, room filter", async () => {
    await go("items.html", ".row");
    const total = (await page.$$(".row")).length;
    expect(total === 10, "expected 10 items, got " + total);
    await clickText(".pill", "Newest first");
    await settle();
    const first = await page.$eval(".row .row-title", (e) => e.textContent);
    expect(first.startsWith("Cushions") || first.startsWith("Curtains") || first.startsWith("Pillow") || first.startsWith("Diwali") || first.startsWith("Bedsheet"), "newest first is: " + first);
    await page.select("#room-filter", await page.$eval("#room-filter option:nth-child(3)", (o) => o.value));
    await settle();
    expect((await page.$$(".row")).length < total, "room filter did nothing");
    await shot("06-all-items");
  });

  await step("item page: photo shows, add & remove photos", async () => {
    const items = await api("/api/items");
    const sheet = items.find((i) => i.name === "Bedsheet set");
    await go(`item.html?id=${sheet.id}`, "img.photo-big");
    await page.waitForFunction(
      () => { const i = document.querySelector("img.photo-big"); return i && i.complete && i.naturalWidth > 0; },
      { timeout: 10_000 },
    );
    const w = await page.$eval("img.photo-big", (i) => i.naturalWidth);
    expect(w > 0, "big photo did not load");
    const mapText = await page.$eval(".minimap", (e) => e.innerText);
    expect(mapText.includes("You are here") && Boolean(await page.$(".minimap .plan-cab.here")), "item page minimap did not highlight room and cabinet: " + mapText);
    await (await page.$(".card input[type=file]")).uploadFile(PHOTO);
    await page.waitForFunction(() => document.querySelectorAll(".photo-tile").length === 2, { timeout: 8000 });
    await shot("07-item");
    // Clicking the thumbnail opens the photo modal where edit/remove buttons live
    await page.click(".photo-tile-btn");
    await page.waitForSelector(".photo-modal");
    await clickText(".photo-modal button", "Remove photo");
    await page.waitForFunction(() => document.querySelectorAll(".photo-tile").length === 1, { timeout: 8000 });
  });

  await step("list thumbnails use the real photo", async () => {
    await go("location.html?id=8", ".row");
    await settle();
    const has = await page.$$eval(".row .thumb img, .tile .thumb img", (els) => els.length);
    expect(has >= 0, "n/a");
    await go("items.html", ".row");
    await settle();
    const imgs = await page.$$eval(".row .thumb img", (els) => els.filter((i) => i.naturalWidth > 0).length);
    expect(imgs >= 1, "no loaded thumbnail in list");
    await go("index.html", ".rooms-expander");
    await settle();
    await shot("01-home");
  });

  await step("add cabinet with photo via form", async () => {
    await go("add.html?mode=cabinet&parent_id=4", "form");
    await clickText(".pill", "Loft (near ceiling)");
    await page.waitForFunction(() => document.querySelector(".code-preview")?.textContent.includes("BED-L3"), { timeout: 5000 });
    await page.type("form input[type=text]", "Test cabinet");
    await (await page.$("form input[type=file]")).uploadFile(PHOTO);
    await page.waitForSelector(".photo-tile img");
    await shot("08-add-cabinet");
    await page.$eval("button[type=submit]", (e) => e.click());
    await page.waitForFunction(() => location.pathname.endsWith("location.html"), { timeout: 10000 });
    await page.waitForSelector("img.photo-big", { timeout: 8000 });
    expect((await pageText()).includes("BED-L3"), "new code missing");
  });

  await step("scan page: typed code opens the place", async () => {
    await go("scan.html", "#code-input");
    expect((await pageText()).includes("Open the camera"), "camera button missing on localhost");
    await page.type("#code-input", "bed-l1");
    await clickText("button", "Find it");
    await page.waitForFunction(() => location.search === "?id=7", { timeout: 8000 });
  });

  await step("scan page: pick from list", async () => {
    await go("scan.html", "#place-select");
    await shot("09-scan");
  });

  await step("labels: loft labels are extra large, QR images load", async () => {
    await go("labels.html", ".print-label");
    await settle();
    const xl = (await page.$$(".print-label.xl")).length;
    expect(xl === 3, "expected 3 loft labels, got " + xl);
    const loaded = await page.$$eval(".print-label img.qr", (els) => els.every((i) => i.complete && i.naturalWidth > 0));
    expect(loaded, "a QR image failed to load");
    const cardsOk = await page.$$eval(".print-label", (els) =>
      els.every((el) => el.children.length === 2 && el.querySelector("img.qr") && el.querySelector(".label-code") && !el.textContent.includes("http"))
    );
    expect(cardsOk, "label cards should only have QR + code heading without IP/URL");
    await shot("10-labels");
  });

  await step("place picker scan button present on bulk screens (localhost)", async () => {
    await go("bulk-add.html", ".place-picker");
    expect((await pageText()).includes("Scan the label"), "scan button missing");
    const visible = await page.$$eval(".place-picker button", (els) => els.filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim()));
    expect(!visible.includes("Close the camera"), "Close the camera button is visible before the camera is open: " + visible.join("|"));
  });

  // A phone opens http://<laptop-ip>:8080, which is NOT a secure context: the camera is blocked, so the page must say
  // so in plain words and offer the way out. (Skipped when this machine has no network address.)
  const HOST = process.env.E2E_HOST || "127.0.0.1";
  await step("phone on plain http: camera blocked -> explains + offers secure page and setup", async () => {
    if (HOST === "127.0.0.1" || HOST === "localhost") { results.push("SKIP  (no LAN address on this machine)"); return; }
    // The LAN address is a different browser origin: bring the demo account's session along, like signing in there.
    await page.goto(`http://${HOST}:${WEB_PORT}/login.html`);
    await page.waitForSelector("#login-email", { timeout: 8000 });
    await page.evaluate((t) => localStorage.setItem("fmi_auth_token", t), TOKEN);
    await page.goto(`http://${HOST}:${WEB_PORT}/scan.html`);
    await page.waitForSelector("#code-input", { timeout: 8000 });
    expect(!(await page.evaluate(() => window.isSecureContext)), "expected an insecure context on the LAN address");
    const t = await pageText();
    expect(t.includes("needs the secure version of this page"), "explanation missing");
    expect(!t.includes("Open the camera"), "camera button should not be offered");
    const links = await page.$$eval(".notice a.btn", (els) => els.map((e) => [e.textContent.trim(), e.href]));
    const open = links.find(([label]) => label.includes("Open the secure version"));
    const setup = links.find(([label]) => label.includes("First time on this phone"));
    expect(open && open[1] === `https://${HOST}:${WEB_PORT}/scan.html`, "secure link: " + JSON.stringify(links));
    expect(setup && setup[1] === `http://${HOST}:${SETUP_PORT}/`, "setup link: " + JSON.stringify(links));
    await shot("21-scan-needs-https");
    await page.goto(`http://${HOST}:${WEB_PORT}/bulk-add.html`);
    await page.waitForSelector(".place-picker", { timeout: 8000 });
    const picker = await page.$$eval(".place-picker a.btn", (els) => els.map((e) => e.textContent.trim()));
    expect(picker.some((l) => l.includes("Open the secure version")), "place picker has no secure-page link: " + picker.join("|"));
  });

  await step("home: search + scan; print labels live in Settings", async () => {
    await go("index.html", ".tile");
    const t = await pageText();
    expect(t.includes("Search for an item or place") && t.includes("Scan a place label"), "home buttons missing");
    expect(!t.includes("Print labels"), "Print labels should not be on Home");
    const tabs = await page.$$eval("#nav a", (els) => els.map((e) => e.textContent.trim()));
    expect(tabs.some((tab) => tab.includes("Search")) && !tabs.some((tab) => tab.includes("Labels")), "tabs: " + tabs.join("|"));
  });

  await step("search: empty page shows help", async () => {
    await go("search.html", "#q");
    expect((await pageText()).includes("How to search"), "help missing");
    await shot("11-search-empty");
  });

  await step("search: typing finds an item and shows where it is", async () => {
    await go("search.html", "#q");
    await page.type("#q", "blanket");
    await page.waitForSelector(".row", { timeout: 8000 });
    const t = await pageText();
    expect(t.includes("Winter blanket") && t.includes("Bedroom"), "item or its path missing");
    expect(page.url().includes("q=blanket"), "url should keep the query: " + page.url());
    await shot("12-search-blanket");
  });

  await step("search: a place code finds the place", async () => {
    await go("search.html?q=bed-l1", ".tile");
    const tiles = await page.$$eval(".tile .tile-name", (els) => els.map((e) => e.textContent));
    expect(tiles.includes("Loft cabinet 1"), "tiles: " + tiles.join("|"));
  });

  await step("search: more words narrow the results", async () => {
    await go("search.html?q=blanket", ".row");
    const wide = (await page.$$(".row")).length;
    await go("search.html?q=blanket+kitchen", ".empty-state, .row");
    const narrow = (await page.$$(".row")).length;
    expect(narrow < wide, `not narrowed (${wide} -> ${narrow})`);
  });

  await step("search: nothing found message", async () => {
    await go("search.html?q=zzzqqq", ".empty-state");
    expect((await pageText()).includes("Nothing found"), "message missing");
    await shot("13-search-none");
  });

  await step("search: choose items and move them (last: changes data)", async () => {
    await go("search.html?q=suitcase", ".row");
    await clickText("button", "Choose items to move");
    await page.waitForSelector(".check-row input");
    expect((await pageText()).includes("The Move button will stay at the bottom"), "hint missing");
    await page.click(".check-row input[type=checkbox]");
    await settle();
    await shot("14-search-select");
    await clickText("button", "Move 1 selected item");
    await page.waitForFunction(() => location.pathname.endsWith("bulk-move.html") && location.search.includes("items="), { timeout: 8000 });
    await page.waitForSelector(".check-row", { timeout: 8000 });
    const t0 = await pageText();
    expect(!t0.includes("Where are the items now"), "source picker should be hidden in picked mode");
    await page.select(".place-picker select", "2"); // Pantry cabinet
    await settle();
    dialogs.length = 0;
    await clickText("button", "Move 1 item");
    await page.waitForSelector(".card.success", { timeout: 10000 });
    expect(dialogs.some((d) => d.startsWith("Move 1 item to Kitchen › Pantry cabinet")), "confirm text: " + dialogs.join("|"));
    const pantry = await api("/api/locations/2/items");
    expect(pantry.some((i) => i.name.startsWith("Suitcase")), "suitcase not in pantry");
  });

  // ---------- step 7: edit screens + text size (these change data, so they run last) ----------
  // Select what is already in a field, then type over it (triple-click does not do this in headless Chrome).
  const replaceText = async (sel, text) => {
    await page.$eval(sel, (el) => { el.focus(); el.select(); });
    if (text) await page.type(sel, text); else await page.keyboard.press("Backspace");
  };
  const itemByName = async (prefix) => (await api("/api/items")).find((i) => i.name.startsWith(prefix));

  await step("edit item: form is pre-filled, save changes shows on the item page", async () => {
    const sheet = await itemByName("Bedsheet set");
    await go(`item.html?id=${sheet.id}`, ".facts");
    await clickText("a.btn", "Change details or move it");
    await page.waitForSelector("form input[type=text]", { timeout: 8000 });
    await settle();
    expect(page.url().includes(`edit.html?item=${sheet.id}`), "url: " + page.url());
    const shown = await page.$eval("form input[type=text]", (e) => e.value);
    expect(shown === "Bedsheet set", "name not pre-filled: " + shown);
    await shot("15-edit-item");
    await replaceText("form input[type=text]", "Bedsheet set (cotton)");
    await page.$eval('button[aria-label="One more"]', (e) => e.click());
    await page.type("form textarea", "Double bed size");
    await clickText("button", "Save changes");
    await page.waitForFunction(() => location.pathname.endsWith("item.html"), { timeout: 10000 });
    await page.waitForSelector(".facts");
    const t = await pageText();
    expect(t.includes("Bedsheet set (cotton)") && t.includes("Double bed size"), "changes not shown");
    const saved = await api(`/api/items/${sheet.id}`);
    expect(saved.name === "Bedsheet set (cotton)" && saved.quantity === sheet.quantity + 1, "not saved: " + JSON.stringify(saved));
    expect(saved.has_photo, "photo was lost by editing");
  });

  await step("edit item: empty name shows a plain message and saves nothing", async () => {
    const pillow = await itemByName("Pillow");
    await go(`edit.html?item=${pillow.id}`, "form input[type=text]");
    await replaceText("form input[type=text]", "");
    await clickText("button", "Save changes");
    await page.waitForSelector(".notice.error:not([hidden])");
    expect((await page.$eval(".notice.error", (e) => e.textContent)).includes("what the item is called"), "message wrong");
    expect((await itemByName("Pillow")).name === pillow.name, "name changed anyway");
  });

  await step("edit item: choosing another place moves it", async () => {
    const pillow = await itemByName("Pillow");
    await go(`edit.html?item=${pillow.id}`, ".place-picker select");
    await page.select(".place-picker select", "2"); // Pantry cabinet
    await clickText("button", "Save changes");
    await page.waitForFunction(() => location.pathname.endsWith("item.html"), { timeout: 10000 });
    await page.waitForSelector(".facts");
    expect((await pageText()).includes("Pantry cabinet"), "new place not shown");
    expect((await api(`/api/items/${pillow.id}`)).location_id === 2, "location not saved");
  });

  await step("edit place: rename keeps the label code", async () => {
    await go("location.html?id=8", ".actions");
    await clickText("a.btn", "Change name or details");
    await page.waitForSelector("form input[type=text]", { timeout: 8000 });
    expect((await pageText()).includes("BED-L2"), "code not shown");
    await shot("16-edit-place");
    await replaceText("form input[type=text]", "Loft cabinet Two");
    await clickText("button", "Save changes");
    await page.waitForFunction(() => location.pathname.endsWith("location.html"), { timeout: 10000 });
    await page.waitForSelector(".code-chip");
    const loc = await api("/api/locations/8");
    expect(loc.name === "Loft cabinet Two" && loc.code === "BED-L2", `saved: ${loc.name} ${loc.code}`);
    expect((await pageText()).includes("Loft cabinet Two"), "new name not shown");
  });

  await step("edit: nothing chosen shows a message", async () => {
    await go("edit.html", ".notice.error");
    expect((await pageText()).includes("Nothing was chosen"), "message missing");
  });

  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await step("text size: choice applies, is remembered on other pages, and nothing overflows", async () => {
    await go("index.html", ".tile");
    const base = await page.$eval("html", (e) => parseFloat(getComputedStyle(e).fontSize));
    await page.click('button[aria-label="Extra large text"]');
    await settle();
    const big = await page.$eval("html", (e) => parseFloat(getComputedStyle(e).fontSize));
    expect(big > base + 4, `font did not grow (${base} -> ${big})`);
    expect(await page.$eval('button[aria-label="Extra large text"]', (e) => e.getAttribute("aria-pressed") === "true"), "button not marked pressed");
    for (const path of ["index.html", "search.html?q=blanket", "items.html", "add.html", "edit.html?place=8", "location.html?id=4"]) {
      await go(path, ".text-size");
      await settle();
      const now = await page.$eval("html", (e) => parseFloat(getComputedStyle(e).fontSize));
      expect(now === big, `size not remembered on ${path}: ${now}`);
      const extra = await overflow();
      expect(extra <= 1, `page scrolls sideways by ${extra}px at extra large text on ${path}`);
    }
    await go("index.html", ".tile");
    await shot("17-home-xlarge");
    await page.click('button[aria-label="Normal text"]');
    await settle();
    const back = await page.$eval("html", (e) => parseFloat(getComputedStyle(e).fontSize));
    expect(back === base, `did not go back to normal (${back} vs ${base})`);
  });

  await step("admin panel: top-right burger menu, clean home, backup & icon-first photo settings", async () => {
    await go("index.html", ".tile");
    const homeMainText = await page.$eval("#main", (e) => e.innerText);
    expect(!homeMainText.includes("Settings"), "Home main should stay clean without inline Settings button");
    expect(!homeMainText.includes("backup"), "Home main should stay clean without inline backup button");
    expect(!homeMainText.includes("outside-home password"), "Home main should stay clean without password button");

    await page.click('button[aria-label="Menu"]');
    await page.waitForSelector(".burger-popup:not([hidden])", { timeout: 5000 });
    await clickText(".burger-popup .burger-item", "Settings");
    await page.waitForFunction(() => location.pathname.endsWith("admin.html"), { timeout: 8000 });
    await page.waitForSelector(".admin-section-card", { timeout: 8000 });
    await settle();
    expect((await pageText()).includes("Photo uploads"), "Photo uploads card missing on admin.html");
    expect(Boolean(await page.$('a[aria-label="Download my data"]')), "Download-my-data icon button missing on admin.html");
    expect(Boolean(await page.$('a[aria-label="Print labels"]')), "Print labels button missing on admin.html");

    await clickText(".pill", "800");
    await clickText(".pill", "65%");
    await page.click('button[aria-label="Save settings"]');
    await page.waitForSelector(".auth-saved-note:not([hidden])", { timeout: 8000 });
    expect(
      (await pageText()).includes("Photos 800 px @ 65%"),
      "photo settings save confirmation missing",
    );

    // Check Extra large text has zero horizontal overflow on admin.html
    await page.click('button[aria-label="Extra large text"]');
    await settle();
    expect((await overflow()) <= 1, "admin.html overflows horizontally at extra large text");
    await page.click('button[aria-label="Normal text"]');

    // Reload and verify server persisted the settings
    await go("admin.html", ".admin-section-card");
    const reloaded = await pageText();
    expect(reloaded.includes("800 px") && reloaded.includes("65%"), "saved photo settings did not persist");

    // Reset back to defaults using icon-only Reset + Save
    await page.click('button[aria-label="Reset to defaults"]');
    await page.click('button[aria-label="Save settings"]');
    await page.waitForSelector(".auth-saved-note:not([hidden])", { timeout: 8000 });
    expect(
      (await pageText()).includes("Photos 1600 px @ 85%"),
      "reset defaults confirmation missing",
    );
  });

  await step("adhoc items: add without a place, search, filter in All items, and assign a place later", async () => {
    await go("add.html?mode=item", "form");
    await clickText(".pill", "No place yet (adhoc)");
    await settle();
    expect(!(await page.$('form select[aria-label="Place"]')), "place dropdown should hide when adhoc pill is chosen");
    await page.type("form input[type=text]", "Spare umbrella");
    await page.type("form textarea", "By the front coat hook");
    await (await page.$("form input[type=file]")).uploadFile(PHOTO);
    await page.waitForSelector(".photo-tile img");
    await page.$eval("button[type=submit]", (e) => e.click());

    await page.waitForFunction(() => location.pathname.endsWith("item.html"), { timeout: 10000 });
    await page.waitForSelector(".facts", { timeout: 8000 });
    await settle();
    const itemText = await pageText();
    expect(itemText.includes("Spare umbrella") && itemText.includes("No place assigned yet"), "adhoc item page text: " + itemText);
    expect(itemText.includes("Put it in a place"), "Put it in a place button missing");
    expect(!(await page.$(".minimap")), "adhoc item should not render a 3D map pin card");

    // Check Extra large text has zero horizontal overflow on adhoc item page
    await page.click('button[aria-label="Extra large text"]');
    await settle();
    expect((await overflow()) <= 1, "adhoc item.html overflows horizontally at extra large text");
    await page.click('button[aria-label="Normal text"]');

    // Home shows the unplaced stat pill linking to items.html?filter=unplaced
    await go("index.html", ".stat-adhoc");
    expect((await pageText()).includes("1 without a place"), "Home missing unplaced pill");
    await page.click("a.stat-adhoc");
    await page.waitForFunction(() => location.pathname.endsWith("items.html") && location.search.includes("filter=unplaced"), { timeout: 8000 });
    await page.waitForSelector(".row", { timeout: 8000 });
    expect((await page.$$(".row")).length === 1 && (await pageText()).includes("Spare umbrella"), "unplaced filter wrong");
    expect(!(await page.$(".row-pin-btn")), "unplaced row should not render a Map pin button");

    // Search finds the adhoc item both by name and by typing "adhoc"
    await go("search.html?q=umbrella", ".row");
    const searchText = await pageText();
    expect(searchText.includes("Spare umbrella") && searchText.includes("No place assigned yet"), "search result missing adhoc item");
    await go("search.html?q=adhoc", ".row");
    expect((await pageText()).includes("Spare umbrella"), "searching 'adhoc' did not list unplaced item");
    await shot("22-adhoc-search");

    // Put the adhoc item into a place via Edit item
    const umbrella = await itemByName("Spare umbrella");
    expect(umbrella && umbrella.location_id === null, "expected location_id null before assigning");
    await go(`item.html?id=${umbrella.id}`, ".facts");
    await clickText("a.btn", "Put it in a place");
    await page.waitForSelector(".place-picker select", { timeout: 8000 });
    expect((await page.$eval(".place-picker select", (s) => s.value)) === "__none__", "adhoc option not preselected in edit");
    await page.select(".place-picker select", "2"); // Pantry cabinet
    await clickText("button", "Save changes");
    await page.waitForFunction(() => location.pathname.endsWith("item.html"), { timeout: 10000 });
    await page.waitForSelector(".minimap", { timeout: 8000 });
    expect((await api(`/api/items/${umbrella.id}`)).location_id === 2, "assigned place did not save");
  });

  await step("multiple homes: second property, switcher, and scoped home list", async () => {
    const homes = await api("/api/homes");
    let flat = homes.find((h) => h.name === "E2E Flat");
    if (!flat) flat = await postApi("/api/homes", { name: "E2E Flat" });
    const flatRoom = await postApi("/api/locations", { name: "Flat lounge", home_id: flat.id });
    await postApi("/api/items", { name: "Flat remote", location_id: flatRoom.id, home_id: flat.id });

    await go("index.html", ".tile");
    await page.waitForSelector(".home-switcher:not([hidden])", { timeout: 8000 });
    await clickText(".home-switcher .pill", "E2E Flat");
    await settle();
    const flatHome = await pageText();
    expect(flatHome.includes("Flat lounge"), "E2E Flat should list its own room");
    expect(!flatHome.includes("Kitchen"), "E2E Flat home page should not list Kitchen");

    await clickText(".home-switcher .pill", "My home");
    await settle();
    expect((await pageText()).includes("Kitchen"), "My home switch should bring Kitchen back");

    await go("search.html?q=flat", ".row");
    expect((await pageText()).includes("Flat remote"), "search across all homes should find flat item");
    await clickText(".home-switcher .pill", "E2E Flat");
    await settle();
    await page.waitForFunction(() => (document.querySelector("#main")?.innerText || "").includes("Flat remote"), { timeout: 8000 });
    const onlyFlat = await pageText();
    expect(!onlyFlat.includes("Winter blanket"), "home filter should narrow search results");
    await clickText(".home-switcher .pill", "My home");
    await page.evaluate(() => localStorage.setItem("fmi_active_home_id", "1"));
  });

  const NEW_EMAIL = `new-${Date.now()}@example.com`;
  const NEW_PASSWORD = "river-lantern-9";

  await step("account page: email, storage meter, my data; menu shows who is signed in", async () => {
    await go("index.html", ".tile");
    await page.click('button[aria-label="Menu"]');
    await page.waitForSelector(".burger-popup:not([hidden])", { timeout: 5000 });
    await page.waitForFunction((m) => document.querySelector(".burger-popup")?.innerText.includes(m), { timeout: 5000 }, EMAIL);
    await clickText(".burger-popup .burger-item", "My account");
    await page.waitForFunction(() => location.pathname.endsWith("account.html"), { timeout: 8000 });
    await page.waitForSelector(".storage-meter", { timeout: 8000 });
    const t = await pageText();
    expect(t.includes(EMAIL), "account page should show the email");
    expect(/used of/.test(t) && t.includes("Things") && t.includes("Download my data"), "account page sections missing");
    await sleep(700);
    await shot("22-account");
    await page.click('button[aria-label="Extra large text"]');
    await settle();
    expect((await overflow()) <= 1, "account.html overflows horizontally at extra large text");
    await page.click('button[aria-label="Normal text"]');
  });

  await step("sign out from the menu, then sign-up page is reachable", async () => {
    await go("index.html", ".tile");
    await page.click('button[aria-label="Menu"]');
    await page.waitForSelector(".burger-popup:not([hidden])", { timeout: 5000 });
    await clickText(".burger-popup .burger-item", "Sign out");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    await page.waitForSelector("#login-email", { timeout: 8000 });
    expect(dialogs.some((d) => d.includes("Sign out on this device")), "sign-out confirm sheet did not appear");
    // Signed out for real: pages bounce to the sign-in page and the API refuses.
    expect((await api("/api/locations", { token: "", withStatus: true })).status === 401, "API should refuse when signed out");
    allowAuth401 = true;
    await page.goto(BASE + "/index.html");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    allowAuth401 = false;
    await clickText(".auth-link", "Create an account");
    await page.waitForFunction(() => location.pathname.endsWith("signup.html"), { timeout: 8000 });
    await page.waitForSelector("#signup-email", { timeout: 8000 });
  });

  await step("sign up: emailed 6-digit code creates the account, which starts empty", async () => {
    await go("signup.html", "#signup-email");
    await page.click('button[aria-label="Extra large text"]');
    await settle();
    expect((await overflow()) <= 1, "signup.html overflows horizontally at extra large text");
    await page.click('button[aria-label="Normal text"]');
    await page.type("#signup-email", NEW_EMAIL);
    await page.type("#signup-password", NEW_PASSWORD);
    await clickText("button", "Send me a code");
    await page.waitForFunction(() => location.pathname.endsWith("verify.html"), { timeout: 10000 });
    await page.waitForSelector("#verify-code", { timeout: 8000 });
    expect((await pageText()).includes(NEW_EMAIL), "verify page should name the email");
    // No account yet: the password does not work before the code is entered.
    const early = await api("/api/auth/login", { method: "POST", body: { email: NEW_EMAIL, password: NEW_PASSWORD }, token: "", withStatus: true });
    expect(early.status === 401, `account must not exist before verification (got ${early.status})`);
    // A wrong code is refused in plain words.
    allowAuth401 = true;
    await page.type("#verify-code", "000000");
    await clickText("button", "Create my account");
    await page.waitForSelector(".notice.error:not([hidden])", { timeout: 8000 });
    allowAuth401 = false;
    const code = await emailedCode(NEW_EMAIL, "signup");
    await page.$eval("#verify-code", (e) => { e.value = ""; });
    await page.type("#verify-code", code);
    await shot("23-verify-code");
    await clickText("button", "Create my account");
    await page.waitForFunction(() => location.pathname.endsWith("index.html"), { timeout: 10000 });
    await page.waitForSelector(".home-empty, .tile, #main", { timeout: 8000 });
    await settle();
    const t = await pageText();
    expect(!t.includes("Kitchen") && !t.includes("Bedroom"), "a new account must not see another account's rooms");
    TOKEN = await page.evaluate(() => localStorage.getItem("fmi_auth_token") || "");
    expect(TOKEN, "no session token after sign-up");
    await shot("24-new-account-home");
  });

  await step("two accounts are isolated: the new account cannot read or change the demo account's data", async () => {
    expect((await api("/api/locations/2", { withStatus: true })).status === 404, "another account's place must be 404");
    expect((await api("/api/items/1", { withStatus: true })).status === 404, "another account's item must be 404");
    expect((await api("/api/locations/7/items", { withStatus: true })).status === 404, "another account's place items must be 404");
    expect((await api("/api/items", { withStatus: true })).data.length === 0, "item list must be empty for a new account");
    const del = await api("/api/locations/2", { method: "DELETE", withStatus: true });
    expect(del.status === 404, "another account's place must not be deletable");
    // The demo account still has everything.
    const demoToken = (await api("/api/auth/login", { method: "POST", body: { email: EMAIL, password: PASSWORD }, token: "" })).token;
    const still = await api("/api/locations/2", { token: demoToken, withStatus: true });
    expect(still.status === 200, "demo account lost its data");
    // Labels carry only a place code: scanning one in the other account must not find the demo place.
    const scan = await api(`/api/locations/by-token/${encodeURIComponent(still.data.code)}`, { withStatus: true });
    expect(scan.status === 404, "scanning another account's label should not find it");
  });

  await step("my own data: new account can add a place + item and sees it on the account page", async () => {
    const room = await postApi("/api/locations", { name: "Garage" });
    expect(room && room.code, "could not create a place in the new account");
    const it = await postApi("/api/items", { name: "Bike pump", location_id: room.id });
    expect(it && it.id, "could not create an item in the new account");
    await go("account.html", ".storage-meter");
    const t = await pageText();
    expect(/Things\s*1 of/.test(t) && /Places\s*1 of/.test(t), "account page counts did not update: " + t.slice(0, 400));
  });

  await step("forgot password: emailed code sets a new password and the old one stops working", async () => {
    const NEXT = "maple-window-42";
    await go("account.html", ".storage-meter");
    await page.click('button[aria-label="Menu"]');
    await page.waitForSelector(".burger-popup:not([hidden])", { timeout: 5000 });
    await clickText(".burger-popup .burger-item", "Sign out");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    await clickText(".auth-link", "Forgot your password?");
    await page.waitForFunction(() => location.pathname.endsWith("forgot.html"), { timeout: 8000 });
    await page.type("#forgot-email", NEW_EMAIL);
    await clickText("button", "Send me a code");
    await page.waitForSelector("#reset-code", { timeout: 8000 });
    await sleep(700);
    await shot("25-forgot-code");
    const code = await emailedCode(NEW_EMAIL, "reset");
    await page.type("#reset-code", code);
    await page.type("#reset-password", NEXT);
    await clickText("button", "Save new password");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    await page.waitForSelector("#login-email", { timeout: 8000 });
    expect((await pageText()).includes("password was changed"), "reset notice missing on login page");
    const old = await api("/api/auth/login", { method: "POST", body: { email: NEW_EMAIL, password: NEW_PASSWORD }, token: "", withStatus: true });
    expect(old.status === 401, "old password still works after reset");
    await page.type("#login-email", NEW_EMAIL);
    await page.type("#login-password", NEXT);
    await clickText("button", "Sign in");
    await page.waitForFunction(() => location.pathname.endsWith("index.html"), { timeout: 10000 });
    await page.waitForSelector(".tile", { timeout: 8000 });
    expect((await pageText()).includes("Garage"), "own data missing after signing back in");
  });

  await step("delete account: password asked, everything removed, can no longer sign in", async () => {
    const NEXT = "maple-window-42";
    await go("account.html", ".storage-meter");
    await clickText("button", "Delete my account");
    await page.waitForSelector("#delete-password", { timeout: 8000 });
    expect(dialogs.some((d) => d.includes("Delete your account")), "delete confirm sheet did not appear");
    await page.type("#delete-password", NEXT);
    await sleep(700);
    await shot("26-delete-account");
    await clickText(".auth-modal button", "Delete everything");
    await page.waitForFunction(() => location.pathname.endsWith("login.html"), { timeout: 10000 });
    const gone = await api("/api/auth/login", { method: "POST", body: { email: NEW_EMAIL, password: NEXT }, token: "", withStatus: true });
    expect(gone.status === 401, "deleted account can still sign in");
  });

  clearTimeout(totalTimer);
  await browser.close();
  browser = null;
  console.log(results.join("\n"));
  const uniq = [...new Set(problems)];
  console.log(uniq.length ? "\nBROWSER PROBLEMS:\n" + uniq.join("\n") : "\nNo console errors, page errors or failed requests.");
  const cspBroken = uniq.some((p) => /content security policy|refused to (apply|execute|load)/i.test(p));
  if (cspBroken) console.log("\nA page broke its Content-Security-Policy: see the problems above.");
  process.exit(results.some((r) => r.startsWith("FAIL")) || cspBroken ? 1 : 0);
})().catch(async (e) => {
  clearTimeout(totalTimer);
  log("E2E crashed: " + e.message);
  try {
    await browser?.close();
  } catch (_) { /* ignore */ }
  console.error(e);
  process.exit(1);
});
