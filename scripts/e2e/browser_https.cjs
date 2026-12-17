// HTTPS end-to-end: the camera-scanning path a phone uses. Started by `scripts/e2e/run.sh --https`.
// Chrome is told to trust any certificate (headless has no way to install our CA), so trust itself is
// checked separately with Node's TLS using ONLY our CA, exactly like a phone that installed it.
const puppeteer = require("puppeteer-core");
const https = require("https");
const http = require("http");
const fs = require("fs");

const HOST = process.env.E2E_HOST || "127.0.0.1";
const WEB_PORT = process.env.E2E_WEB_PORT || "8080";
const API_PORT = process.env.E2E_API_PORT || "8000";
const SETUP_PORT = process.env.E2E_SETUP_PORT || "8081";
const WEB = `https://${HOST}:${WEB_PORT}`;
const API = `https://${HOST}:${API_PORT}`;
const SETUP = `http://${HOST}:${SETUP_PORT}`;
const CA = fs.readFileSync(process.env.E2E_CA);
const EMAIL = process.env.E2E_EMAIL || "demo@example.com";
const PASSWORD = process.env.E2E_PASSWORD || "tulsi-garden-1";
const SHOTS = process.env.E2E_SHOTS || "/tmp/fmi_e2e_shots";
fs.mkdirSync(SHOTS, { recursive: true });

const problems = [];
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GET without following redirects. `agent` decides how the certificate is judged.
let TOKEN = ""; // the demo account's session, for the Node-side API calls below
const get = (url, options = {}) =>
  new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const headers = TOKEN && url.startsWith(API) ? { Authorization: `Bearer ${TOKEN}` } : {};
    lib.get(url, { agent: false, headers, ...options }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on("error", reject);
  });

