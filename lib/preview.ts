/**
 * Builds the HTML document for the "Live Preview" iframe.
 *
 * The generated frontend (SEVERAL TSX files: pages, components, helpers) is compiled and RUN inside a sandboxed
 * iframe (sandbox="allow-scripts", no same-origin => it can't touch this site's
 * cookies, storage or session). Inside the iframe:
 *   1. @babel/standalone turns TSX + ES modules into plain JS (CommonJS),
 *   2. imports are resolved through a tiny `require` shim (react, next/link,
 *      next/image, next/navigation, next-auth/react, lucide-react, ...). Anything
 *      else becomes a harmless stub and is listed in a notice banner,
 *   3. the default export is mounted with React 18 (UMD) inside an error boundary,
 *      so a bad generation shows a readable error instead of a blank pane.
 *
 * The preview's React is independent of the app's own React version.
 */

import { parseFiles } from "@/lib/files";
import { DEMO_BACKEND } from "@/lib/preview-demo";
import { TAILWIND_THEME_EXTEND } from "@/lib/design/tailwind";
import { THEME_PATH, themeCss } from "@/lib/design/catalog";
import { THEMES } from "@/lib/design/themes";

const REACT_URL = "https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js";
const REACT_DOM_URL = "https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js";
const BABEL_URL = "https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.26.4/babel.min.js";
const TAILWIND_URL = "https://cdn.tailwindcss.com/3.4.16";
const LUCIDE_URL = "https://cdn.jsdelivr.net/npm/lucide@0.468.0/dist/umd/lucide.min.js";
const LUCIDE_FALLBACK_URL = "https://cdnjs.cloudflare.com/ajax/libs/lucide/0.468.0/lucide.min.js";


/**
 * The preview iframe has no same-origin access, so the browser throws a SecurityError the moment a
 * generated app touches localStorage / sessionStorage / document.cookie (that was the
 * "The document is sandboxed and lacks the allow-same-origin flag" crash). This shim runs FIRST and
 * swaps in in-memory versions, so those apps run normally (data lasts until the preview reloads).
 */
const STORAGE_SHIM = `(function () {
  function makeStore() {
    var data = {};
    return {
      get length() { return Object.keys(data).length; },
      key: function (i) { return Object.keys(data)[i] || null; },
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); },
      removeItem: function (k) { delete data[String(k)]; },
      clear: function () { data = {}; }
    };
  }
  ["localStorage", "sessionStorage"].forEach(function (name) {
    var ok = false;
    try { ok = !!window[name]; } catch (e) { ok = false; }
    if (ok) return;
    try { Object.defineProperty(window, name, { value: makeStore(), configurable: true }); } catch (e) {}
  });
  var cookieOk = true;
  try { void document.cookie; } catch (e) { cookieOk = false; }
  if (!cookieOk) {
    var jar = {};
    try {
      Object.defineProperty(document, "cookie", {
        configurable: true,
        get: function () { return Object.keys(jar).map(function (k) { return k + "=" + jar[k]; }).join("; "); },
        set: function (v) { var p = String(v).split(";")[0], i = p.indexOf("="); if (i > 0) jar[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
      });
    } catch (e) {}
  }
})();`;

/**
 * Pages read process.env.NEXT_PUBLIC_* (Next.js writes the values in when it builds the site). The preview runs the code in the
 * browser, where there is no "process": without this every such page crashed with "process is not defined". Unset values are
 * undefined, as on a real site without them.
 */
export const PROCESS_SHIM = 'if(!window.process){window.process={env:{NODE_ENV:"production"},browser:true}}';

