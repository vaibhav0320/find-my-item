// Public landing page. Signed-in visitors go straight to their home; everyone else sees this page.
// Everything is built with h()/fill(); the only markup strings are our own static <svg> drawings.
import { api } from "./api.js?v=21";
import { fill, h, icon } from "./ui.js?v=21";

const root = document.getElementById("lp");

// ---------- small helpers ----------
const svg = (cls, viewBox, inner) =>
  h("span", {
    class: `lp-art ${cls}`,
    "aria-hidden": "true",
    html: `<svg viewBox="${viewBox}" xmlns="http://www.w3.org/2000/svg" focusable="false">${inner}</svg>`,
  });

const cta = (label, href, kind = "primary", extra = "") =>
  h("a", { class: `lp-btn lp-btn-${kind} ${extra}`.trim(), href }, label);

const chip = (text) => h("span", { class: "lp-chip" }, text);
const thumb = (name, tone = 1) => h("span", { class: `lp-thumb lp-tone-${tone}` }, icon(name, 20));

// Card: picture + words together, like everywhere else in the app.
function card(span, title, text, art, extraClass = "") {
  return h(
    "article",
    { class: `lp-card lp-span-${span} reveal ${extraClass}`.trim() },
    h("div", { class: "lp-card-art" }, art),
    h("div", { class: "lp-card-copy" }, h("h3", {}, title), h("p", {}, text)),
  );
}

// ---------- pictures ----------
function searchArt() {
  const row = (name, path, icn, tone) =>
    h(
      "div",
      { class: "lp-result" },
      thumb(icn, tone),
      h("div", { class: "lp-result-text" }, h("strong", {}, name), h("span", {}, path)),
    );
  return h(
    "div",
    { class: "lp-mini lp-mini-search" },
    h("div", { class: "lp-searchbar" }, icon("search", 20), h("span", {}, "passport")),
    row("Passport", "Ground floor › Bedroom (BED) › Wardrobe (BED-1) › Top shelf", "box", 1),
    row("Passport photos", "Ground floor › Study (STU) › Desk drawer", "table", 2),
    row("Old passport", "First floor › Loft (LOF) › Loft cabinet (LOF-L1)", "loft", 3),
  );
}

function mapArt() {
  return svg(
    "lp-art-map",
    "0 0 300 200",
    `<polygon class="m-floor" points="150,172 38,116 150,60 262,116"/>
     <polygon class="m-wall-l" points="38,116 150,60 150,18 38,74"/>
     <polygon class="m-wall-r" points="150,60 262,116 262,74 150,18"/>
     <polygon class="m-cab-top" points="85,92 107,103 85,114 63,103"/>
     <polygon class="m-cab-l" points="63,103 85,114 85,129 63,118"/>
     <polygon class="m-cab-r" points="85,114 107,103 107,118 85,129"/>
     <polygon class="m-cab-top" points="190,98 218,112 190,126 162,112"/>
     <polygon class="m-cab-l" points="162,112 190,126 190,146 162,132"/>
     <polygon class="m-cab-r" points="190,126 218,112 218,132 190,146"/>
     <ellipse class="m-ring" cx="190" cy="112" rx="34" ry="15"/>
     <path class="m-pin" d="M190 96 L176 74 A18 18 0 1 1 204 74 Z"/>
     <circle class="m-pin-dot" cx="190" cy="66" r="6"/>`,
  );
}

function planArt() {
  return svg(
    "lp-art-plan",
    "0 0 300 200",
    `<rect class="p-bg" x="10" y="10" width="280" height="180" rx="10"/>
     <path class="p-grid" d="M30 10V190M50 10V190M70 10V190M90 10V190M110 10V190M130 10V190M150 10V190M170 10V190M190 10V190M210 10V190M230 10V190M250 10V190M270 10V190M10 30H290M10 50H290M10 70H290M10 90H290M10 110H290M10 130H290M10 150H290M10 170H290"/>
     <rect class="p-room p-r1" x="20" y="20" width="130" height="90" rx="4"/>
     <rect class="p-room p-r2" x="150" y="20" width="130" height="90" rx="4"/>
     <rect class="p-room p-r3" x="20" y="110" width="100" height="70" rx="4"/>
     <rect class="p-room p-r4" x="120" y="110" width="60" height="70" rx="4"/>
     <rect class="p-room p-stairs" x="180" y="110" width="100" height="70" rx="4"/>
     <path class="p-tread" d="M196 118V172M208 118V172M220 118V172M232 118V172M244 118V172M256 118V172"/>
     <rect class="p-door" x="70" y="106" width="26" height="8" rx="2"/>
     <rect class="p-door" x="146" y="52" width="8" height="26" rx="2"/>
     <rect class="p-door" x="116" y="136" width="8" height="24" rx="2"/>
     <rect class="p-furn" x="30" y="30" width="58" height="26" rx="6"/>
     <rect class="p-furn" x="160" y="30" width="34" height="34" rx="6"/>
     <rect class="p-furn" x="204" y="30" width="66" height="14" rx="4"/>
     <rect class="p-furn" x="30" y="124" width="42" height="46" rx="6"/>
     <text class="p-label" x="92" y="86">Living room</text>
     <text class="p-label" x="212" y="86">Kitchen</text>
     <text class="p-label" x="64" y="176">Bedroom</text>`,
  );
}

