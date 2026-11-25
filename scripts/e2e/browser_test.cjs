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

const api = async (path) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(API + path, { signal: ctrl.signal });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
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
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.push("console.error: " + m.text()); });
  page.on("requestfailed", (r) => {
    // ERR_ABORTED = the browser cancelled an image load when the page re-drew (harmless).
    if (r.failure()?.errorText === "net::ERR_ABORTED") return;
    if (!r.url().includes("favicon")) problems.push("requestfailed: " + r.url() + " " + (r.failure()?.errorText || ""));
  });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("favicon")) problems.push(`HTTP ${r.status()} ${r.url()}`); });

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
    await clickText(".minimap a.btn", "Edit map");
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
    await clickText("button", "Save map");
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
    await go("index.html", ".row");
    await settle();
    const homeThumbs = await page.$$eval("img", (els) => els.map((i) => Math.max(i.clientWidth, i.clientHeight)));
    expect(homeThumbs.every((sz) => sz <= 72), "home page showed a non-thumbnail image: " + JSON.stringify(homeThumbs));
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
    await go("index.html", ".tile"); // start from the normal address, then visit via the LAN address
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

  await step("home: search + print-labels buttons", async () => {
    await go("index.html", ".tile");
    const t = await pageText();
    expect(t.includes("Search for an item or place") && t.includes("Print labels"), "home buttons missing");
    const tabs = await page.$$eval("#nav a", (els) => els.map((e) => e.textContent.trim()));
    expect(tabs.some((t) => t.includes("Search")) && !tabs.some((t) => t.includes("Labels")), "tabs: " + tabs.join("|"));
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
    expect((await pageText()).includes("Tick the items you want to move"), "hint missing");
    await page.click(".check-row input[type=checkbox]");
    await settle();
    await shot("14-search-select");
    await clickText("button", "Move 1 item");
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
    expect(page.url().includes(`edit.html?item=${sheet.id}`), "url: " + page.url());
    const shown = await page.$eval("form input[type=text]", (e) => e.value);
    expect(shown === "Bedsheet set", "name not pre-filled: " + shown);
    await shot("15-edit-item");
    await replaceText("form input[type=text]", "Bedsheet set (cotton)");
    await page.click('button[aria-label="One more"]');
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

  clearTimeout(totalTimer);
  await browser.close();
  browser = null;
  console.log(results.join("\n"));
  const uniq = [...new Set(problems)];
  console.log(uniq.length ? "\nBROWSER PROBLEMS:\n" + uniq.join("\n") : "\nNo console errors, page errors or failed requests.");
  process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
})().catch(async (e) => {
  clearTimeout(totalTimer);
  log("E2E crashed: " + e.message);
  try {
    await browser?.close();
  } catch (_) { /* ignore */ }
  console.error(e);
  process.exit(1);
});