/** JSON that is safe to embed inside an inline <script> block. */
function toScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// Runs inside the iframe. Plain ES2017 (no template literals or backticks in here).
const RUNTIME = String.raw`
(function () {
  var root = document.getElementById("root");
  var notices = [];

  function showError(title, detail) {
    root.innerHTML = "";
    var box = document.createElement("div");
    box.style.cssText = "margin:24px;padding:16px 18px;border:1px solid #7f1d1d;background:#1c0a0a;color:#fecaca;border-radius:12px;font:13px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word";
    var h = document.createElement("div");
    h.style.cssText = "font:700 14px system-ui,sans-serif;color:#fca5a5;margin-bottom:8px";
    h.textContent = title;
    box.appendChild(h);
    box.appendChild(document.createTextNode(detail));
    root.appendChild(box);
  }

  if (!window.React || !window.ReactDOM || !window.Babel) {
    showError("Preview libraries could not be loaded",
      "The preview needs to download React and Babel from cdnjs.cloudflare.com. Check your internet connection or ad/script blocker and reload.");
    return;
  }

  var React = window.React;

  // Wrapped React: if a generated file renders a component that is undefined (bad import / missing export),
  // say WHICH file and line instead of the unreadable "Minified React error #130".
  var AppReact = {};
  for (var rk in React) AppReact[rk] = React[rk];
  AppReact.createElement = function (type, props) {
    if (type === undefined || type === null) {
      var src = props && props.__source;
      var where = src ? " in " + src.fileName + " (line " + src.lineNumber + ")" : "";
      throw new Error("A component" + where + " is " + String(type) + ".\nUsually an import that does not exist or a missing export. Check the import lines at the top of that file.");
    }
    return React.createElement.apply(React, arguments);
  };

  var files = window.__PREVIEW_FILES__ || {};
  var hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

  // ---- in-preview navigation (next/link, useRouter, usePathname) ------------
  var currentPath = "/";
  var currentParams = {};
  var currentSearch = "";
  var navSubs = [];
  function navigate(href) {
    if (href && typeof href === "object") href = href.pathname;
    if (typeof href !== "string") return;
    currentSearch = href.split("#")[0].split("?")[1] || "";
    var p = href.split("#")[0].split("?")[0];
    if (p === "" || /^[a-z][a-z0-9+.-]*:/i.test(p)) return;
    if (p.charAt(0) !== "/") p = "/" + p;
    if (p.length > 1) p = p.replace(/\/+$/, "");
    currentPath = p;
    for (var i = 0; i < navSubs.length; i++) navSubs[i]();
  }

  // ---- module shims -------------------------------------------------------
  function passthrough(props) { return props && props.children != null ? props.children : null; }

  // ---- icons: real lucide icons (loaded from cdnjs), square placeholder only if one is missing ----
  var lucideIcons = (window.lucide && window.lucide.icons) || {};
  var ICON_ALIASES = {
    Home: "House", Edit: "SquarePen", Edit2: "Pen", Edit3: "PenLine", CheckCircle: "CircleCheckBig",
    CheckCircle2: "CircleCheck", AlertCircle: "CircleAlert", AlertTriangle: "TriangleAlert", XCircle: "CircleX",
    HelpCircle: "CircleHelp", BarChart: "ChartNoAxesColumn", BarChart2: "ChartNoAxesColumn", BarChart3: "ChartColumn",
    LineChart: "ChartLine", PieChart: "ChartPie", Unlock: "LockOpen", Loader2: "LoaderCircle", Filter: "Funnel",
    MoreHorizontal: "Ellipsis", MoreVertical: "EllipsisVertical", Slack: "Hash", Github: "Code", Twitter: "Share2"
  };
  function findIcon(key) {
    key = String(key);
    var base = key.replace(/^Lucide/, "").replace(/Icon$/, "");
    var tries = [key, base, ICON_ALIASES[base]];
    for (var i = 0; i < tries.length; i++) {
      if (tries[i] && hasOwn(lucideIcons, tries[i]) && Array.isArray(lucideIcons[tries[i]])) return lucideIcons[tries[i]];
    }
    return null;
  }
  function camel(n) { return n.replace(/-([a-z])/g, function (_m, c) { return c.toUpperCase(); }); }
  function makeIcon(key) {
    var node = findIcon(key);
    // some lucide builds store an icon as ["svg", attrs, [children]]; others as just [children]
    if (node && node[0] === "svg" && Array.isArray(node[2])) node = node[2];
    if (node) node = node.filter(function (part) { return Array.isArray(part) && typeof part[0] === "string"; });
    return function Icon(props) {
      props = props || {};
      var size = props.size || props.width || 24;
      var attrs = {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: props.color || "currentColor",
        strokeWidth: props.strokeWidth || 2, strokeLinecap: "round", strokeLinejoin: "round",
        className: props.className ? "lucide " + props.className : "lucide", "aria-hidden": "true",
        style: props.style, onClick: props.onClick
      };
      var kids;
      if (node) {
        kids = node.map(function (part, i) {
          var a = { key: i };
          var src = part[1] || {};
          for (var k in src) a[camel(k)] = src[k];
          return React.createElement(part[0], a);
        });
      } else {
        kids = []; // unknown icon: draw nothing instead of a placeholder box
      }
      return React.createElement.apply(React, ["svg", attrs].concat(kids));
    };
  }
  var iconCache = {};

  function Link(props) {
    var p = {};
    for (var k in props) if (k !== "href" && k !== "prefetch" && k !== "replace" && k !== "scroll") p[k] = props[k];
    var target = props.href && typeof props.href === "object" ? props.href.pathname : props.href;
    p.href = typeof target === "string" ? target : "#";
    var userClick = props.onClick;
    p.onClick = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      if (userClick) userClick(e);
      navigate(props.href);
    };
    return React.createElement("a", p, props.children);
  }

  function NextImage(props) {
    var p = {};
    for (var k in props) if (k !== "fill" && k !== "priority" && k !== "quality" && k !== "placeholder" && k !== "blurDataURL" && k !== "unoptimized") p[k] = props[k];
    if (!p.alt) p.alt = "";
    return React.createElement("img", p);
  }

  var noop = function () {};
  var router = { push: navigate, replace: navigate, back: noop, forward: noop, refresh: noop, prefetch: noop };

  var MOTION_PROPS = ["initial", "animate", "exit", "transition", "variants", "whileHover", "whileTap", "whileInView", "whileFocus", "whileDrag", "viewport", "layout", "layoutId", "drag", "dragConstraints", "custom", "onAnimationComplete", "transformTemplate"];
  var TAGS = /^(a|abbr|article|aside|b|button|canvas|circle|code|div|em|figure|footer|form|g|h[1-6]|header|hr|i|img|input|label|li|line|main|nav|ol|option|p|path|polygon|pre|rect|section|select|small|span|strong|svg|table|tbody|td|text|textarea|th|thead|tr|ul|video)$/;
  var RESERVED = /^(prototype|displayName|defaultProps|propTypes|contextTypes|name|length|caller|arguments|isReactComponent|then|toJSON|call|apply|bind)$/;
  var tagCache = {};
  function tagComponent(tag) {
    return tagCache[tag] || (tagCache[tag] = function (props) {
      var p = {};
      for (var k in props) if (MOTION_PROPS.indexOf(k) === -1) p[k] = props[k];
      return React.createElement(tag, p, props && props.children);
    });
  }
  // Packages the preview does not have (for example framer-motion): motion.div renders a plain div,
  // other components just show their children, use* hooks return an empty object. Nothing is undefined.
  function makeStub() {
    var target = function () {};
    return new Proxy(target, {
      get: function (_t, key) {
        if (key === "__esModule") return true;
        if (typeof key !== "string") return undefined;
        if (key === "default") return stubRoot;
        if (RESERVED.test(key) || key === "$$typeof") return undefined;
        if (/^use[A-Z]/.test(key)) return function () { return {}; };
        if (TAGS.test(key)) return tagComponent(key);
        if (/^[A-Z]/.test(key)) return passthrough;
        return makeStub();
      },
      apply: function (_t, _this, args) {
        var a = args[0];
        if (typeof a === "function" || typeof a === "string") return a;
        return a && a.children != null ? a.children : null;
      }
    });
  }
  var stubRoot = makeStub();
  function stubModule(name) {
    if (notices.indexOf(name) === -1) notices.push(name);
    return stubRoot;
  }

  function iconFor(key) { return iconCache[key] || (iconCache[key] = makeIcon(key)); }
  var lucideNamespace = new Proxy({}, {
    get: function (_t, key) { return typeof key === "string" && key !== "then" ? iconFor(key) : undefined; },
    has: function () { return true; }
  });

  var modules = {
    "react": AppReact,
    "react-dom": window.ReactDOM,
    "react-dom/client": window.ReactDOM,
    "react/jsx-runtime": { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment },
    "next/link": { __esModule: true, default: Link },
    "next/image": { __esModule: true, default: NextImage },
    "next/navigation": {
      useRouter: function () { return router; },
      usePathname: function () { return currentPath; },
      useSearchParams: function () { return new URLSearchParams(currentSearch); },
      useParams: function () { return currentParams; },
      redirect: noop, notFound: noop
    },
    "next/head": { __esModule: true, default: passthrough },
    "next/font/google": new Proxy({}, {
      get: function (_t, key) {
        return key === "__esModule" ? false : function () { return { className: "", style: {}, variable: "" }; };
      }
    }),
    "next-auth/react": {
      useSession: function () { return { data: null, status: "unauthenticated" }; },
      signIn: function (provider, opts) {
        var o = opts && typeof opts === "object" ? opts : {};
        var okResult = { ok: true, error: null, status: 200, url: "/" };
        if (typeof provider === "string") {
          // signIn("credentials" | "google" | ...): the preview signs the visitor in right away.
          if (o.redirect !== false) navigate(o.callbackUrl || (matchPage("/dashboard") ? "/dashboard" : "/"));
          return Promise.resolve(okResult);
        }
        var cands = ["/login", "/signin", "/sign-in", "/auth/login", "/auth/signin", "/auth"];
        for (var i = 0; i < cands.length; i++) { if (matchPage(cands[i])) { navigate(cands[i]); break; } }
        return Promise.resolve(okResult);
      },
      signOut: function () { navigate("/"); return Promise.resolve(undefined); },
      SessionProvider: passthrough
    },
    "lucide-react": new Proxy({}, {
      get: function (_t, key) {
        if (key === "__esModule") return true; // so "import * as Icons from 'lucide-react'" keeps working
        if (typeof key !== "string" || key === "default" || key === "then") return undefined;
        if (key === "icons") return lucideNamespace;
        if (key === "createLucideIcon") return function (name) { return iconFor(name); };
        return iconFor(key);
      },
      has: function () { return true; }
    })
  };

  // ---- tiny module system over the generated files -------------------------
  var EXT = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];
  var cache = {};

  function normPath(p) {
    var out = [];
    p.split("/").forEach(function (seg) {
      if (!seg || seg === ".") return;
      if (seg === "..") out.pop(); else out.push(seg);
    });
    return out.join("/");
  }
  function dirOf(p) { var i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); }

  function resolveLocal(from, spec) {
    var bases = [];
    if (spec.indexOf("@/") === 0) { var b = normPath(spec.slice(2)); bases.push(b, "src/" + b); }
    else if (spec.charAt(0) === ".") bases.push(normPath(dirOf(from) + "/" + spec));
    else return null;
    for (var i = 0; i < bases.length; i++)
      for (var j = 0; j < EXT.length; j++)
        if (hasOwn(files, bases[i] + EXT[j])) return bases[i] + EXT[j];
    return null;
  }

  function makeRequire(from) {
    return function (name) {
      if (hasOwn(modules, name)) return modules[name];
      if (/\.(css|scss|sass)$/.test(name)) return {};
      var local = resolveLocal(from, name);
      if (local) return loadFile(local);
      return stubModule(name);
    };
  }

  function loadFile(path) {
    if (cache[path]) return cache[path].exports;
    var mod = { exports: {} };
    cache[path] = mod;
    if (/\.json$/.test(path)) { mod.exports = JSON.parse(files[path]); return mod.exports; }
    var compiled;
    try {
      compiled = window.Babel.transform(files[path], {
        filename: path,
        presets: [["typescript", { isTSX: true, allExtensions: true }], ["react", { development: true }]],
        plugins: ["transform-modules-commonjs"],
        sourceType: "module"
      }).code;
    } catch (err) {
      throw new Error("Could not compile " + path + ":\n" + String(err && err.message ? err.message : err));
    }
    try {
      new Function("require", "module", "exports", "React", compiled)(makeRequire(path), mod, mod.exports, AppReact);
    } catch (err) {
      throw new Error("Error while loading " + path + ":\n" + String(err && err.message ? err.message : err));
    }
    return mod.exports;
  }

  // ---- routing: app/**/page.tsx --------------------------------------------
  function matchPage(path) {
    var segs = path === "/" ? [] : path.slice(1).split("/");
    var best = null;
    Object.keys(files).forEach(function (k) {
      if (!/^(src\/)?app\/(.*\/)?page\.(tsx|jsx|ts|js)$/.test(k)) return;
      var rel = k.replace(/^(src\/)?app\//, "").replace(/(^|\/)page\.(tsx|jsx|ts|js)$/, "");
      var parts = rel ? rel.split("/") : [];
      parts = parts.filter(function (x) { return !/^\(.*\)$/.test(x); });
      if (parts.length !== segs.length) return;
      var params = {}, dyn = 0, ok = true;
      for (var i = 0; i < parts.length; i++) {
        var m = parts[i].match(/^\[\.*([^\]]+)\]$/);
        if (m) { params[m[1]] = segs[i]; dyn++; }
        else if (parts[i] !== segs[i]) { ok = false; break; }
      }
      if (ok && (!best || dyn < best.dyn)) best = { file: k, params: params, dyn: dyn };
    });
    if (!best && path === "/") {
      var any = Object.keys(files).filter(function (k) { return /\.(tsx|jsx)$/.test(k); })[0];
      if (any) best = { file: any, params: {}, dyn: 0 };
    }
    return best;
  }

  function pickComponent(exp) {
    var C = exp && exp.default;
    if (typeof C === "function" || (C && typeof C === "object")) return C;
    for (var key in exp) {
      if (typeof exp[key] === "function" && /^[A-Z]/.test(key)) return exp[key];
    }
    return null;
  }

  // ---- mount --------------------------------------------------------------
  function Boundary(props) {
    React.Component.call(this, props);
    this.state = { error: null };
  }
  Boundary.prototype = Object.create(React.Component.prototype);
  Boundary.prototype.constructor = Boundary;
  Boundary.getDerivedStateFromError = function (error) { return { error: error }; };
  Boundary.prototype.componentDidCatch = function (_error, info) {
    var st = info && info.componentStack ? String(info.componentStack).split("\n").slice(0, 9).join("\n") : "";
    if (st) this.setState({ stack: st });
  };
  Boundary.prototype.render = function () {
    if (this.state.error) {
      return React.createElement("pre", {
        style: { margin: 24, padding: "16px 18px", border: "1px solid #7f1d1d", background: "#1c0a0a", color: "#fecaca", borderRadius: 12, font: "13px/1.5 ui-monospace,Menlo,monospace", whiteSpace: "pre-wrap" }
      }, "The generated app crashed:\n\n" + String(this.state.error && this.state.error.message || this.state.error) + (this.state.stack ? "\n\nWhere:" + this.state.stack : ""));
    }
    return this.props.children;
  };

  // A page written as "export default async function Page()" (a server component) cannot be drawn by React in the browser:
  // it returns a Promise. This wrapper waits for the Promise and draws the result, so such pages still show up here.
  function AsyncPage(props) {
    var st = React.useState({ done: false, el: null, err: null });
    var setSt = st[1];
    React.useEffect(function () {
      var dead = false;
      Promise.resolve()
        .then(function () { return props.Component(props.pageProps); })
        .then(function (el) { if (!dead) setSt({ done: true, el: el, err: null }); })
        .catch(function (e) { if (!dead) setSt({ done: true, el: null, err: e }); });
      return function () { dead = true; };
    }, []);
    if (st[0].err) throw st[0].err;
    if (!st[0].done) return React.createElement("div", { style: { padding: 24, color: "#94a3b8", font: "14px system-ui,sans-serif" } }, "Loading...");
    return st[0].el;
  }

  function PreviewApp() {
    var st = React.useState(0);
    var setTick = st[1];
    React.useEffect(function () {
      var f = function () { setTick(function (n) { return n + 1; }); };
      navSubs.push(f);
      return function () { navSubs.splice(navSubs.indexOf(f), 1); };
    }, []);

    var m = matchPage(currentPath);
    if (!m) {
      return React.createElement("pre", {
        style: { margin: 24, padding: "16px 18px", border: "1px solid #334155", background: "#0f172a", color: "#cbd5e1", borderRadius: 12, font: "13px/1.5 ui-monospace,Menlo,monospace", whiteSpace: "pre-wrap" }
      }, "No page exists for " + currentPath + " in this app.\nPages found: " + (Object.keys(files).filter(function (k) { return /page\.(tsx|jsx)$/.test(k); }).join(", ") || "none"));
    }
    currentParams = m.params;
    var Component = pickComponent(loadFile(m.file));
    if (!Component) throw new Error(m.file + " does not export a React component (expected: export default function Page() { ... }).");
    var pageProps = { params: m.params, searchParams: Object.fromEntries(new URLSearchParams(currentSearch)) };
    if (Object.prototype.toString.call(Component) === "[object AsyncFunction]") {
      return React.createElement(AsyncPage, { key: currentPath, Component: Component, pageProps: pageProps });
    }
    return React.createElement(Component, { key: currentPath, params: pageProps.params, searchParams: pageProps.searchParams });
  }

  if (!Object.keys(files).length) {
    showError("Nothing to preview", "The frontend has no files yet. Click Build App.");
    return;
  }

  // Plain <a href="/page"> links and <form> submits would otherwise navigate (and blank) the iframe.
  document.addEventListener("click", function (e) {
    if (!e || e.defaultPrevented) return;
    var el = e.target;
    while (el && el.nodeType === 1 && el.tagName !== "A") el = el.parentNode;
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    var href = el.getAttribute("href");
    if (href == null) return;
    e.preventDefault();
    if (href.charAt(0) === "#") {
      var t = href.length > 1 ? document.getElementById(href.slice(1)) : null;
      if (t && t.scrollIntoView) t.scrollIntoView({ behavior: "smooth" });
      return;
    }
    navigate(href);
  });
  document.addEventListener("submit", function (e) { if (e && !e.defaultPrevented) e.preventDefault(); });

  window.addEventListener("error", function (e) {
    if (e && e.message && !/ResizeObserver/.test(e.message)) console.error(e.message);
  });

  // Temporary demo backend + demo logins (see lib/preview-demo.ts). The demo data is a hidden file of the build.
  var demoData = null;
  try { demoData = files["__preview__/demo.json"] ? JSON.parse(files["__preview__/demo.json"]) : null; } catch (e) { demoData = null; }
  if (window.__installDemoBackend) window.__installDemoBackend(demoData, navigate, function () { return currentPath; });

  window.ReactDOM.createRoot(root).render(
    React.createElement(Boundary, null, React.createElement(PreviewApp))
  );

  if (notices.length) {
    var bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:8px;bottom:8px;max-width:calc(100% - 16px);padding:6px 10px;border-radius:8px;background:#1e293bcc;color:#cbd5e1;font:11px system-ui,sans-serif;z-index:2147483647";
    bar.textContent = "Not available in preview (stubbed): " + notices.join(", ");
    document.body.appendChild(bar);
  }
})();
`;