function treeArt() {
  const step = (name, code, icn, depth) =>
    h(
      "div",
      { class: `lp-tree-row lp-depth-${depth}` },
      thumb(icn, (depth % 3) + 1),
      h("strong", {}, name),
      h("span", { class: "lp-code" }, code),
    );
  return h(
    "div",
    { class: "lp-mini lp-tree" },
    step("Bedroom", "BED", "door", 0),
    step("Wardrobe", "BED-1", "box", 1),
    step("Loft cabinet", "BED-L1", "loft", 1),
    step("Top shelf", "BED-1.1", "shelf", 2),
    step("Shoe box", "BED-1.1.1", "box", 3),
  );
}

function qrArt() {
  // A decorative, made-up QR look-alike (not a real code): three corner squares plus a seeded scatter.
  const n = 21;
  let seed = 7;
  const rnd = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const finder = (x, y) =>
    `<rect class="q-ink" x="${x}" y="${y}" width="7" height="7" rx="1.2"/><rect class="q-paper" x="${x + 1}" y="${y + 1}" width="5" height="5" rx="0.8"/><rect class="q-ink" x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.6"/>`;
  const inFinder = (x, y) => (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
  let dots = "";
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!inFinder(x, y) && rnd() > 0.52) dots += `<rect class="q-ink" x="${x}" y="${y}" width="1" height="1"/>`;
    }
  }
  const code = svg("lp-art-qr", `-1 -1 ${n + 2} ${n + 2}`, `${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}${dots}`);
  return h(
    "div",
    { class: "lp-mini lp-label-demo" },
    h("div", { class: "lp-label-card" }, code, h("strong", {}, "BED-1"), h("span", {}, "Wardrobe")),
    h("div", { class: "lp-scan-chip" }, icon("scan", 22), h("span", {}, "Point your camera. Done.")),
  );
}

function photosArt() {
  const tile = (icn, tone, label) =>
    h("figure", { class: `lp-photo lp-tone-${tone}` }, icon(icn, 34), h("figcaption", {}, label));
  return h(
    "div",
    { class: "lp-mini lp-photos" },
    tile("shelf", 1, "Shelf"),
    tile("box", 2, "Tool box"),
    tile("key", 3, "Spare keys"),
    tile("sofa", 1, "Sofa"),
  );
}

function quickArt() {
  const line = (name, qty) =>
    h("div", { class: "lp-bulk-row" }, h("span", { class: "lp-bulk-name" }, name), h("span", { class: "lp-bulk-qty" }, qty));
  return h(
    "div",
    { class: "lp-mini lp-bulk" },
    line("Batteries AA", "× 8"),
    line("Picture hooks", "× 12"),
    line("Torch", "× 1"),
    h(
      "div",
      { class: "lp-pill-row" },
      h("span", { class: "lp-pill" }, "Move 3 items"),
      h("span", { class: "lp-pill lp-pill-warm" }, "2 without a place yet"),
    ),
  );
}

function editArt() {
  const field = (label, value) =>
    h("div", { class: "lp-field" }, h("span", {}, label), h("strong", {}, value));
  return h(
    "div",
    { class: "lp-mini lp-edit" },
    field("Name", "Winter blanket"),
    field("How many", "2"),
    field("Notes", "Blue wool, washed in October"),
    h("div", { class: "lp-pill-row" }, chip("bedding"), chip("winter"), chip("spare room")),
    field("Kept in", "Spare room › Under the bed"),
  );
}

// ---------- hero phone ----------
function phone() {
  return h(
    "div",
    { class: "lp-phone reveal", "aria-hidden": "true" },
    h(
      "div",
      { class: "lp-phone-screen" },
      h("div", { class: "lp-phone-notch" }),
      h("div", { class: "lp-phone-crumbs" }, chip("Home"), h("span", {}, "›"), chip("Bedroom"), h("span", {}, "›"), chip("Wardrobe")),
      h("div", { class: "lp-phone-hero-photo" }, icon("box", 56)),
      h("h4", {}, "Winter blanket"),
      h("p", {}, "2 in the Top shelf"),
      h("div", { class: "lp-phone-map" }, mapArt()),
      h("div", { class: "lp-phone-btn" }, icon("pin", 20), "Show me where"),
    ),
  );
}

