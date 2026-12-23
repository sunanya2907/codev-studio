// Browser journeys: a real headless Chromium using the generated site like a person does, while it runs in the sandbox with its
// temporary database. Plain JavaScript; the only dependency is playwright-core, which is installed in the SANDBOX IMAGE
// (sandbox/Dockerfile), never in the generated project.
//
// Why: the HTTP journeys (journeys.mjs) prove the API. They cannot see a login page nobody can leave, a cart that forgets its
// items when the page changes, a dialog without a close button, or a checkout that empties the cart before the order exists.
//
// How things are found: the prompts (lib/quality.ts) ask every build for machine-readable markers, so wording does not matter:
//   data-cart-add="<product id>"  data-cart-count  data-cart-line="<product id>"  data-cart-qty  data-cart-remove
//   data-checkout-submit  data-close  data-back
// Markers come first; roles and text are the fallback. A check that had to use the fallback and fails is only "medium" (reported,
// never blocking) and says so: a different wording must not cost a repair round or a refund.
//
// Every check returns { id, title, severity, status: "pass"|"fail"|"skip", route?, evidence?, group: "browser" }.
// "skip" = it could not judge, always with a reason. It is never a false pass.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { contractShape, fieldOf, fillShape, findModel, ident, lit, parsePrismaSchema, rowInserter, valueFor } from "./journeys.mjs";