export function buildPreviewHtml(frontendCode: string): string {
  // Scripts only from the pinned CDNs; no network access (connect-src 'none') so the
  // previewed code can't call APIs or send data anywhere.
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://cdn.tailwindcss.com",
    "style-src 'unsafe-inline' https://cdn.tailwindcss.com https://cdnjs.cloudflare.com",
    "img-src data: blob: https:",
    "font-src data: https:",
    "connect-src 'none'",
    "form-action 'none'",
  ].join("; ");

  const fileMap: Record<string, string> = {};
  for (const f of parseFiles(frontendCode, "app/page.tsx")) fileMap[f.path] = f.content;
  // the same Tailwind colours and theme as the real site (lib/design), so the preview looks like what is exported
  const themeStyle = (fileMap[THEME_PATH] || themeCss(THEMES.indigo)).replace(/<\//g, "<\\/");

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <script>${STORAGE_SHIM}</script>
    <script>${PROCESS_SHIM}</script>
    <script src="${TAILWIND_URL}"></script>
    <script>tailwind.config = { theme: { extend: ${toScriptJson(TAILWIND_THEME_EXTEND)} } };</script>
    <style>
      html, body { margin: 0; min-height: 100%; background: #090d16; color: #fff; font-family: system-ui, sans-serif; }
      #boot { padding: 24px; color: #64748b; font-size: 13px; }
    </style>
    <style>${themeStyle}</style>
  </head>
  <body>
    <div id="root"><div id="boot">Starting preview…</div></div>
    <script src="${REACT_URL}"></script>
    <script src="${REACT_DOM_URL}"></script>
    <script src="${BABEL_URL}"></script>
    <script src="${LUCIDE_URL}"></script>
    <script>if(!window.lucide){document.write('<scr'+'ipt src="${LUCIDE_FALLBACK_URL}"></scr'+'ipt>')}</script>
    <script>window.__PREVIEW_FILES__ = ${toScriptJson(fileMap)};</script>
    <script>${DEMO_BACKEND}</script>
    <script>${RUNTIME}</script>
  </body>
</html>`;
}