// ---------- sections ----------
function nav() {
  return h(
    "header",
    { class: "lp-nav" },
    h(
      "div",
      { class: "lp-nav-in" },
      h(
        "a",
        { class: "lp-brand", href: "welcome.html", "aria-label": "Find My Item" },
        h("img", { src: "favicon.svg", alt: "", width: "30", height: "30" }),
        h("span", {}, "Find My Item"),
      ),
      h(
        "nav",
        { class: "lp-links", "aria-label": "Sections" },
        h("a", { href: "#features" }, "Features"),
        h("a", { href: "#everyone" }, "For everyone"),
        h("a", { href: "#privacy" }, "Privacy"),
      ),
      h(
        "div",
        { class: "lp-nav-cta" },
        h("a", { class: "lp-signin", href: "login.html" }, "Sign in"),
        cta("Get started", "signup.html", "primary", "lp-btn-small lp-needs-signup"),
      ),
    ),
  );
}

function hero() {
  return h(
    "section",
    { class: "lp-hero" },
    h(
      "div",
      { class: "lp-hero-copy" },
      h("p", { class: "lp-eyebrow reveal" }, "Your home, finally organised"),
      h("h1", { class: "reveal" }, "Never lose track of where things are."),
      h(
        "p",
        { class: "lp-lead reveal" },
        "Find My Item remembers where everything is kept: every room, cabinet, shelf and box. Search for it, scan it or see it on a 3D map of your home.",
      ),
      h(
        "div",
        { class: "lp-hero-cta reveal" },
        cta("Create free account", "signup.html", "primary", "lp-needs-signup"),
        cta("Sign in", "login.html", "ghost"),
      ),
      h("p", { class: "lp-fine reveal" }, "Large text, simple words and a private account for each person."),
    ),
    phone(),
  );
}

function features() {
  return h(
    "section",
    { class: "lp-section", id: "features" },
    h(
      "div",
      { class: "lp-head reveal" },
      h("p", { class: "lp-eyebrow" }, "Everything in one place"),
      h("h2", {}, "All the ways to find what you own."),
      h("p", { class: "lp-lead" }, "Eight things that make “where did I put it?” a thing of the past."),
    ),
    h(
      "div",
      { class: "lp-grid" },
      card(7, "Find anything in seconds", "Type a word and see every match with its full path, from floor to shelf, and a photo so you know it is the right one.", searchArt()),
      card(5, "A 3D map of your home", "Turn your home around, switch floors and zoom in. A glowing pin drops onto the exact shelf or cabinet where the item lives.", mapArt(), "lp-card-map"),
      card(5, "Draw your floor plan", "Drag rooms onto a grid, add doors and stairs, then place shelves, tables, sofas, beds and wardrobes right inside each room.", planArt(), "lp-card-plan"),
      card(7, "Places inside places", "Room, cabinet, shelf, box, as deep as you like. Loft, wall and floor cabinets each get their own icon and a “how to find it” hint.", treeArt()),
      card(6, "A QR label for every place", "Print a label, stick it on the cabinet and scan it with the camera to open that place. Labels never go out of date, even if you move house data around.", qrArt()),
      card(6, "Photos everywhere", "Add photos to any place or item and browse them in a gallery. Small thumbnails are made for you, so lists are quick and easy to recognise.", photosArt()),
      card(6, "Add fast, place later", "Add many items in one go, move a whole batch to a new place, or keep items “without a place” until you have time to sort them.", quickArt()),
      card(6, "Edit anything, any time", "Fix a name, change how many you have, add notes and tags, or move an item to another place. Everything stays in sync.", editArt()),
    ),
  );
}

function steps() {
  const step = (n, title, text, icn) =>
    h(
      "li",
      { class: "lp-step reveal" },
      h("span", { class: "lp-step-n" }, String(n)),
      h("span", { class: "lp-step-icon" }, icon(icn, 30)),
      h("h3", {}, title),
      h("p", {}, text),
    );
  return h(
    "section",
    { class: "lp-section lp-steps-section", id: "how" },
    h("div", { class: "lp-head reveal" }, h("p", { class: "lp-eyebrow" }, "How it works"), h("h2", {}, "Three easy steps.")),
    h(
      "ol",
      { class: "lp-steps" },
      step(1, "Add your places", "Start with a room, then add cabinets, shelves and boxes inside it.", "door"),
      step(2, "Put your things in", "Type a name, add a photo if you like, and choose where it is kept.", "plus"),
      step(3, "Search or scan", "Ask “where is it?” by typing, or scan the label on the cabinet.", "search"),
    ),
  );
}