export const MAX_SHOTS = 6;
export const MAX_SHOT_CHARS = 400_000; // all screenshots together, base64
const WAIT = 5_000; // longest wait for something that should appear
const PART = 45_000; // longest time for one part of the run (one login page, the cart, the checkout ...)
const VIEWPORT = { width: 1100, height: 760 };
// An App build (lib/app-mode.ts: its tab bar file carries this marker) is tested the way it is used: at phone size, with touch.
export const PHONE_VIEWPORT = { width: 390, height: 844 };
const APP_TABBAR_PATH = "components/AppTabBar.tsx";
const APP_MARKER = "Build_Core app tab bar";
export const isAppBuild = (files) => files.some((f) => f.path === APP_TABBAR_PATH && String(f.content).includes(APP_MARKER));
/** The browser window of a check: a desktop window, or a phone for an App build. */
export const contextOptions = (phone) => ({
  ...(phone ? { viewport: PHONE_VIEWPORT, isMobile: true, hasTouch: true } : { viewport: VIEWPORT }),
  serviceWorkers: "block",
  acceptDownloads: false,
  reducedMotion: "reduce",
});
const rand = () => randomBytes(4).toString("hex");
const pw = () => `Br-${rand()}${rand()}-Aa1!`;
const short = (v, n = 200) => (String(v).length > n ? String(v).slice(0, n) + "..." : String(v));
/** The promise's value, or null when it fails or takes longer than `ms`: a page whose code never ends must not stop the run. */
const within = (promise, ms) => {
  let timer;
  return Promise.race([Promise.resolve(promise).catch(() => null), new Promise((r) => { timer = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(timer));
};

// ---------------------------------------------------------------- what the project contains

const AUTH_PAGES = ["/login", "/register", "/forgot-password", "/reset-password", "/admin/login"];

// ---------------------------------------------------------------- proof screenshots (Phase 4b)
// A site that passed gets a few screenshots of its main pages as proof for its documents. JPEG, the visible part of the page only.
export const MAX_PROOF = 5;
export const MAX_PROOF_CHARS = 900_000; // all proof screenshots together, base64 (about 650 KB of JPEG)
const PROOF_VIEWPORT = { width: 1280, height: 800 };
const LISTINGS = ["/products", "/shop", "/store", "/catalog", "/menu", "/services", "/courses", "/classes", "/doctors", "/rooms", "/events", "/listings", "/properties", "/jobs", "/plans", "/blog"];
const BOOKINGS = ["/cart", "/checkout", "/book", "/booking", "/appointments", "/reserve", "/contact"];

/** The pages worth a screenshot: home, a listing, sign-in, cart or booking, sign-up. Only pages without [parameters]. */
export function pickProofRoutes(routes) {
  const fixed = routes.filter((r) => !r.includes("["));
  const out = [];
  const add = (r) => r && fixed.includes(r) && !out.includes(r) && out.push(r);
  add("/");
  add(LISTINGS.find((r) => fixed.includes(r)) ?? fixed.find((r) => r !== "/" && !AUTH_PAGES.includes(r) && !/^\/(admin|account|dashboard|profile|settings|orders)(\/|$)/.test(r)));
  add(fixed.includes("/login") ? "/login" : "/register");
  add(BOOKINGS.find((r) => fixed.includes(r)));
  add(fixed.includes("/register") ? "/register" : "/admin/login");
  return out.slice(0, MAX_PROOF);
}

export const proofTitle = (route) => (route === "/" ? "Home" : route.split("/").filter(Boolean).map((s) => s.replace(/[-_]+/g, " ")).join(" / ").replace(/^./, (c) => c.toUpperCase()));

/** Screenshots of `routes` in a fresh window of `browser`; a page that does not open is left out. Never throws. */
export async function proofShots(browser, base, routes, { deadline = Date.now() + 25_000 } = {}) {
  const out = [];
  let used = 0;
  let ctx = null;
  try {
    ctx = await browser.newContext({ viewport: PROOF_VIEWPORT, serviceWorkers: "block", acceptDownloads: false, reducedMotion: "reduce" });
    await ctx.route((url) => /^(https?|wss?):$/.test(url.protocol) && url.origin !== new URL(base).origin, (r) => r.abort());
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.dismiss().catch(() => {}));
    for (const route of routes) {
      if (Date.now() > deadline - 3_000 || out.length >= MAX_PROOF) break;
      const res = await page.goto(base + route, { waitUntil: "load", timeout: 10_000 }).catch(() => null);
      if (!res || res.status() >= 400) continue;
      await page.waitForLoadState("networkidle", { timeout: 2_500 }).catch(() => {});
      if (await page.evaluate(() => /Application error: a (server|client)-side exception/.test(document.body?.innerText || "")).catch(() => true)) continue;
      const jpg = await page.screenshot({ type: "jpeg", quality: 60, timeout: 5_000 }).catch(() => null);
      if (!jpg) continue;
      const b64 = jpg.toString("base64");
      if (used + b64.length > MAX_PROOF_CHARS) break;
      used += b64.length;
      out.push({ route, title: proofTitle(route), jpg: b64 });
    }
  } catch {
    // proof is a bonus: a browser problem here never changes the verdict
  } finally {
    await ctx?.close().catch(() => {});
  }
  return out;
}

/** Page routes of the project: "/products/[id]" style templates. */
export function pageRoutes(files) {
  const out = [];
  for (const f of files) {
    const m = /^app\/(.*?)\/?page\.(tsx|jsx|ts|js)$/.exec(f.path);
    if (!m) continue;
    const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
    if (!segs.some((s) => s.startsWith("@"))) out.push("/" + segs.join("/"));
  }
  return [...new Set(out)].sort();
}

/** Does the AI-written UI code use this marker at all? Then a place without it is really missing it. (The platform's own components always have theirs.) */
const PLATFORM_UI = new Set(["components/AuthShell.tsx", "components/admin/ImageUpload.tsx", "components/PwaRegister.tsx"]);
export const usesMarker = (files, marker) => files.some((f) => /^(app|components|src)\//.test(f.path) && !PLATFORM_UI.has(f.path) && /\.(tsx|jsx)$/.test(f.path) && f.content.includes(marker));

/**
 * The severity rule. `weak` lists the markers that were missing (the check looked at text and roles instead): a failure is then
 * at most "medium", and the evidence says why.
 */
export function finding({ id, title, severity, status, route, evidence, weak = [] }) {
  const out = { id, title, severity, status, group: "browser" };
  if (route) out.route = route;
  let text = evidence;
  if (status === "fail" && weak.length) {
    if (severity === "high" || severity === "critical") out.severity = "medium";
    text = `${evidence ?? ""} (no ${[...new Set(weak)].join(" / ")} marker; found by text)`.trim();
  }
  if (text) out.evidence = short(text, 600);
  return out;
}

/** Keeps at most MAX_SHOTS screenshots and MAX_SHOT_CHARS of base64 in total. */
export function addShot(shots, shot) {
  const used = shots.reduce((n, s) => n + s.png.length, 0);
  if (shots.length >= MAX_SHOTS || !shot.png || used + shot.png.length > MAX_SHOT_CHARS) return false;
  shots.push(shot);
  return true;
}

// ---------------------------------------------------------------- starting Chromium

async function loadPlaywright() {
  const dir = process.env.RUNNER_PLAYWRIGHT; // a folder that contains node_modules/playwright-core (local runs)
  if (process.env.RUNNER_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.RUNNER_BROWSERS_PATH;
  const req = createRequire(dir ? path.join(path.resolve(dir), "x.js") : import.meta.url);
  return req("playwright-core");
}

/** { browser } or { missing } (not installed). Throws when Chromium is installed but does not start, or when the chosen browser is not there. */
async function launch(base) {
  let pw;
  try {
    pw = await loadPlaywright();
  } catch {
    return { missing: "no browser in this sandbox" };
  }
  const env = {};
  for (const k of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LOCALAPPDATA", "LANG"]) if (process.env[k]) env[k] = process.env[k];
  // RUNNER_BROWSER_CHANNEL=msedge | chrome: the browser installed on this machine instead of the downloaded one (local runs). That one is
  // signed. The download is not: on Windows a virus scanner can slow down every start of it, and Smart App Control can block it.
  const channel = process.env.RUNNER_BROWSER_CHANNEL?.trim() || undefined;
  const start = () =>
    pw.chromium.launch({
      headless: true,
      channel,
      env,
      timeout: 20_000,
      // Chromium's own sandbox needs kernel features a container does not give a normal user. Only the throw-away container turns
      // it off (ENV in sandbox/Dockerfile); on a real machine it stays on.
      chromiumSandbox: process.env.RUNNER_BROWSER_NO_SANDBOX !== "1",
      args: ["--disable-dev-shm-usage", `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE ${new URL(base).hostname}`],
    });
  try {
    // the very first start on a machine can be slow (cold disk, virus scanner): one more try
    return { browser: await start().catch((e) => (/Timeout/.test(String(e?.message)) ? start() : Promise.reject(e))) };
  } catch (e) {
    // a wrong setting must be seen: it is not the same as a sandbox without a browser
    if (channel && /is not found at|Unsupported .*channel/i.test(String(e?.message))) throw new Error(`RUNNER_BROWSER_CHANNEL=${channel}: this browser is not installed here`);
    if (/Executable doesn't exist|ENOENT/.test(String(e?.message))) return { missing: "no browser in this sandbox" };
    throw e;
  }
}

// ---------------------------------------------------------------- functions that run INSIDE the page

/** Installs window.__bc: the finders shared by all checks. Runs before the site's own code on every page. */
function pageTools() {
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (typeof el.checkVisibility === "function") return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    return getComputedStyle(el).visibility !== "hidden";
  };
  const label = (el) => `${el.getAttribute("aria-label") || ""} ${el.innerText || el.textContent || ""} ${el.getAttribute("title") || ""}`.replace(/\s+/g, " ").trim();
  const CLICKABLE = "button,[role=button],a[href],input[type=submit],input[type=button]";
  const ADD = /\badd(ed)?\s*(to|in)\s*(the\s*|my\s*|your\s*)?(cart|bag|basket)\b|^\s*\+?\s*add\s*$|\badd\b.*\b(cart|bag|basket)\b/i;

  const BUY = /\badd\b|\bbuy\b|\border now\b|warenkorb|kaufen|panier|acheter|carrito|comprar|carrello|acquista/i;

  /** Visible ones first, then those that only show while the mouse is over their card ("opacity-0 group-hover:opacity-100"). */
  const clickable = (els) => {
    const list = [...els];
    const onHover = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width >= 2 && r.height >= 2 && s.visibility !== "hidden" && s.pointerEvents !== "none";
    };
    return [...list.filter(visible), ...list.filter((e) => !visible(e) && onHover(e))];
  };
  const adds = () => {
    const marked = clickable(document.querySelectorAll("[data-cart-add]"));
    if (marked.length) return { weak: false, list: marked };
    return { weak: true, list: clickable(document.querySelectorAll(CLICKABLE)).filter((b) => ADD.test(label(b))) };
  };
  /** The smallest visible elements whose text contains `name`. */
  const named = (name) => {
    const all = [...document.querySelectorAll("body *")].filter((e) => !/^(SCRIPT|STYLE|TEMPLATE)$/.test(e.tagName) && (e.textContent || "").includes(name));
    return all.filter((e) => ![...e.children].some((c) => (c.textContent || "").includes(name)) && visible(e));
  };
  const numberIn = (s) => {
    const m = /\d+/.exec(String(s || "").replace(/,/g, ""));
    return m ? Number(m[0]) : null;
  };

  const bc = {
    visible,
    /** Button that puts this product into the cart: by marker value, or the nearest button around the product's name. */
    findAdd(id, name) {
      const { weak: byText, list: all } = adds();
      const exact = all.find((b) => b.getAttribute("data-cart-add") === id);
      if (exact) return { el: exact, weak: false };
      // a button marked with ANOTHER product's id (related products) is not this product's button
      const list = all.filter((b) => /^(true)?$/.test(b.getAttribute("data-cart-add") || ""));
      const weak = byText || list.length < all.length;
      // a box with another test product is a list of cards: while this card says "Added", its neighbour's button must not be taken
      const others = (window.__bcProducts || []).filter((n) => n !== name);
      const isList = (box) => others.some((n) => (box.textContent || "").includes(n));
      for (const start of named(name)) {
        for (let box = start; box && box !== document.documentElement && !isList(box); box = box.parentElement) {
          const inside = list.filter((b) => box.contains(b));
          if (inside.length) return { el: inside[0], weak, many: inside.length };
        }
      }
      // other words ("Quick add", "Buy now", another language): a guess, the cart shows whether it was right
      for (const start of named(name)) {
        for (let box = start; box && box !== document.body && !isList(box); box = box.parentElement) {
          const guess = clickable(box.querySelectorAll(CLICKABLE)).filter((b) => BUY.test(label(b)) && !b.closest("nav,header,footer") && !/^\/(cart|checkout|orders)\b/.test(b.getAttribute("href") || ""));
          if (guess.length === 1) return { el: guess[0], weak: true, many: 1 };
          if (guess.length) break; // several products: whose button is it?
        }
      }
      return { el: null, weak, many: 0 };
    },
    /** A button in the product's card that is of no known other kind: perhaps "Add to cart" in words nobody expected. */
    unknownButton(name) {
      const known = /view|detail|guide|wish|favou?rite|\blike\b|save|share|compare|close|remove|review|\bsee\b|^\s*[-+\u2212]\s*$/i;
      for (const start of named(name)) {
        for (let box = start.parentElement; box && !box.matches("body,main,ul,ol"); box = box.parentElement) {
          const b = clickable(box.querySelectorAll("button,[role=button]")).find((x) => !known.test(label(x)));
          if (b) return label(b).slice(0, 40) || "(no text)";
        }
      }
      return null;
    },
    /** What the shop wants to know before "Add to cart" (size, colour): the first free option of every group without a choice. */
    openChoices(id, name) {
      const SIZE = /^(one size|x{0,3}[sl]|m|\d{1,3}(\.\d)?\s?(cm|mm|ml|kg|g|l|oz|in|")?)$/i;
      const button = bc.findAdd(id, name).el;
      for (let box = button && button.parentElement; box && box !== document.body; box = box.parentElement) {
        if (box.querySelectorAll("[data-cart-add]").length > 1) break; // other products
        const groups = new Map();
        const put = (key, e, chosen) => {
          const g = groups.get(key) || { chosen: false, free: null };
          g.chosen = g.chosen || chosen;
          if (!g.free && !e.disabled && e.getAttribute("aria-disabled") !== "true") g.free = e;
          groups.set(key, g);
        };
        for (const e of box.querySelectorAll("input[type=radio]")) put("radio " + e.name, e, e.checked);
        for (const e of box.querySelectorAll("[role=radio]")) put(e.closest("[role=radiogroup]") || e.parentElement, e, e.getAttribute("aria-checked") === "true");
        for (const e of box.querySelectorAll("button[aria-pressed]")) put(e.parentElement, e, e.getAttribute("aria-pressed") === "true");
        for (const e of box.querySelectorAll("select")) put(e, e, !!e.value);
        for (const e of box.querySelectorAll("button")) if (!e.hasAttribute("aria-pressed") && !e.hasAttribute("role") && SIZE.test(label(e))) put(e.parentElement, e, false);
        const free = [...groups.values()].filter((g) => !g.chosen && g.free).map((g) => g.free);
        if (free.length) return free;
        if (box.matches("main,[role=main]")) break;
      }
      return [];
    },
    /** "Please choose a size": what the page says when a choice is missing. */
    asks() {
      const hit = [...document.querySelectorAll("body *")].find((e) => !e.children.length && visible(e) && /\b(choose|select|pick)\b.{0,30}\b(size|colou?r|option|variant|flavou?r|style)/i.test(e.textContent || ""));
      return hit ? hit.textContent.trim().slice(0, 100) : null;
    },
    named: (name) => named(name)[0] || null,
    shows: (name) => named(name).length > 0,
    /** The cart badge: { found, weak, count }. */
    badge() {
      const marked = [...document.querySelectorAll("[data-cart-count]")];
      if (marked.length) {
        const m = marked.find(visible) || marked[0];
        return { found: true, weak: false, count: numberIn(m.textContent) ?? numberIn(m.getAttribute("data-cart-count")) ?? 0 };
      }
      const link = [...document.querySelectorAll('a[href="/cart"],a[href^="/cart?"],button[aria-label*="cart" i]')].find((a) => visible(a) && a.closest("nav,header"));
      return link ? { found: true, weak: true, count: numberIn(link.textContent) ?? numberIn(link.getAttribute("aria-label")) ?? 0 } : { found: false, weak: true, count: null };
    },
    /** One line of the cart page. onlyMarked = this /cart marks its lines, so the same product elsewhere ("You may also like") is not one. */
    line(id, name, others, onlyMarked) {
      const marked = [...document.querySelectorAll("[data-cart-line]")].filter(visible);
      const hit = marked.find((l) => l.getAttribute("data-cart-line") === id) || marked.find((l) => (l.textContent || "").includes(name));
      if (hit) return { el: hit, weak: false };
      if (onlyMarked) return { el: null, weak: false };
      // no marker: the largest box around the name that has buttons and does not contain another product
      for (const start of named(name)) {
        if (start.closest("[role=status],[role=alert]")) continue; // a message about the product
        let best = null;
        for (let box = start; box && box !== document.body; box = box.parentElement) {
          if ((others || []).some((o) => (box.textContent || "").includes(o))) break;
          if (box.matches("main,[role=main]")) break;
          if ([...box.querySelectorAll(CLICKABLE)].some((b) => b.hasAttribute("data-cart-add") || ADD.test(label(b)))) break; // a product card
          if (box.querySelector("button,input,select")) {
            best = box;
            break;
          }
        }
        if (best) return { el: best, weak: true };
      }
      return { el: null, weak: !marked.length };
    },
    lineCount: () => [...document.querySelectorAll("[data-cart-line]")].filter(visible).length,
    /** Quantity and its buttons inside a cart line. */
    stepper(line) {
      const marked = line.querySelector("[data-cart-qty]");
      const box = marked || line;
      const input = box.matches("input,select") ? box : box.querySelector("input[type=number],input[inputmode=numeric],select");
      const buttons = [...box.querySelectorAll("button")].filter(visible);
      const plus = buttons.find((b) => /^\s*\+\s*$|increase|increment|one more|\bplus\b/i.test(label(b))) || (marked && buttons.length >= 2 ? buttons[buttons.length - 1] : null);
      const minus = buttons.find((b) => /^\s*[-\u2212\u2013]\s*$|decrease|decrement|one less|\bminus\b/i.test(label(b))) || (marked && buttons.length >= 2 ? buttons[0] : null);
      let qty = input ? numberIn(input.value) : null;
      if (qty === null && marked) qty = numberIn(marked.innerText) ?? numberIn(marked.getAttribute("data-cart-qty"));
      if (qty === null && plus && minus) {
        // the number written between the two buttons
        const all = [...line.querySelectorAll("*")].filter((e) => !e.children.length && /^\s*\d+\s*$/.test(e.textContent || ""));
        const between = all.find((e) => minus.compareDocumentPosition(e) & 4 && plus.compareDocumentPosition(e) & 2);
        qty = between ? numberIn(between.textContent) : null;
      }
      return { weak: !marked, qty, plus, minus };
    },
    removeButton(line) {
      const marked = line.querySelector("[data-cart-remove]");
      if (marked) return { el: marked, weak: false };
      return { el: [...line.querySelectorAll("button")].find((b) => visible(b) && /remove|delete|trash/i.test(label(b))) || null, weak: true };
    },
    backButton(root) {
      const marked = [...root.querySelectorAll("[data-back]")].find(visible);
      if (marked) return { el: marked, weak: false };
      const back = /^\s*(\u2190\s*)?(go\s+)?back\b/i;
      return { el: [...root.querySelectorAll("button,a")].find((b) => visible(b) && (back.test(b.innerText || "") || back.test(b.getAttribute("aria-label") || ""))) || null, weak: true };
    },
    closeButton(root) {
      const marked = [...root.querySelectorAll("[data-close]")].find(visible);
      if (marked) return { el: marked, weak: false };
      const el = [...root.querySelectorAll("button,[role=button]")].find((b) => visible(b) && (/\b(close|dismiss)\b/i.test(b.getAttribute("aria-label") || b.getAttribute("title") || "") || /^\s*(x|\u00d7|\u2715|\u2716|close)\s*$/i.test(b.innerText || "")));
      return { el: el || null, weak: true };
    },
    /** The button of an open confirm dialog that says yes, never the one that cancels. Null when that is not clear. */
    confirmButton() {
      const no = /\b(no|not|cancel|keep|close|dismiss|back|abort|nein|abbrechen|behalten|annuler|non|cancelar|annulla)\b|^\s*(x|\u00d7|\u2715|\u2716)\s*$/i;
      const yes = /\b(yes|remove|delete|confirm|ok|clear|ja|entfernen|oui|supprimer|eliminar|elimina)\b|l\u00f6schen|s\u00ed\b/i;
      const all = [...new Set(bc.opened().flatMap((o) => [...o.querySelectorAll("button,[role=button]")]))].filter((b) => visible(b) && !b.disabled && !b.matches("[data-close]") && label(b) && !no.test(label(b)));
      const sure = all.filter((b) => yes.test(label(b)));
      return sure[sure.length - 1] || (all.length === 1 ? all[0] : null);
    },
    /** A "please log in" link that belongs to the page: the Login link of the navbar does not send a visitor anywhere. */
    loginLink() {
      const main = document.querySelector("main,[role=main]");
      const own = (a) => /[?&](next|redirect|return|callback)\w*=/i.test(a.getAttribute("href")) || (main ? main.contains(a) : !a.closest("nav,header,footer"));
      return [...document.querySelectorAll('a[href^="/login"]')].find((a) => visible(a) && own(a)) || null;
    },
    /** The form with the password field: a search form in the header has a submit button too. */
    loginForm() {
      const pass = [...document.querySelectorAll("input[type=password]")].find(visible) || null;
      const form = pass && pass.closest("form");
      if (!form) return { pass, email: null, submit: null };
      const fields = [...form.querySelectorAll("input")].filter(visible);
      const submits = [...form.querySelectorAll("button,input[type=submit]")].filter((b) => visible(b) && b.type === "submit");
      return {
        pass,
        email: fields.find((i) => i.type === "email" || /e-?mail/i.test(i.name || "")) || fields.find((i) => i.type === "text") || null,
        submit: submits.find((b) => /log\s?in|sign\s?in|continue|submit/i.test(label(b))) || submits[0] || null,
      };
    },
    /** Covers (nearly) the whole window and takes clicks: a dialog's root or its dark backdrop. */
    covers(el) {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return visible(el) && s.pointerEvents !== "none" && Number(s.opacity) > 0.02 && !(Number(s.zIndex) < 0) && r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9;
    },
    overlays() {
      const list = [];
      for (const el of document.querySelectorAll("body *")) {
        const dialog = el.matches("[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]");
        if (dialog) {
          const r = el.getBoundingClientRect();
          if (visible(el) && r.right > 5 && r.left < innerWidth - 5 && r.bottom > 5 && r.top < innerHeight - 5) list.push(el);
        } else if (getComputedStyle(el).position === "fixed" && bc.covers(el)) list.push(el);
      }
      return list;
    },
    remember() {
      bc.known = new Set(bc.overlays());
    },
    /** Dialogs that opened since remember(). */
    opened: () => bc.overlays().filter((e) => !(bc.known && bc.known.has(e))),
    scrollLocked() {
      const locked = (e) => /hidden|clip/.test(getComputedStyle(e).overflowY);
      return locked(document.body) || locked(document.documentElement) || getComputedStyle(document.body).position === "fixed";
    },
    /** A point on the dark backdrop (outside the dialog's panel), or null when the dialog fills the window. */
    backdropPoint() {
      const open = bc.opened();
      const w = innerWidth;
      const h = innerHeight;
      for (const [x, y] of [[8, h - 8], [w - 8, h - 8], [8, h / 2], [w - 8, h / 2], [8, 8], [w - 8, 8], [w / 2, h - 8], [w / 2, 8]]) {
        const hit = document.elementFromPoint(x, y);
        if (hit && bc.covers(hit) && open.some((o) => o === hit || o.contains(hit) || (o.parentElement && o.parentElement.contains(hit)))) return { x, y };
      }
      return null;
    },
    /** Buttons that may open a dialog, most likely ones first. Never submits, links, cart actions or Log out. */
    openers() {
      const likely = /quick\s*view|clear|empty|delete|cancel|filter|menu|size guide|details|preview|zoom|share|contact|book|edit|new\b|search/i;
      const list = [...document.querySelectorAll("button,[role=button]")].filter((b) => {
        if (!visible(b) || b.disabled || b.type === "submit" || b.closest("form")) return false;
        if (b.matches("[data-cart-add],[data-cart-remove],[data-close],[data-back],[data-checkout-submit]") || b.closest("[data-cart-qty]")) return false;
        return !/log\s*out|sign\s*out|add to|remove|checkout|^\s*[-+\u2212]\s*$|increase|decrease/i.test(label(b));
      });
      const score = (b) => (b.getAttribute("aria-haspopup") === "dialog" ? 2 : 0) + (likely.test(label(b)) ? 1 : 0);
      const seen = new Set();
      return list
        .map((b) => ({ b, text: label(b).slice(0, 60), s: score(b) }))
        .sort((a, c) => c.s - a.s)
        .filter((x) => !seen.has(x.text) && seen.add(x.text));
    },
    hydrated: () => {
      const b = document.querySelector("button,a,input,main");
      if (!b) return !!document.body && !!document.body.innerText.trim(); // an empty page is still loading
      return Object.keys(b).some((k) => k.startsWith("__reactProps") || k.startsWith("__reactFiber"));
    },
  };
  window.__bc = bc;
}

// ---------------------------------------------------------------- the run

/**
 * Runs every browser check against the site at `base`.
 * Returns { available, reason?, browser: checks[], shots: [{ id, route, png }] }; available = false when there is no Chromium.
 */
export async function runBrowser({ base, files, sql = null, budgetMs = 90_000 }) {
  const t0 = Date.now();
  const checks = [];
  const shots = [];
  const left = () => budgetMs - (Date.now() - t0);
  const routes = pageRoutes(files);
  const has = (r) => routes.includes(r);
  const schema = parsePrismaSchema(files.find((f) => f.path === "prisma/schema.prisma")?.content ?? "");
  const strong = (marker) => usesMarker(files, marker);
  const phone = isAppBuild(files);
  const wide = new Map(); // route -> page width, App builds only: a screen wider than the phone scrolls sideways

  let proof = [];
  const started = await launch(base);
  if (started.missing) return { available: false, reason: started.missing, browser: [], shots: [], proof: [] };
  const { browser } = started;

  const pageProblems = new Map(); // route -> { crash, errors[] }
  const visited = new Set();
  const testProducts = []; // names of the products that shopFlow() adds
  const templateOf = (pathname) => {
    if (has(pathname)) return pathname;
    const segs = pathname.split("/");
    return routes.find((r) => { const t = r.split("/"); return t.length === segs.length && t.every((x, i) => x === segs[i] || x.startsWith("[")); }) ?? pathname;
  };
  const where = (page) => new URL(page.url()).pathname.replace(/\/+$/, "") || "/";

  async function newPage() {
    const context = await browser.newContext(contextOptions(phone));
    context.setDefaultTimeout(WAIT);
    context.setDefaultNavigationTimeout(15_000);
    // only the site under test: a slow image host or a tracker cannot influence the result, and nothing leaves the sandbox
    await context.route((url) => /^(https?|wss?):$/.test(url.protocol) && url.origin !== new URL(base).origin, (r) => r.abort());
    await context.addInitScript({ content: "globalThis.__name ??= (f) => f;" }); // a name helper some TypeScript loaders add to functions sent into the page
    await context.addInitScript(pageTools);
    await context.addInitScript({ content: `window.__bcProducts = ${JSON.stringify(testProducts)};` });
    const page = await context.newPage();
    page.on("dialog", (d) => d.accept().catch(() => {}));
    page.on("pageerror", (e) => {
      const msg = String(e?.message || e);
      if (/Failed to fetch|NetworkError|Load failed|aborted/i.test(msg)) return; // a request cut off by leaving the page or by the blocked internet
      const r = templateOf(where(page));
      const p = pageProblems.get(r) ?? { errors: [] };
      if (p.errors.length < 3) p.errors.push(short(msg, 220));
      pageProblems.set(r, p);
    });
    return { context, page };
  }

  async function ready(page) {
    await page.waitForFunction(() => window.__bc && window.__bc.hydrated(), null, { timeout: WAIT }).catch(() => {});
    await noteVisit(page);
  }
  /** False when the page gives no answer (its code never ends). */
  async function noteVisit(page) {
    const r = templateOf(where(page));
    const crash = await within(page.evaluate(() => /Application error: a (server|client)-side exception has occurred/.test(document.body?.innerText || "")), WAIT);
    if (crash === null) return false;
    visited.add(r);
    if (phone && !crash && !wide.has(r)) {
      // against the phone's own width: a phone browser widens innerWidth to fit content that is too wide
      const w = await within(page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0)), 2_000);
      if (typeof w === "number" && w > PHONE_VIEWPORT.width + 2) wide.set(r, w);
    }
    if (crash) pageProblems.set(r, { ...(pageProblems.get(r) ?? { errors: [] }), crash: true });
    return true;
  }
  async function open(page, url) {
    await page.goto(base + url, { waitUntil: "load" });
    await ready(page);
  }
  /** Goes to a page like a person: through a link when one is visible (the page's memory survives), else by address. */
  async function follow(page, url) {
    const link = page.locator(`a[href="${url}"]:visible`).first();
    if (await link.count()) {
      await link.click();
      if (await page.waitForURL((u) => u.pathname !== "" && (u.pathname === url || u.pathname === "/login"), { timeout: WAIT }).then(() => true, () => false)) {
        await ready(page);
        return true;
      }
    }
    await open(page, url);
    return false;
  }
  const quiet = (page) => page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
  /** Polls inside the page until fn(arg) is true; false after the time is up. */
  const until = (page, fn, arg, timeout = 2_500) => page.waitForFunction(fn, arg, { timeout, polling: 50 }).then(() => true, () => false);
  const badge = (page) => page.evaluate(() => window.__bc.badge());
  let marksLines = false; // /cart uses data-cart-line: from then on only marked boxes are lines
  const hasLine = async (page, p, timeout = 2_500) => {
    const ok = await until(page, ([id, name, only]) => !!window.__bc.line(id, name, [], only).el, [p.id, p.name, marksLines], timeout);
    if (ok && !marksLines) marksLines = await page.evaluate(() => window.__bc.lineCount() > 0);
    return ok;
  };
  /** True as soon as none of the products has a line on /cart any more. */
  const noLine = (page, list) => until(page, ([all, only]) => all.every((p) => !window.__bc.line(p.id, p.name, [], only).el), [list, marksLines]);

  const snap = (page) => page.screenshot({ type: "png", scale: "css", timeout: 4_000 }).catch(() => null);
  /** Records a result; a failure also gets a screenshot (`proof` = one that was taken earlier, at the right moment). */
  async function report(list, page, spec) {
    const f = finding(spec);
    list.push(f);
    if (f.status === "fail" && page && shots.length < MAX_SHOTS) {
      const png = spec.proof ?? (await snap(page));
      if (png) {
        const shot = (b) => ({ id: f.id, ...(f.route ? { route: f.route } : {}), png: b.toString("base64") });
        if (!addShot(shots, shot(png))) {
          const small = await page.screenshot({ type: "png", scale: "css", clip: { x: 0, y: 0, width: 640, height: 480 }, timeout: 4_000 }).catch(() => null);
          if (small) addShot(shots, shot(small));
        }
      }
    }
  }

  /**
   * One scenario in its own clean browser profile. Every check it promises is accounted for: what it did not reach (an earlier
   * step was impossible, or the time is up) becomes a "skip" with the reason.
   */
  async function scenario(promised, fn) {
    const list = [];
    let got = [];
    let reason = "";
    const skipRest = (why) => { reason = why; throw new Stop(); };
    if (left() < 3_000) reason = "the time for browser checks was used up";
    else {
      let ctx = null;
      let timer;
      try {
        const run = (async () => {
          ctx = await newPage();
          await fn(ctx.page, { report: (spec) => report(list, ctx.page, spec), skipRest, context: ctx.context });
        })();
        run.catch(() => {}); // when the time is up first, its late error must not crash the runner
        await Promise.race([run, new Promise((_, no) => { timer = setTimeout(() => no(new Stop(left() > 100 ? `no result after ${PART / 1000} s` : "the time for browser checks was used up")), Math.min(left(), PART)); })]);
      } catch (e) {
        if (!reason) reason = e instanceof Stop ? e.message : `could not be judged: ${short(String(e?.message || e).split("\n")[0], 200)}`;
      } finally {
        clearTimeout(timer);
        got = [...list]; // before the window closes: a step that is cut off by that is no failure
        await within(ctx?.context.close(), WAIT);
      }
    }
    for (const p of promised) if (!got.some((c) => c.id === p.id)) got.push(finding({ ...p, status: "skip", evidence: reason || "the check was not reached" }));
    checks.push(...got);
    return got;
  }
  const passed = (list, id) => list.some((c) => c.id === id && c.status === "pass");

  try {
    await authPages();
    const shop = has("/cart") && (has("/products") || has("/products/[id]"));
    if (shop) await shopFlow();
    else await modalScan(has("/") ? ["/"] : [], null);
    await otherPages();
    pageVerdict();
    // proof for the documents: only a site whose browser checks all passed (otherwise the check runs again after a repair)
    if (!checks.some((c) => c.status === "fail") && left() > 8_000) proof = await proofShots(browser, base, pickProofRoutes(routes), { deadline: Date.now() + Math.min(left() - 2_000, 30_000) });
  } finally {
    await within(browser.close(), WAIT);
  }
  return { available: true, browser: checks, shots: shots.filter((s) => checks.some((c) => c.id === s.id && c.status === "fail")), proof };

  // ---------------------------------------------------------------- 1. leaving the auth pages
  async function authPages() {
    let patience = WAIT; // shorter once a page really has no such button: the other checks need the time
    for (const route of AUTH_PAGES.filter(has)) {
      const key = route.slice(1).replace(/\//g, "-");
      const url = route === "/reset-password" ? `${route}?token=browser-check` : route;
      const spec = (id, title) => ({ id: `auth-${id}-${key}`, title: `${title} ${route}`, severity: "high", route });
      const back = spec("back", "The Back button leaves");
      const close = spec("close", "The Close (X) button leaves");
      const esc = spec("esc", "The Esc key leaves");
      await scenario([back, close, esc], async (page, { report, skipRest }) => {
        const leaves = (timeout = 3_000) => page.waitForURL((u) => u.pathname !== route, { timeout }).then(() => true, () => false);
        const stillHere = () => { if (where(page) !== route) skipRest(`opening ${route} goes to ${where(page)}`); };
        const arrive = async () => {
          await open(page, url);
          stillHere();
        };
        /** Waits for a button. It may come later than the page: Next wants <Suspense> around a form that reads ?next= from the address. */
        const shown = async (tool) => {
          if (!(await until(page, (t) => !!window.__bc[t](document.body).el, tool, patience))) patience = 1_000;
          stillHere();
          const found = await page.evaluateHandle((t) => window.__bc[t](document.body), tool);
          return { el: (await found.getProperty("el")).asElement(), weak: await found.evaluate((r) => r.weak) };
        };
        const tryButton = async (spec, tool, marker, name, click) => {
          const { el, weak } = await shown(tool);
          if (el) await el.click();
          const ok = !!el && (await leaves());
          const problem = el ? `Clicking ${click} on ${route} does nothing: the page stays.` : `${route} shows no ${name} button.`;
          await report({ ...spec, status: ok ? "pass" : "fail", weak: weak ? [marker] : [], evidence: ok ? undefined : problem });
        };
        // Back: arrive from the home page, like a visitor who clicked "Log in"
        await open(page, "/");
        await page.evaluate((u) => { location.href = u; }, url);
        await page.waitForURL((u) => u.pathname === route, { timeout: WAIT }).catch(() => skipRest(`opening ${route} goes to ${where(page)}`));
        await page.waitForLoadState("load");
        await ready(page);
        await tryButton(back, "backButton", "data-back", "Back", "Back");
        // Close
        await arrive();
        await tryButton(close, "closeButton", "data-close", "Close (X)", "the Close button");
        // Esc: pressed again when nothing happens, as a person would (a page starts to listen a moment after it appears)
        await arrive();
        await shown("closeButton");
        let ok = false;
        for (let i = 0; i < 5 && !ok; i++) {
          await page.keyboard.press("Escape");
          ok = await leaves(600);
        }
        await report({ ...esc, status: ok ? "pass" : "fail", evidence: ok ? undefined : `Pressing Esc on ${route} does nothing (wrap the page in <AuthShell>).` });
      });
    }
  }

  // ---------------------------------------------------------------- 2. the shop
  async function shopFlow() {
    const detailTpl = routes.find((r) => /^\/products\/\[[^/]+\]$/.test(r));
    const sources = [
      ...(has("/products") ? [{ key: "list", title: "the product list", route: "/products", url: () => "/products" }] : []),
      ...(detailTpl ? [{ key: "detail", title: "the product page", route: detailTpl, url: (p) => `/products/${encodeURIComponent(p.slugOnly ? p.slug : p.id)}` }] : []),
      ...(has("/") ? [{ key: "home", title: "the home page", route: "/", url: () => "/" }] : []),
    ];
    const addSpec = (s) => ({ id: `cart-add-${s.key}`, title: `"Add to cart" works on ${s.title}`, severity: "high", route: s.route });
    const badgeSpec = { id: "cart-badge", title: "The cart badge counts up when something is added", severity: "high", route: "/cart" };
    const keepSpec = { id: "cart-keep", title: "Items stay in the cart when the visitor opens another page", severity: "high", route: "/cart" };
    const flow = [
      { id: "cart-lines", title: "/cart lists every item with the right quantity", severity: "high", route: "/cart" },
      { id: "cart-stepper", title: "The quantity buttons in the cart work", severity: "high", route: "/cart" },
      { id: "cart-remove", title: "Remove takes one item out of the cart", severity: "high", route: "/cart" },
      { id: "cart-reload", title: "The cart survives a page reload", severity: "high", route: "/cart" },
    ];
    const pay = has("/checkout")
      ? [
          { id: "checkout-login", title: "A visitor is sent from /checkout to /login and keeps the cart", severity: "high", route: "/checkout" },
          { id: "login-form", title: "The login form signs the customer in", severity: "high", route: "/login" },
          { id: "cart-after-login", title: "The cart is still there after logging in", severity: "high", route: "/cart" },
          { id: "checkout-early-clear", title: "The cart is kept until the server has confirmed the order", severity: "high", route: "/checkout" },
          { id: "checkout-order", title: "Checkout through the real pages creates an order", severity: "high", route: "/checkout" },
          { id: "checkout-clears", title: "The cart is empty after a confirmed order", severity: "high", route: "/checkout" },
        ]
      : [];
    const everything = [...sources.map(addSpec), badgeSpec, keepSpec, ...flow, ...pay];

    // two products to buy, written straight into the temporary database
    const products = [];
    try {
      if (!sql) throw new Error("no database access");
      const Product = findModel(schema, ["Product", "Item", "MenuItem"]);
      const price = fieldOf(Product, ["price", "priceCents", "priceInPaise", "amount", "unitPrice"]);
      const stock = fieldOf(Product, ["stock", "inventory", "quantity", "qty"]);
      const nameF = fieldOf(Product, ["name", "title"]);
      const slugF = fieldOf(Product, ["slug"]);
      if (!Product || !price || !nameF) throw new Error("the schema has no product model with a name and a price");
      const insert = rowInserter(schema, sql);
      for (const word of ["Teapot", "Lantern"]) {
        const name = `Browser ${word} ${rand()}`;
        const slug = name.toLowerCase().replace(/\s+/g, "-");
        const made = await insert(Product, { [nameF.name]: name, [price.name]: /Int/.test(price.type) ? 25900 : 259, ...(stock ? { [stock.name]: 10 } : {}), ...(slugF ? { slug } : {}) });
        testProducts.push(name);
        products.push({ id: String(made.id), name, slug, slugOnly: !!detailTpl && /slug/i.test(detailTpl) });
      }
    } catch (e) {
      for (const s of everything) checks.push(finding({ ...s, status: "skip", evidence: `could not add a test product: ${short(e?.message || e)}` }));
      return;
    }
    const [A, B] = products;

    /** A cart drawer may have opened over the page: closes it like a person, so that the next click reaches the page. */
    async function settle(page) {
      const shut = () => until(page, () => !window.__bc.opened().length, null, 1_200);
      if (await page.evaluate(() => !window.__bc.opened().length)) return;
      await page.keyboard.press("Escape");
      if (await shut()) return;
      const x = (await page.evaluateHandle(() => window.__bc.opened().map((o) => window.__bc.closeButton(o).el).find(Boolean) || null)).asElement();
      await x?.click({ timeout: 1_500 }).catch(() => {});
      if (!(await shut())) await page.reload({ waitUntil: "load" }).then(() => ready(page));
    }

    /** Clicks "Add to cart" for a product on the open page. */
    async function add(page, p) {
      const there = (timeout) => until(page, ([id, name]) => !!window.__bc.findAdd(id, name).el, [p.id, p.name], timeout);
      const at = where(page);
      if (!(await there(1_000))) {
        if (where(page) !== at) return { clicked: false, weak: false };
        const name = (await page.evaluateHandle((n) => window.__bc.named(n), p.name)).asElement();
        await name?.hover({ timeout: 1_000 }).catch(() => {}); // some shops show the button only while the mouse is over the card
        await there(WAIT - 1_000);
      }
      const h = await page.evaluateHandle(([id, name]) => window.__bc.findAdd(id, name), [p.id, p.name]);
      const weak = await h.evaluate((r) => r.weak);
      const el = (await h.getProperty("el")).asElement();
      if (!el) return { clicked: false, weak };
      for (const end = Date.now() + 2_500; !(await el.isEnabled()) && Date.now() < end; ) await page.waitForTimeout(100); // "Added" for a moment
      if (!(await el.isEnabled())) return { clicked: false, weak, disabled: short(await el.innerText().catch(() => ""), 40) || "(no text)" };
      await el.click({ timeout: 2_000 }).catch(async () => {
        await settle(page); // something lies over the button
        await el.click();
      });
      return { clicked: true, weak };
    }

    /** Takes the first size, colour ... of every group without a choice. False when there is nothing to choose. */
    async function choose(page, p) {
      const h = await page.evaluateHandle(([id, name]) => window.__bc.openChoices(id, name), [p.id, p.name]);
      const n = await h.evaluate((l) => l.length);
      for (let i = 0; i < n; i++) {
        const el = (await h.getProperty(String(i))).asElement();
        const option = await el.evaluate((e) => (e.tagName === "SELECT" ? [...e.options].find((o) => o.value && !o.disabled)?.value || "" : null));
        if (option) await el.selectOption(option);
        else if (option === null) await el.click({ timeout: 1_000 }).catch(() => el.evaluate((e) => (e.closest("label") || e).click())); // a radio hidden inside its label
      }
      return n > 0;
    }

    /** Adds the product once, like a person: a size is chosen when the shop wants one. up = the badge counted it. */
    async function addOnce(page, p, wait) {
      const at = where(page);
      await page.evaluate(() => window.__bc.remember());
      const before = await badge(page);
      const counted = async (r) => r.clicked && before.found && (await until(page, (n) => window.__bc.badge().count === n + 1, before.count, wait));
      let r = await add(page, p);
      let up = await counted(r);
      let asks = null;
      if (!up && (r.clicked || r.disabled)) {
        asks = await page.evaluate(() => window.__bc.asks()).catch(() => null); // (the click may have led to another page)
        if (where(page) === at && (await choose(page, p).catch(() => false))) {
          r = await add(page, p);
          up = await counted(r);
        }
      }
      return { ...r, before, up, asks };
    }

    // ---- every place a product can be added from, each in a clean profile
    const good = []; // sources that really put the product into the shared cart
    let badgeFailed = false;
    const lost = [];
    let keepChecked = false;
    for (const s of sources) {
      const spec = addSpec(s);
      await scenario([spec], async (page, { report, skipRest }) => {
        await open(page, s.url(A));
        const shown = await until(page, (name) => window.__bc.shows(name), A.name, WAIT);
        if (!shown) {
          await quiet(page);
          if (!(await page.evaluate((name) => window.__bc.shows(name), A.name))) skipRest(s.key === "home" ? "the home page does not show the test product" : `${s.title} does not show the test product "${A.name}"`);
        }
        const r = await addOnce(page, A);
        const { before, up } = r;
        // no button: certain when the site uses the marker elsewhere and the product's card has no button with unknown words
        const other = r.clicked || r.disabled || s.key === "detail" ? null : await page.evaluate((n) => window.__bc.unknownButton(n), A.name);
        const weak = r.weak && (r.clicked || r.disabled || other || !strong("data-cart-add")) ? ["data-cart-add"] : [];
        if (r.disabled) {
          if (!/out of stock|sold out|unavailable/i.test(r.disabled)) skipRest(`the button "${r.disabled}" is disabled (perhaps an option must be chosen first)`);
          await report({ ...spec, status: "fail", weak, evidence: `${s.route} shows "${r.disabled}" for a product with 10 in stock.` });
          return;
        }
        if (!r.clicked) {
          await report({ ...spec, status: "fail", weak, evidence: other ? `${s.route} shows the product with a button "${other}" that is not marked as "Add to cart". If it adds the product, give it data-cart-add={product.id}.` : `${s.route} shows the product but has no "Add to cart" button for it. Add one that calls add() from useCart() in @/lib/cart.` });
          return;
        }
        const proof = up ? null : await snap(page); // the badge as it was right after the click
        await settle(page);
        await page.keyboard.press("Escape");
        await follow(page, "/cart");
        const inCart = await hasLine(page, A);
        if (!up && !inCart && r.asks) skipRest(`${s.route} wants a choice first that could not be made: "${r.asks}"`);
        if (!up && !inCart) {
          await report({ ...spec, status: "fail", weak, evidence: `Clicking "Add to cart" on ${s.route} changes nothing: the badge stays and /cart does not list the product.` });
          return;
        }
        await report({ ...spec, status: "pass" });
        if (!up && !badgeFailed) {
          badgeFailed = true;
          await report({ ...badgeSpec, route: s.route, status: "fail", proof, weak: before.weak ? ["data-cart-count"] : [], evidence: before.found ? `After "Add to cart" on ${s.route} the badge stays at ${before.count} although /cart lists the product. Show useCart().count in the Navbar.` : `${s.route} shows no cart badge.` });
        }
        keepChecked = true;
        if (inCart) good.push(s);
        else {
          lost.push(s.route);
          const lineWeak = strong("data-cart-line") ? [] : ["data-cart-line"];
          const shared = (await badge(page)).count > 0; // the store knows the item, so it is /cart that does not show it
          await report({ ...keepSpec, route: shared ? "/cart" : s.route, status: "fail", weak: lineWeak, evidence: shared ? `A product added on ${s.route} is counted in the badge, but /cart does not list it. Show every item of useCart().items.` : `A product added on ${s.route} (the badge went up) is not on /cart. The cart is kept in that page only: use useCart() from @/lib/cart.` });
        }
      });
    }
    if (!keepChecked) checks.push(finding({ ...badgeSpec, status: "skip", evidence: "nothing could be added to the cart" }), finding({ ...keepSpec, status: "skip", evidence: "nothing could be added to the cart" }));
    else {
      if (!badgeFailed) checks.push(finding({ ...badgeSpec, status: "pass" }));
      if (!lost.length) checks.push(finding({ ...keepSpec, status: "pass" }));
    }

    const source = good.find((s) => s.key === "list") ?? good[0];
    if (!source) {
      for (const s of [...flow, ...pay]) checks.push(finding({ ...s, status: "skip", evidence: "no page could fill the shared cart" }));
      await modalScan(["/", "/products"].filter(has), null);
      return;
    }
    /** Fills the cart ([product, times] ...) and ends on /cart. Returns how many of each were added. */
    async function fill(page, wanted) {
      const added = new Map();
      let at = null;
      for (const [p, times] of wanted) {
        const url = source.url(p);
        for (let i = 0; i < times; i++) {
          if (at !== url || where(page) !== url) await open(page, url);
          at = url;
          const once = () => addOnce(page, p, 1_000).catch((e) => { if (where(page) === url) throw e; return { clicked: false }; });
          let r = await once();
          if (!r.clicked && where(page) !== url) { // some shops go to /cart a moment after every click
            await open(page, url);
            r = await once();
          }
          if (!r.clicked) {
            if (i) break; // after the first one the card may show - 1 + instead of the button
            throw new Error(`could not add "${p.name}" again`);
          }
          added.set(p, i + 1);
          await settle(page);
        }
      }
      await page.keyboard.press("Escape");
      await follow(page, "/cart");
      return added;
    }
    const lineOf = async (page, p) => {
      const h = await page.evaluateHandle(([id, name, others, only]) => {
        const l = window.__bc.line(id, name, others, only);
        return l.el ? { ...window.__bc.stepper(l.el), remove: window.__bc.removeButton(l.el), lineWeak: l.weak } : null;
      }, [p.id, p.name, products.filter((x) => x !== p).map((x) => x.name), marksLines]);
      if (await h.evaluate((x) => !x)) return null;
      const info = await h.evaluate((x) => ({ qty: x.qty, weak: x.weak, lineWeak: x.lineWeak, removeWeak: x.remove.weak }));
      const el = async (k) => (await h.getProperty(k)).asElement();
      return { ...info, plus: await el("plus"), minus: await el("minus"), remove: (await (await h.getProperty("remove")).getProperty("el")).asElement() };
    };
    const qtyIs = async (page, p, n) => {
      for (const end = Date.now() + 2_500; Date.now() < end; ) {
        if ((await lineOf(page, p))?.qty === n) return true;
        await page.waitForTimeout(60);
      }
      return false;
    };
    const w = (...pairs) => pairs.filter(([bad]) => bad).map(([, m]) => m);

    // ---- /cart
    await scenario(flow, async (page, { report, skipRest }) => {
      const [lines, stepper, remove, reload] = flow;
      const added = await fill(page, [[A, 2], [B, 1]]);
      await hasLine(page, A);
      await hasLine(page, B);
      const a = await lineOf(page, A);
      const b = await lineOf(page, B);
      const missing = [!a && A.name, !b && B.name].filter(Boolean);
      const weakLine = w([a?.lineWeak ?? !strong("data-cart-line"), "data-cart-line"], [a?.weak ?? false, "data-cart-qty"]);
      if (missing.length) {
        await report({ ...lines, status: "fail", weak: weakLine, evidence: `Two different products were added, but /cart does not show ${missing.join(" and ")}.` });
        skipRest("the cart page does not list the items");
      }
      if (a.qty === null || b.qty === null) skipRest("the quantity of a cart line could not be read");
      const right = a.qty === added.get(A) && b.qty === added.get(B);
      await report({ ...lines, status: right ? "pass" : "fail", weak: weakLine, evidence: right ? undefined : `Added ${added.get(A)} + ${added.get(B)} units, but /cart shows ${a.qty} + ${b.qty}.` });
      let qty = a.qty;

      const stepWeak = w([a.lineWeak, "data-cart-line"], [a.weak, "data-cart-qty"]);
      if (!a.plus || !a.minus) await report({ ...stepper, status: "fail", weak: stepWeak, evidence: "The cart line has no minus / plus buttons." });
      else {
        await a.plus.click();
        const up = await qtyIs(page, A, qty + 1);
        if (up) {
          await (await lineOf(page, A)).minus.click();
          const down = await qtyIs(page, A, qty);
          if (!down) qty++;
          await report({ ...stepper, status: down ? "pass" : "fail", weak: stepWeak, evidence: down ? undefined : "The minus button does not lower the quantity." });
        } else await report({ ...stepper, status: "fail", weak: stepWeak, evidence: `The plus button does not change the quantity (it stays ${(await lineOf(page, A))?.qty}).` });
      }

      const bb = await lineOf(page, B);
      const removeWeak = w([bb?.lineWeak, "data-cart-line"], [bb?.removeWeak, "data-cart-remove"]);
      if (!bb?.remove) await report({ ...remove, status: "fail", weak: removeWeak, evidence: "The cart line has no Remove button." });
      else {
        await page.evaluate(() => window.__bc.remember());
        await bb.remove.click();
        // a confirm dialog is fine: confirm it
        let unclear = false;
        if (await until(page, () => window.__bc.opened().length > 0, null, 400)) {
          const yes = (await page.evaluateHandle(() => window.__bc.confirmButton())).asElement();
          await yes?.click();
          unclear = !yes;
        }
        const gone = await noLine(page, [B]);
        const kept = !!(await lineOf(page, A));
        if (!gone && unclear) await report({ ...remove, status: "skip", evidence: "Remove opens a dialog whose buttons were not recognised" });
        else await report({ ...remove, status: gone && kept ? "pass" : "fail", weak: removeWeak, evidence: gone && kept ? undefined : gone ? "Remove on one item also removed the other item." : "Clicking Remove leaves the item in the cart." });
      }

      await page.reload({ waitUntil: "load" });
      await ready(page);
      const still = await hasLine(page, A);
      await report({ ...reload, status: still ? "pass" : "fail", weak: w([a.lineWeak, "data-cart-line"]), evidence: still ? undefined : "After reloading /cart the items are gone. Keep the cart in the shared store (@/lib/cart saves it in the browser)." });
    });

    // ---- dialogs (with something in the cart, so "Clear cart" and friends are there)
    await modalScan(["/cart", "/", "/products"].filter(has), (page) => fill(page, [[A, 1]]));

    // ---- checkout
    if (!pay.length) return;
    await scenario(pay, async (page, { report, skipRest, context }) => {
      const [toLogin, loginForm, afterLogin, early, order, clears] = pay;
      const user = { name: "Browser Customer", email: `browser-${rand()}@example.com`, password: pw() };
      // the fields of the project's own contract (a phone number, a first and last name ...), else the usual three
      const shape = contractShape(files.find((f) => f.path === "SRS.md")?.content ?? "", "POST", "/api/auth/register");
      const reg = await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(shape ? fillShape(shape, user) : user), signal: AbortSignal.timeout(10_000) });
      if (!reg.ok) skipRest(`a test customer could not be registered (POST /api/auth/register -> ${reg.status})`);

      await fill(page, [[A, 1], [B, 1]]);
      const lineWeak = w([!strong("data-cart-line"), "data-cart-line"]);
      await follow(page, "/checkout");
      if (!(await page.waitForURL((u) => u.pathname === "/login", { timeout: WAIT }).then(() => true, () => false))) {
        const link = (await page.evaluateHandle(() => window.__bc.loginLink())).asElement();
        if (!link) {
          await report({ ...toLogin, status: "fail", evidence: `A visitor who is not signed in stays on ${where(page)}: send them to /login?next=/checkout.` });
          skipRest("the visitor was not sent to the login page");
        }
        await link.click(); // a "please log in" message with a link is fine too
        await page.waitForURL((u) => u.pathname === "/login", { timeout: WAIT });
      }
      await ready(page);
      // The store module saves the cart in the browser; whether the page still shows it is checked after the login.
      await report({ ...toLogin, status: "pass" });

      const leaves = (timeout) => page.waitForURL((u) => u.pathname !== "/login", { timeout }).then(() => true, () => false);
      const logIn = async () => {
        await until(page, () => !!window.__bc.loginForm().submit, null, WAIT); // the form may come later than the page
        const form = await page.evaluateHandle(() => window.__bc.loginForm());
        const [email, pass, submit] = await Promise.all(["email", "pass", "submit"].map(async (k) => (await form.getProperty(k)).asElement()));
        if (!email || !pass || !submit) return null;
        await email.fill(user.email);
        await pass.fill(user.password);
        await submit.click();
        return leaves(8_000);
      };
      let gone = await logIn();
      if (gone === null) skipRest("the login form (email, password, submit) was not recognised");
      // On a slow machine a click can come before the page is ready for it, or the answer late: try once more, like a person, before blaming the page.
      if (!gone) {
        await quiet(page);
        gone = (await leaves(1)) || (await logIn().catch(() => null)) || (await leaves(1_000));
      }
      if (gone && !(await context.cookies()).some((c) => c.httpOnly)) skipRest("the login form leads to another page, but no session cookie was set");
      if (!gone) {
        const said = await page.locator("[role=alert]:visible").first().innerText({ timeout: 500 }).catch(() => "");
        await report({ ...loginForm, status: "fail", evidence: `A registered customer fills in the login form and stays on /login${said ? ` ("${short(said, 120)}")` : ""}.` });
        skipRest("the customer could not log in");
      }
      await report({ ...loginForm, status: "pass" });
      await ready(page);

      await follow(page, "/cart");
      const kept = (await hasLine(page, A)) && (await hasLine(page, B));
      await report({ ...afterLogin, status: kept ? "pass" : "fail", weak: lineWeak, evidence: kept ? undefined : "The items that were in the cart before /login are gone after logging in." });
      if (!kept) await fill(page, [[A, 1], [B, 1]]);

      /** Opens /checkout, fills in the address and returns the button that places the order. */
      const prepare = async () => {
        await follow(page, "/checkout");
        if (where(page) !== "/checkout") skipRest(`/checkout goes to ${where(page)} for a signed-in customer with items in the cart`);
        const marked = page.locator("[data-checkout-submit]:visible").first();
        const texts = page.locator("main button:visible,form button:visible,button:visible").filter({ hasText: /place (the |your |my )?order|confirm( order)?|complete|pay\b|buy now|order now/i }).first();
        // the order button shows that the form is there: any other input may belong to a search field in the header
        await (strong("data-checkout-submit") ? marked : texts).waitFor({ timeout: WAIT }).catch(() => {});
        await fillForm(page, user);
        if (await marked.count()) return { button: marked, weak: [] };
        if (await texts.count()) return { button: texts, weak: ["data-checkout-submit"] };
        return skipRest("the button that places the order was not recognised");
      };
      const isOrderPost = (r) => r.method() === "POST" && /^\/api\/(orders|checkout)\/?$/.test(new URL(r.url()).pathname);

      // First attempt: the server does not confirm. The cart must still be full.
      let hits = 0;
      const refuse = async (r) => {
        if (!isOrderPost(r.request())) return r.fallback();
        hits++;
        return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Something went wrong" }) });
      };
      await page.route("**/api/**", refuse);
      const first = await prepare();
      const asked = page.waitForRequest(isOrderPost, { timeout: WAIT }).then(() => true, () => false);
      await first.button.click();
      if (!(await asked)) {
        const invalid = await page.evaluate(() => [...document.querySelectorAll("input:invalid,select:invalid,textarea:invalid,[aria-invalid=true],[role=alert]")].filter(window.__bc.visible).map((e) => e.getAttribute("name") || e.getAttribute("aria-label") || (e.innerText || "").slice(0, 80)).filter(Boolean).slice(0, 5));
        skipRest(`the checkout form sent no order${invalid.length ? ` (it complains about: ${invalid.join(", ")})` : ""}`);
      }
      await quiet(page);
      await follow(page, "/cart");
      const stillFull = hits > 0 && (await hasLine(page, A)) && (await hasLine(page, B));
      await report({ ...early, status: stillFull ? "pass" : "fail", weak: [...first.weak, ...lineWeak], evidence: stillFull ? undefined : "POST /api/orders failed (500), but the cart was emptied anyway: the customer loses everything. Call clear() only after the server confirmed the order." });
      await page.unroute("**/api/**", refuse);

      // Second attempt: for real, and the database must know the order
      if (!stillFull) await fill(page, [[A, 1], [B, 1]]);
      const countOrders = async () => {
        const Order = findModel(schema, ["Order", "Purchase"]);
        const User = findModel(schema, ["User"]);
        const owner = Order?.fields.find((f) => f.isRelation && f.relationFields?.length === 1 && f.type === User?.name);
        const ownerF = owner ? fieldOf(Order, owner.relationFields) : fieldOf(Order, ["userId", "customerId", "buyerId"]);
        const userId = User?.fields.find((f) => f.id);
        const mail = fieldOf(User, ["email"]);
        if (!Order || !ownerF || !userId || !mail) return null;
        const rows = await sql(`SELECT count(*)::int AS n FROM ${ident(Order.dbName)} WHERE ${ident(ownerF.dbName)} IN (SELECT ${ident(userId.dbName)} FROM ${ident(User.dbName)} WHERE lower(${ident(mail.dbName)}) = lower(${lit(user.email)}))`);
        return Number(rows[0]?.n ?? 0);
      };
      const before = await countOrders();
      if (before === null) skipRest("the orders of a customer could not be found in the database (unusual schema)");
      const second = await prepare();
      const answer = page.waitForResponse((r) => isOrderPost(r.request()), { timeout: 10_000 }).catch(() => null);
      await second.button.click();
      const res = await answer;
      const after = await countOrders();
      const placed = !!res?.ok() && after === before + 1;
      const said = res && !res.ok() ? short(await res.text().catch(() => ""), 160) : "";
      await report({ ...order, status: placed ? "pass" : "fail", weak: second.weak, evidence: placed ? undefined : !res ? "The order button sends no POST /api/orders." : !res.ok() ? `POST /api/orders from the checkout page -> ${res.status()} ${said}` : `The server answered ${res.status()}, but the database has ${after - before} new order(s) instead of 1.` });
      if (!placed) skipRest("no order was placed");
      await page.waitForURL((u) => u.pathname !== "/checkout", { timeout: 3_000 }).catch(() => {});
      await ready(page);
      await follow(page, "/cart");
      const empty = await noLine(page, [A, B]);
      await report({ ...clears, status: empty ? "pass" : "fail", weak: lineWeak, evidence: empty ? undefined : "The order was placed, but the same items are still in the cart (call clear() after the confirmation)." });
    });
  }

  async function fillForm(page, user) {
    const ctx = { email: user.email, name: user.name, password: user.password };
    const fields = page.locator("form input:visible,form select:visible,form textarea:visible,main input:visible,main select:visible,main textarea:visible");
    const n = Math.min(await fields.count(), 30);
    for (let i = 0; i < n; i++) {
      const f = fields.nth(i);
      const d = await f.evaluate((e) => ({ tag: e.tagName, type: e.type, value: e.value, required: e.required, editable: !e.disabled && !e.readOnly, checked: !!e.checked, key: e.name || e.id || "", label: [e.name, e.id, e.autocomplete, e.labels?.[0]?.innerText, e.placeholder, e.getAttribute("aria-label")].filter(Boolean).join(" "), options: e.tagName === "SELECT" ? [...e.options].filter((o) => o.value && !o.disabled).map((o) => o.value) : [] }));
      if (!d.editable || ["hidden", "submit", "button", "file", "image", "radio", "reset"].includes(d.type)) continue;
      if (d.type === "checkbox") {
        if (d.required && !d.checked) await f.check();
        continue;
      }
      if (d.tag === "SELECT") {
        if (!d.value && d.options.length) await f.selectOption(d.options[0]);
        continue;
      }
      if (d.value) continue;
      await f.fill(String(fieldValue(d, ctx)));
    }
  }

  // ---------------------------------------------------------------- 3. dialogs
  async function modalScan(pages, setup) {
    const specs = {
      x: { id: "modal-close", title: "A dialog closes with its X button", severity: "medium" },
      esc: { id: "modal-esc", title: "A dialog closes with the Esc key", severity: "medium" },
      backdrop: { id: "modal-backdrop", title: "A dialog closes with a click on the dark backdrop", severity: "medium" },
      scroll: { id: "modal-scroll", title: "The page can be scrolled again after a dialog closes", severity: "medium" },
    };
    await scenario(Object.values(specs), async (page, { report, skipRest }) => {
      if (setup) await setup(page);
      const tested = new Set();
      const bad = new Set();
      const ok = new Set();
      let late = false;
      for (const route of pages) {
        if (where(page) !== route) await open(page, route); // /cart is open already, with its items
        await quiet(page);
        const names = (await page.evaluate(() => window.__bc.openers().map((o) => o.text))).slice(0, 6);
        for (const text of names) {
          if (tested.has(text) || tested.size >= 4) continue;
          if (left() < 25_000) {
            late = true; // the rest of the time belongs to the checkout
            continue;
          }
          const start = async () => {
            if (where(page) !== route) await open(page, route);
            await page.evaluate(() => window.__bc.remember());
            const h = await page.evaluateHandle((t) => window.__bc.openers().find((o) => o.text === t)?.b ?? null, text);
            const el = h.asElement();
            if (!el) return false;
            const locked = await page.evaluate(() => window.__bc.scrollLocked());
            await el.click({ timeout: 1_500 }).catch(() => {});
            return (await until(page, () => window.__bc.opened().length > 0, null, 500)) ? { locked } : false;
          };
          const closed = () => until(page, () => window.__bc.opened().length === 0, null, 1_200);
          let opened = await start();
          if (!opened) continue;
          tested.add(text);
          const note = async (key, good, evidence, weak = []) => {
            if (good) return void ok.add(key);
            bad.add(key);
            await report({ ...specs[key], route, status: "fail", weak, evidence: `The dialog that "${text}" opens on ${route}: ${evidence}` });
          };
          const unlocked = async (how) => {
            if (!bad.has("scroll")) await note("scroll", opened.locked || (await until(page, () => !window.__bc.scrollLocked(), null, 600)), `after closing it with ${how} the page cannot be scrolled any more.`);
          };
          // X
          const h = await page.evaluateHandle(() => {
            for (const o of window.__bc.opened()) {
              const c = window.__bc.closeButton(o);
              if (c.el) return c;
            }
            return { el: null, weak: true };
          });
          const weak = (await h.evaluate((c) => c.weak)) && !strong("data-close") ? ["data-close"] : [];
          const x = (await h.getProperty("el")).asElement();
          if (!x) await note("x", false, "it has no visible X (close) button.", weak);
          else {
            await x.click({ timeout: 1_500 }).catch(() => {});
            const good = await closed();
            await note("x", good, "clicking its X button does not close it.", weak);
            if (good) await unlocked("X");
          }
          const again = async () => {
            if (await closed()) opened = await start();
            else if (!(await page.evaluate(() => window.__bc.opened().length > 0))) opened = false;
            return opened;
          };
          // Esc (the dialog is still open when there was no X)
          if (x ? await again() : true) {
            await page.keyboard.press("Escape");
            const good = await closed();
            await note("esc", good, "the Esc key does not close it.");
            if (good) await unlocked("Esc");
            // backdrop
            if (good ? await start() : true) {
              const at = await page.evaluate(() => window.__bc.backdropPoint());
              if (at) {
                await page.mouse.click(at.x, at.y);
                const shut = await closed();
                await note("backdrop", shut, "a click on the dark backdrop does not close it.");
                if (shut) await unlocked("the backdrop");
              }
            }
          }
          if (!(await closed())) await open(page, route); // never carry an open dialog into the next test
        }
      }
      for (const [key, spec] of Object.entries(specs)) if (ok.has(key) && !bad.has(key)) await report({ ...spec, status: "pass" });
      skipRest(tested.size ? "the dialogs that opened gave no chance to test this" : late ? "the time for browser checks was used up" : "no dialog opened from a visible button");
    });
  }

  // ---------------------------------------------------------------- 4. every other page opens without a crash
  async function otherPages() {
    if (left() < 4_000) return;
    const todo = routes.filter((r) => !r.includes("[") && !visited.has(r)).slice(0, 12);
    let ctx = null;
    for (const r of todo) {
      if (left() < 4_000) break;
      const visit = async () => {
        ctx ??= await newPage();
        await open(ctx.page, r).catch(() => {});
        await quiet(ctx.page);
        return noteVisit(ctx.page);
      };
      if (await within(visit(), Math.min(left() - 2_000, 30_000))) continue;
      await within(ctx?.context.close(), 2_000); // a page that never answers: the next one gets a new window
      ctx = null;
    }
    await within(ctx?.context.close(), 2_000);
  }

  function pageVerdict() {
    const title = "Pages open in a real browser without errors";
    let bad = 0;
    for (const [route, p] of pageProblems) {
      bad++;
      checks.push(finding({ id: "page-errors", title, severity: p.crash ? "high" : "medium", status: "fail", route, evidence: p.crash ? `${route} shows the "Application error" screen${p.errors.length ? `: ${p.errors.join(" | ")}` : "."}` : `Uncaught error on ${route}: ${p.errors.join(" | ")}` }));
    }
    if (phone && visited.size) {
      // reported (medium), not blocking: the phone checks in the code (lib/build/app-checks.ts) already repair the usual causes
      const ptitle = `Screens fit a phone (${PHONE_VIEWPORT.width}px wide) without sideways scrolling`;
      if (wide.size) for (const [route, w] of wide) checks.push(finding({ id: "phone-width", title: ptitle, severity: "medium", status: "fail", route, evidence: `${route} is ${w}px wide on a ${PHONE_VIEWPORT.width}px phone screen` }));
      else checks.push(finding({ id: "phone-width", title: ptitle, severity: "medium", status: "pass", evidence: `${visited.size} screens checked at ${PHONE_VIEWPORT.width} x ${PHONE_VIEWPORT.height}` }));
    }
    if (!bad) checks.push(finding(visited.size ? { id: "page-errors", title, severity: "high", status: "pass", evidence: `${visited.size} pages opened` } : { id: "page-errors", title, severity: "high", status: "skip", evidence: "no page could be opened in the time given" }));
  }
}

class Stop extends Error {}

/** A value for a form field, from everything that names it (name, id, label, placeholder ...). Exported for the tests. */
export function fieldValue(d, ctx) {
  const t = `${d.label} ${d.key}`.toLowerCase();
  if (d.type === "email" || /e-?mail/.test(t)) return ctx.email;
  if (d.type === "password") return ctx.password;
  if (d.type === "tel" || /phone|mobile|\btel\b/.test(t)) return valueFor("phone", "", ctx);
  if (/pin\s*-?code|postal|zip|post\s*code/.test(t)) return valueFor("pincode", "", ctx);
  if (/city|town|address-level2/.test(t)) return valueFor("city", "", ctx);
  if (/\bstate\b|shipstate|region|province|address-level1/.test(t)) return valueFor("state", "", ctx);
  if (/country/.test(t)) return valueFor("country", "", ctx);
  if (/line\s*2|address\s*2|landmark|apartment/.test(t)) return valueFor("line2", "", ctx);
  if (/address|street|line\s*1/.test(t)) return valueFor("line1", "", ctx);
  if (/name/.test(t)) return ctx.name;
  if (d.type === "date") return "2030-01-15";
  if (d.type === "number") return "1";
  return "Browser test";
}

// node browser.mjs --check : does Chromium start here? (used while building the image)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--check")) {
  launch("http://127.0.0.1")
    .then(async (s) => {
      if (s.missing) throw new Error(s.missing);
      console.log(`Chromium ${s.browser.version()} starts`);
      await s.browser.close();
    })
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