(async () => {
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: [
      "--no-sandbox",
      "--ignore-certificate-errors",
      "--use-fake-ui-for-media-stream", // no "Allow camera?" popup
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-video-capture=${process.env.E2E_VIDEO}`, // the "camera" films our QR label
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((apiPort, setupPort) => {
    window.FMI_API_BASE = `${location.protocol}//${location.hostname}:${apiPort}`;
    window.FMI_SETUP_PORT = Number(setupPort);
  }, API_PORT, SETUP_PORT);
  page.on("pageerror", (e) => problems.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") problems.push("console.error: " + m.text()); });
  page.on("requestfailed", (r) => {
    if (r.failure()?.errorText === "net::ERR_ABORTED") return;
    if (!r.url().includes("favicon")) problems.push("requestfailed: " + r.url() + " " + (r.failure()?.errorText || ""));
  });
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("favicon")) problems.push(`HTTP ${r.status()} ${r.url()}`); });

  const step = async (name, fn) => {
    try { await fn(); results.push("PASS  " + name); }
    catch (e) { results.push("FAIL  " + name + " -> " + e.message.split("\n")[0]); }
  };
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
  const pageText = () => page.evaluate(() => document.body.innerText);
  const go = async (url, sel) => {
    await page.goto(url);
    if (sel) await page.waitForSelector(sel, { timeout: 8000 });
    await sleep(350);
  };
  const clickText = async (sel, text) => {
    const ok = await page.$$eval(sel, (els, t) => { const el = els.find((e) => e.textContent.trim().includes(t)); if (el) { el.click(); return true; } return false; }, text);
    expect(ok, `no ${sel} containing "${text}"`);
  };

  await step("sign in over https (cookie + token), as a phone would", async () => {
    await go(`${WEB}/login.html`, "#login-email");
    await page.type("#login-email", EMAIL);
    await page.type("#login-password", PASSWORD);
    await clickText("button", "Sign in");
    await page.waitForFunction(() => location.pathname.endsWith("index.html"), { timeout: 10000 });
    await page.waitForSelector(".tile", { timeout: 8000 });
    TOKEN = await page.evaluate(() => localStorage.getItem("fmi_auth_token") || "");
    expect(TOKEN, "no session token kept");
    const cookies = await page.cookies(API);
    const session = cookies.find((c) => c.name === "fmi_session");
    expect(session && session.httpOnly && session.secure, "session cookie must be HttpOnly + Secure over https: " + JSON.stringify(session));
  });

  await step("the app loads over https and its API calls work (no mixed content)", async () => {
    await go(`${WEB}/index.html`, ".tile");
    expect(await page.evaluate(() => location.protocol === "https:" && window.isSecureContext), "page is not a secure context");
    expect((await pageText()).includes("Kitchen"), "rooms did not load from the https API");
  });

  await step("certificate is trusted by anything that has installed our CA (and not without it)", async () => {
    const ok = await get(`${API}/api/health`, { ca: CA }); // hostname / IP must match the certificate too
    expect(ok.status === 200, "health over trusted https: " + ok.status);
    const page1 = await get(`${WEB}/index.html`, { ca: CA });
    expect(page1.status === 200, "frontend over trusted https: " + page1.status);
    let refused = false;
    try { await get(`${API}/api/health`); } catch (e) { refused = /self.signed|unable to verify|certificate/i.test(e.message); }
    expect(refused, "a client without our CA should refuse the certificate");
  });

  await step("scan page offers the camera (not the 'secure version' workaround)", async () => {
    await go(`${WEB}/scan.html`, "#code-input");
    const t = await pageText();
    expect(t.includes("Open the camera"), "camera button missing");
    expect(!t.includes("secure version"), "still shows the blocked-camera message");
    await page.screenshot({ path: `${SHOTS}/18-scan-https.png`, fullPage: true });
  });

  await step("fake camera shows a place label -> scanner reads it and opens the place", async () => {
    await go(`${WEB}/scan.html`, "#code-input");
    await clickText("button", "Open the camera");
    await page.waitForFunction(() => location.pathname.endsWith("location.html") && location.search === "?id=7", { timeout: 25000 });
    await page.waitForSelector(".code-chip");
    expect((await pageText()).includes("BED-L1"), "wrong place opened");
    await page.screenshot({ path: `${SHOTS}/19-scanned-place.png`, fullPage: true });
  });

  await step("bulk screens offer 'Scan the label' too", async () => {
    await go(`${WEB}/bulk-move.html`, ".place-picker");
    const t = await pageText();
    expect(t.includes("Scan the label") && !t.includes("secure version"), "picker scan button missing");
  });

  await step("printed label address has no IP and /l/<code> redirects to the secure app", async () => {
    const loc = JSON.parse((await get(`${API}/api/locations/7`, { ca: CA })).body);
    expect(loc.scan_url === `/l/${loc.code}`, "scan_url: " + loc.scan_url);
    expect(loc.qr_url && loc.scan_url, "urls missing");
    const hop = await get(`${API}${loc.scan_url}`, { ca: CA });
    expect(hop.status === 302 && hop.headers.location.startsWith(`${WEB}/location.html?id=7`), `redirect: ${hop.status} ${hop.headers.location}`);
    // Signed out, the same label sends you to sign in first and then on to the place.
    const saved = TOKEN;
    TOKEN = "";
    const anon = await get(`${API}${loc.scan_url}`, { ca: CA });
    TOKEN = saved;
    expect(anon.status === 302 && anon.headers.location.includes("login.html?scan=BED-L1"), `signed-out redirect: ${anon.status} ${anon.headers.location}`);
    // Security headers reach the browser.
    const hdr = (await get(`${API}/api/health`, { ca: CA })).headers;
    expect(hdr["strict-transport-security"] && hdr["x-content-type-options"] === "nosniff", "security headers missing on the API");
  });

  await step("phone setup page (plain http) explains the steps and hands out only the public CA", async () => {
    await go(`${SETUP}/`, ".btn");
    const t = await pageText();
    expect(t.includes("Download the certificate") && t.includes("Certificate Trust Settings"), "steps missing");
    await page.screenshot({ path: `${SHOTS}/20-phone-setup.png`, fullPage: true });
    const ca = await get(`${SETUP}/ca.crt`);
    expect(ca.headers["content-type"] === "application/x-x509-ca-cert", "type: " + ca.headers["content-type"]);
    expect(ca.body.startsWith("-----BEGIN CERTIFICATE-----") && !ca.body.includes("PRIVATE"), "not a plain certificate");
    for (const leak of ["/rootCA-key.pem", "/server-key.pem", "/../certs/rootCA-key.pem"]) {
      const res = await get(`${SETUP}${leak}`);
      expect(res.status === 404 && !res.body.includes("PRIVATE"), `${leak} -> ${res.status}`);
    }
  });

  await browser.close();
  console.log(results.join("\n"));
  const uniq = [...new Set(problems)];
  console.log(uniq.length ? "\nBROWSER PROBLEMS:\n" + uniq.join("\n") : "\nNo console errors, page errors or failed requests.");
  const cspBroken = uniq.some((p) => /content security policy/i.test(p));
  process.exit(results.some((r) => r.startsWith("FAIL")) || cspBroken ? 1 : 0);
})();