function everyone() {
  const demo = h(
    "div",
    { class: "lp-demo lp-demo-0" },
    h("div", { class: "lp-demo-row" }, thumb("box", 1), h("div", {}, h("strong", {}, "Passport"), h("span", {}, "Bedroom › Wardrobe › Top shelf"))),
    h("button", { type: "button", class: "lp-demo-btn", tabindex: "-1" }, "Show me where"),
  );
  const sizes = [
    ["Normal text", "size-0", "lp-demo-0"],
    ["Large text", "size-1", "lp-demo-1"],
    ["Extra large text", "size-2", "lp-demo-2"],
  ];
  const buttons = sizes.map(([label, cls, demoClass], i) => {
    const b = h(
      "button",
      {
        type: "button",
        class: `size-btn ${cls}`,
        "aria-label": label,
        "aria-pressed": i === 0 ? "true" : "false",
        onclick: () => {
          demo.className = `lp-demo ${demoClass}`;
          buttons.forEach((x) => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
        },
      },
      "A",
    );
    return b;
  });
  const point = (icn, text) => h("li", {}, icon(icn, 22), h("span", {}, text));
  return h(
    "section",
    { class: "lp-section lp-split", id: "everyone" },
    h(
      "div",
      { class: "lp-split-copy reveal" },
      h("p", { class: "lp-eyebrow" }, "Made for the whole family"),
      h("h2", {}, "Easy for grandma. Pleasant for everyone."),
      h("p", { class: "lp-lead" }, "Big buttons, big text and plain words. Try the size buttons: they work on every page of the app."),
      h(
        "ul",
        { class: "lp-points" },
        point("eye", "Three text sizes, remembered on each device"),
        point("pin", "A “You are here” trail on every page"),
        point("trash", "Always asks before deleting anything"),
        point("map", "Light and dark mode that follow your phone"),
      ),
    ),
    h("div", { class: "lp-demo-wrap reveal" }, h("div", { class: "text-size lp-demo-sizes" }, buttons), demo),
  );
}

function privacy() {
  const tile = (icn, title, text) =>
    h("div", { class: "lp-trust reveal" }, h("span", { class: "lp-trust-icon" }, icon(icn, 26)), h("h3", {}, title), h("p", {}, text));
  return h(
    "section",
    { class: "lp-section", id: "privacy" },
    h("div", { class: "lp-head reveal" }, h("p", { class: "lp-eyebrow" }, "Private by design"), h("h2", {}, "Your things are your business.")),
    h(
      "div",
      { class: "lp-trust-grid" },
      tile("lock", "A private account each", "Sign up with your email and a 6-digit code. Nobody else can open your items, places or photos."),
      tile("eyeOff", "Even admins can’t peek", "Administrators can manage accounts, but never read what is inside them."),
      tile("download", "Yours to take", "Download a copy of your data at any time, or delete your account whenever you want."),
      tile("home", "Runs where you choose", "Use it on any phone, tablet or computer. Run it at home or in a single Docker container."),
    ),
  );
}

function finale() {
  return h(
    "section",
    { class: "lp-final reveal" },
    h("h2", {}, "Find it once. Never search again."),
    h("p", {}, "Create your free account in a minute and put the first room on the map."),
    h("div", { class: "lp-hero-cta lp-center" }, cta("Create free account", "signup.html", "light", "lp-needs-signup"), cta("Sign in", "login.html", "outline")),
  );
}

function footer() {
  return h(
    "footer",
    { class: "lp-footer" },
    h("span", {}, "© Find My Item"),
    h("nav", { "aria-label": "Account" }, h("a", { href: "login.html" }, "Sign in"), h("a", { href: "signup.html", class: "lp-needs-signup" }, "Create account"), h("a", { href: "forgot.html" }, "Forgot password")),
  );
}

// ---------- start ----------
function render() {
  fill(root, nav(), h("main", { class: "lp-main" }, hero(), features(), steps(), everyone(), privacy(), finale()), footer());
  startReveal();
}

function startReveal() {
  const items = [...document.querySelectorAll(".reveal")];
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calm || !("IntersectionObserver" in window)) return; // everything stays visible
  document.documentElement.classList.add("lp-motion");
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      }
    },
    { threshold: 0.12, rootMargin: "0px 0px -6% 0px" },
  );
  items.forEach((el) => io.observe(el));
}

render();

// Signed-in visitors skip this page; if sign-ups are closed, hide the sign-up buttons.
api.auth
  .status()
  .then((status) => {
    if (status.authenticated) {
      location.replace("index.html");
      return;
    }
    if (status.signups_open === false) {
      document.querySelectorAll(".lp-needs-signup").forEach((el) => {
        el.hidden = true;
      });
    }
  })
  .catch(() => {
    /* server unreachable: the page still reads fine, the buttons just lead to the sign-in page */
  });
