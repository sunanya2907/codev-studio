// The TEMPORARY DEMO BACKEND that runs inside the Live Preview iframe.
//
// Before exporting, a person must be able to test the whole website on the platform: log in, browse real-looking data,
// add to cart and check out, and use the admin dashboard (create / edit / delete, upload images, edit site content).
// The preview has no server, so this small in-memory "server" answers every /api/... call. Its data comes from
// "__preview__/demo.json" (written by the demo-data agent for each build). Nothing leaves the iframe, and everything
// resets when the preview is reloaded. Written in plain JavaScript (no backticks, no template placeholders) because it
// is embedded as a string in the preview page.
export const DEMO_BACKEND = String.raw`
(function () {
  var DAY = 86400000;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function norm(s) { return String(s).toLowerCase().replace(/[^a-z0-9]/g, ""); }
  function now() { return new Date().toISOString(); }
  var uid = 0;
  function newId(p) { uid += 1; return (p || "d") + Date.now().toString(36) + uid; }
  function json(status, data, delay) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve(new Response(JSON.stringify(data), { status: status, headers: { "Content-Type": "application/json" } }));
      }, delay == null ? 120 : delay);
    });
  }
  function err(status, msg) { return json(status, { error: msg }); }

  window.__installDemoBackend = function (demo, navigate, getPath) {
    demo = demo && typeof demo === "object" ? demo : {};
    var shape = demo.shape || {};
    var LIST = shape.list || "array";
    var ITEM = shape.item || "bare";
    var USER_ROLE = typeof demo.userRole === "string" && demo.userRole ? demo.userRole : "USER";

    var accounts = [
      { id: "demo-admin", name: "Demo Admin", email: "admin@demo.test", password: "Admin@12345", role: "ADMIN" },
      { id: "demo-user", name: "Demo User", email: "user@demo.test", password: "User@12345", role: USER_ROLE }
    ];
    (Array.isArray(demo.extraAccounts) ? demo.extraAccounts : []).slice(0, 3).forEach(function (a, i) {
      if (a && a.email && a.password && a.role) {
        accounts.push({ id: "demo-" + norm(a.role) + (i || ""), name: a.name || ("Demo " + a.role), email: String(a.email).toLowerCase(), password: String(a.password), role: String(a.role) });
      }
    });

    var seed = JSON.stringify({ collections: demo.collections || {}, settings: demo.settings || {} });
    var db = null;
    var session = null;

    function reset() {
      var s = JSON.parse(seed);
      db = { collections: {}, settings: s.settings || {} };
      Object.keys(s.collections || {}).forEach(function (k) {
        if (Array.isArray(s.collections[k]) && norm(k) !== "users") db.collections[k] = s.collections[k];
      });
      db.collections.users = accounts.map(function (a) { return { id: a.id, name: a.name, email: a.email, password: a.password, role: a.role, createdAt: now(), updatedAt: now(), blockedAt: null }; });
      session = null;
    }
    reset();

    function publicUser(u) {
      if (!u) return null;
      var o = {};
      for (var k in u) if (k !== "password" && k !== "passwordHash") o[k] = u[k];
      return o;
    }
    function authBody(u) {
      var p = publicUser(u);
      var o = { user: p, ok: true, success: true };
      for (var k in p) o[k] = p[k];
      o.user = p;
      return o;
    }
    function me() {
      if (!session) return null;
      var u = db.collections.users.filter(function (x) { return x.id === session; })[0];
      return u && !u.blockedAt ? u : null;
    }
    function isAdmin(u) { return !!u && u.role === "ADMIN"; }

    // ---- collections ----------------------------------------------------------------------------------------
    function findKey(seg) {
      var n = norm(seg), keys = Object.keys(db.collections);
      var tries = [n, n + "s", n + "es", n.replace(/ies$/, "y"), n.replace(/es$/, ""), n.replace(/s$/, "")];
      for (var t = 0; t < tries.length; t++) {
        for (var i = 0; i < keys.length; i++) if (norm(keys[i]) === tries[t]) return keys[i];
      }
      return null;
    }
    function singular(name) {
      return String(name).replace(/ies$/, "y").replace(/ses$/, "s").replace(/s$/, "");
    }
    function wrapList(name, rows, total) {
      if (LIST === "array") return rows;
      var o = {};
      o[LIST === "resource" ? name : LIST] = rows;
      o.total = total == null ? rows.length : total;
      return o;
    }
    function wrapItem(name, row, extra) {
      if (ITEM === "bare") {
        if (!extra) return row;
        var c = clone(row); for (var k in extra) c[k] = extra[k]; return c;
      }
      var o = {};
      o[ITEM === "resource" ? singular(name) : ITEM] = row;
      if (extra) for (var k2 in extra) o[k2] = extra[k2];
      return o;
    }
    function outRow(key, row) { return key === "users" ? publicUser(row) : row; }

    function applyQuery(rows, q) {
      var out = rows.slice();
      var skip = { page: 1, limit: 1, take: 1, skip: 1, sort: 1, order: 1, sortby: 1, orderby: 1, q: 1, search: 1, query: 1 };
      var text = q.get("q") || q.get("search") || q.get("query");
      if (text) {
        var t = text.toLowerCase();
        out = out.filter(function (r) {
          for (var k in r) if (typeof r[k] === "string" && k !== "password" && r[k].toLowerCase().indexOf(t) >= 0) return true;
          return false;
        });
      }
      q.forEach(function (v, k) {
        if (skip[k.toLowerCase()] || v === "" || v === "all" || v === "All") return;
        out = out.filter(function (r) { return r[k] == null ? true : String(r[k]).toLowerCase() === String(v).toLowerCase(); });
      });
      var sort = q.get("sort") || q.get("sortBy") || q.get("orderBy");
      if (sort) {
        var dir = (q.get("order") || "asc").toLowerCase() === "desc" ? -1 : 1;
        var m = /^(.+)[:_-](asc|desc)$/.exec(sort);
        if (m) { sort = m[1]; dir = m[2] === "desc" ? -1 : 1; }
        out.sort(function (a, b) { return a[sort] > b[sort] ? dir : a[sort] < b[sort] ? -dir : 0; });
      }
      var total = out.length;
      var limit = parseInt(q.get("limit") || q.get("take") || "0", 10);
      if (limit > 0) {
        var page = Math.max(1, parseInt(q.get("page") || "1", 10));
        var skipN = q.get("skip") ? parseInt(q.get("skip"), 10) : (page - 1) * limit;
        out = out.slice(skipN, skipN + limit);
      }
      return { rows: out, total: total };
    }

    function stats() {
      var o = { counts: {} };
      Object.keys(db.collections).forEach(function (k) { o[k] = db.collections[k].length; o.counts[k] = db.collections[k].length; });
      var orders = db.collections.orders || [];
      var revenue = 0;
      orders.forEach(function (r) { if (r.status !== "CANCELLED") revenue += Number(r.total) || 0; });
      o.revenue = Math.round(revenue * 100) / 100;
      o.totalRevenue = o.revenue;
      o.totalUsers = o.users; o.totalOrders = orders.length; o.totalProducts = (db.collections.products || []).length;
      o.recentOrders = orders.slice(-5).reverse();
      o.recentUsers = db.collections.users.slice(-5).reverse().map(publicUser);
      o.recent = o.recentOrders;
      return o;
    }

    // ---- request handling -----------------------------------------------------------------------------------
    async function readBody(init, input) {
      var b = init && init.body;
      if (b == null && input && typeof input.text === "function") { try { b = await input.text(); } catch (e) { b = null; } }
      if (b == null) return {};
      if (typeof FormData !== "undefined" && b instanceof FormData) return b;
      if (typeof b === "string") { try { return JSON.parse(b); } catch (e) { return {}; } }
      return {};
    }
    function fileToDataUrl(file) {
      return new Promise(function (resolve, reject) {
        var r = new FileReader();
        r.onload = function () { resolve(String(r.result)); };
        r.onerror = function () { reject(new Error("Could not read the file")); };
        r.readAsDataURL(file);
      });
    }

    async function handle(method, url, body) {
      var path = url.pathname.replace(/\/+$/, "") || "/";
      var q = url.searchParams;
      var user = me();

      if (demo.custom && Object.prototype.hasOwnProperty.call(demo.custom, path) && method === "GET") return json(200, demo.custom[path]);

      // ---- auth ----
      if (path === "/api/auth/me") return user ? json(200, authBody(user)) : err(401, "Not signed in.");
      if (path === "/api/auth/login" || path === "/api/auth/admin-login") {
        var email = String(body.email || "").trim().toLowerCase();
        var u = db.collections.users.filter(function (x) { return x.email === email && x.password === body.password; })[0];
        if (!u || u.blockedAt) return err(401, "Invalid email or password.");
        if (path === "/api/auth/admin-login" && u.role !== "ADMIN") return err(401, "This account is not an administrator.");
        session = u.id;
        return json(200, authBody(u));
      }
      if (path === "/api/auth/register") {
        var em = String(body.email || "").trim().toLowerCase();
        if (!em || !body.password) return err(400, "Email and password are required.");
        if (String(body.password).length < 8) return err(400, "Password must be at least 8 characters.");
        if (db.collections.users.some(function (x) { return x.email === em; })) return err(409, "That email is already registered.");
        var nu = { id: newId("u"), name: body.name || em.split("@")[0], email: em, password: String(body.password), role: USER_ROLE, createdAt: now(), updatedAt: now(), blockedAt: null };
        db.collections.users.push(nu);
        session = nu.id;
        return json(201, authBody(nu));
      }
      if (path === "/api/auth/logout") { session = null; return json(200, { ok: true, success: true }); }
      if (path === "/api/auth/forgot-password") return json(200, { ok: true, message: "If that email exists, a reset link has been sent. (Demo: no email is sent.)" });
      if (path === "/api/auth/reset-password") return json(200, { ok: true, message: "Password updated. (Demo)" });
      if (path === "/api/profile") {
        if (!user) return err(401, "Please sign in.");
        if (method === "GET") return json(200, authBody(user));
        if (body.name) user.name = String(body.name).slice(0, 80);
        if (body.newPassword) {
          if (body.currentPassword !== user.password) return err(400, "Current password is wrong.");
          if (String(body.newPassword).length < 8) return err(400, "New password must be at least 8 characters.");
          user.password = String(body.newPassword);
        }
        user.updatedAt = now();
        return json(200, authBody(user));
      }

      // ---- upload (admin) ----
      if (path === "/api/upload") {
        if (method !== "POST") return err(405, "Method not allowed.");
        if (!isAdmin(user)) return err(403, "You do not have access to this.");
        var file = body && typeof body.get === "function" ? body.get("file") : null;
        if (!file || typeof file === "string") return err(400, "No file was sent.");
        if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) return err(415, "Only PNG, JPG, WEBP or GIF images are allowed.");
        if (file.size > 2 * 1024 * 1024) return err(413, "Image is too large (2 MB at most).");
        try { return json(200, { url: await fileToDataUrl(file) }, 250); } catch (e) { return err(500, "Upload failed."); }
      }

      // ---- site content ----
      if (path === "/api/settings") return json(200, { settings: db.settings });
      if (path === "/api/admin/settings") {
        if (!isAdmin(user)) return err(user ? 403 : 401, user ? "You do not have access to this." : "Please sign in.");
        if (method === "GET") return json(200, { settings: db.settings });
        var incoming = body && body.settings && typeof body.settings === "object" ? body.settings : body;
        for (var sk in incoming) if (typeof incoming[sk] === "string" || incoming[sk] == null) db.settings[sk] = incoming[sk] == null ? "" : String(incoming[sk]).slice(0, 5000);
        return json(200, { settings: db.settings });
      }
      if (path === "/api/contact" && method === "POST") {
        var mk = findKey("messages") || findKey("contactmessages") || "messages";
        (db.collections[mk] = db.collections[mk] || []).push({ id: newId("m"), name: body.name, email: body.email, subject: body.subject, message: body.message, createdAt: now() });
        return json(201, { ok: true, success: true, message: "Message sent. (Demo)" });
      }

      // ---- checkout: only productId + qty come from the browser, the "server" computes the money ----
      if ((path === "/api/orders" || path === "/api/checkout") && method === "POST") {
        if (!user) return err(401, "Please sign in to check out.");
        var items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return err(400, "Your cart is empty.");
        var pk = findKey("products");
        var products = pk ? db.collections[pk] : [];
        var lines = [], total = 0;
        for (var i = 0; i < items.length; i++) {
          var qty = Math.floor(Number(items[i].qty));
          var p = products.filter(function (x) { return String(x.id) === String(items[i].productId); })[0];
          if (!p || !(qty >= 1 && qty <= 99)) return err(400, "One of the items is not available any more.");
          if (typeof p.stock === "number" && p.stock < qty) return err(409, "Not enough stock for " + p.name + ".");
          lines.push({ productId: p.id, name: p.name, unitPrice: Number(p.price), qty: qty, imageUrl: p.imageUrl });
          total += Number(p.price) * qty;
        }
        lines.forEach(function (l) { var pp = products.filter(function (x) { return x.id === l.productId; })[0]; if (pp && typeof pp.stock === "number") pp.stock -= l.qty; });
        var ok = findKey("orders") || "orders";
        var order = { id: newId("o"), userId: user.id, status: "PENDING", total: Math.round(total * 100) / 100, items: lines, shipping: body.shipping || body.address || null, createdAt: now(), updatedAt: now() };
        (db.collections[ok] = db.collections[ok] || []).push(order);
        return json(201, wrapItem(ok, order));
      }

      if (path === "/api/admin/overview" || path === "/api/admin/stats" || path === "/api/admin/dashboard" || path === "/api/admin/analytics") {
        if (!isAdmin(user)) return err(user ? 403 : 401, user ? "You do not have access to this." : "Please sign in.");
        return json(200, stats());
      }

      // ---- generic REST over the demo collections: /api/<resource>[/<id>] and /api/admin/<resource>[/<id>] ----
      var m = /^\/api\/(admin\/)?([^\/]+)(?:\/([^\/]+))?(?:\/[^\/]+)?$/.exec(path);
      if (!m) return err(404, "Not found (demo backend).");
      var adminPath = !!m[1], seg = m[2], rid = m[3];
      if (adminPath && !isAdmin(user)) return err(user ? 403 : 401, user ? "You do not have access to this." : "Please sign in.");
      var key = findKey(seg);
      var writing = method !== "GET" && method !== "HEAD";
      if (writing && !user) return err(401, "Please sign in.");

      if (!key) {
        if (method === "GET") return rid ? err(404, "Not found.") : json(200, wrapList(seg, []));
        key = norm(seg); db.collections[key] = [];
      }
      var rows = db.collections[key];
      var owned = !isAdmin(user) && !adminPath && rows.some(function (r) { return r.userId != null; });
      var visible = function (r) { return !owned || (user && r.userId === user.id); };

      if (!rid) {
        if (method === "GET") {
          var res = applyQuery(rows.filter(visible), q);
          return json(200, wrapList(key, res.rows.map(function (r) { return outRow(key, r); }), res.total));
        }
        if (method === "POST") {
          if (key === "users") return err(405, "Use /api/auth/register.");
          var rec = {};
          for (var f in body) if (f !== "id" && f !== "createdAt" && f !== "updatedAt" && f !== "password" && f !== "passwordHash") rec[f] = body[f];
          if (!isAdmin(user) || rec.userId == null) { if (!isAdmin(user)) rec.userId = user.id; }
          rec.id = newId(norm(key).charAt(0)); rec.createdAt = now(); rec.updatedAt = now();
          rows.push(rec);
          return json(201, wrapItem(key, rec));
        }
        return err(405, "Method not allowed.");
      }

      var idx = -1;
      for (var r = 0; r < rows.length; r++) if (String(rows[r].id) === String(rid) || (rows[r].slug && String(rows[r].slug) === String(rid))) { idx = r; break; }
      if (idx < 0 || !visible(rows[idx])) return err(404, "Not found.");
      var row = rows[idx];
      if (method === "GET") return json(200, wrapItem(key, outRow(key, row)));
      if (method === "PATCH" || method === "PUT") {
        for (var g in body) {
          if (g === "id" || g === "createdAt" || g === "password" || g === "passwordHash") continue;
          if (key === "users" && !isAdmin(user)) continue;
          if (key === "users" && g === "blocked") { row.blockedAt = body[g] ? now() : null; continue; }
          if (key === "users" && row.id === user.id && (g === "role" || g === "blockedAt")) continue;
          row[g] = body[g];
        }
        row.updatedAt = now();
        return json(200, wrapItem(key, outRow(key, row)));
      }
      if (method === "DELETE") {
        if (key === "users" && (row.id === user.id)) return err(400, "You cannot delete your own account.");
        rows.splice(idx, 1);
        return json(200, { ok: true, success: true });
      }
      return err(405, "Method not allowed.");
    }

    window.fetch = async function (input, init) {
      var req = typeof input === "string" ? null : input;
      var rawUrl = typeof input === "string" ? input : (input && input.url) || String(input);
      var method = String((init && init.method) || (req && req.method) || "GET").toUpperCase();
      var url;
      try { url = new URL(rawUrl, "http://preview.local"); } catch (e) { return err(400, "Bad URL"); }
      if (!/^\/api\//.test(url.pathname)) {
        return Promise.reject(new TypeError("Only the demo /api/ backend is available in the preview"));
      }
      try {
        var body = method === "GET" || method === "HEAD" ? {} : await readBody(init, req);
        return await handle(method, url, body);
      } catch (e) {
        return err(500, "Demo backend error: " + (e && e.message ? e.message : e));
      }
    };

    // ---- the "Demo access" panel: temporary logins + reset ----------------------------------------------------
    function el(tag, css, text) {
      var e = document.createElement(tag);
      if (css) e.style.cssText = css;
      if (text != null) e.textContent = text;
      return e;
    }
    function setNative(input, value) {
      var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value");
      if (d && d.set) d.set.call(input, value); else input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    function fillForm(acc) {
      var inputs = [].slice.call(document.querySelectorAll("input"));
      var pw = inputs.filter(function (i) { return i.type === "password"; })[0];
      if (!pw) return false;
      var em = inputs.filter(function (i) {
        return i.type === "email" || /e-?mail|user|login/i.test((i.name || "") + (i.id || "") + (i.placeholder || "") + (i.getAttribute("autocomplete") || ""));
      })[0];
      if (em) setNative(em, acc.email);
      setNative(pw, acc.password);
      return true;
    }

    var FONT = "font:12px/1.4 system-ui,sans-serif;";
    var btnCss = "cursor:pointer;border:1px solid #475569;background:#1e293b;color:#e2e8f0;border-radius:8px;padding:6px 10px;" + FONT;
    var host = el("div", "position:fixed;right:10px;bottom:10px;z-index:2147483646;" + FONT);
    var panel = el("div", "display:none;width:300px;max-width:calc(100vw - 20px);max-height:70vh;overflow:auto;margin-bottom:8px;padding:12px;border-radius:12px;background:#0f172af2;border:1px solid #334155;color:#e2e8f0;box-shadow:0 10px 30px #0008;");
    var toggle = el("button", "cursor:pointer;border:1px solid #6366f1;background:#4f46e5;color:#fff;border-radius:999px;padding:8px 14px;font:600 12px system-ui,sans-serif;box-shadow:0 6px 18px #0006;", "🔑 Demo access");
    toggle.type = "button";
    host.appendChild(panel); host.appendChild(toggle);

    function render() {
      panel.textContent = "";
      var close = el("button", btnCss + "float:right;padding:2px 8px;", "✕");
      close.type = "button"; close.setAttribute("aria-label", "Close demo panel");
      close.onclick = function () { panel.style.display = "none"; };
      panel.appendChild(close);
      panel.appendChild(el("div", "font-weight:700;font-size:13px;margin-bottom:4px;", "Temporary demo database"));
      panel.appendChild(el("div", "color:#94a3b8;margin-bottom:10px;", "Test everything before you export: data, logins, cart, admin, uploads. It lives only in this preview and resets when you reload."));
      var u = me();
      panel.appendChild(el("div", "margin-bottom:8px;color:" + (u ? "#86efac" : "#fbbf24") + ";", u ? "Signed in as " + u.email + " (" + u.role + ")" : "Not signed in"));
      accounts.forEach(function (a) {
        var box = el("div", "border:1px solid #334155;border-radius:10px;padding:8px;margin-bottom:8px;");
        box.appendChild(el("div", "font-weight:600;", a.role === "ADMIN" ? "Administrator" : a.role === USER_ROLE ? "Normal user" : a.role));
        var cred = el("div", "margin:4px 0 6px;font-family:ui-monospace,Menlo,monospace;user-select:all;word-break:break-all;color:#cbd5e1;", a.email + "  /  " + a.password);
        box.appendChild(cred);
        var fill = el("button", btnCss + "margin-right:6px;", "Fill login form");
        fill.type = "button";
        fill.onclick = function () {
          if (!fillForm(a)) { navigate(a.role === "ADMIN" ? "/admin/login" : "/login"); setTimeout(function () { fillForm(a); }, 600); }
          panel.style.display = "none";
        };
        var go = el("button", btnCss, "Sign in now");
        go.type = "button";
        go.onclick = function () {
          session = a.id;
          navigate(a.role === "ADMIN" ? "/admin" : "/dashboard");
          render();
        };
        box.appendChild(fill); box.appendChild(go);
        panel.appendChild(box);
      });
      var out = el("button", btnCss + "margin-right:6px;", "Sign out");
      out.type = "button"; out.onclick = function () { session = null; navigate("/"); render(); };
      var rs = el("button", btnCss, "Reset demo data");
      rs.type = "button"; rs.onclick = function () { reset(); navigate("/"); render(); };
      panel.appendChild(out); panel.appendChild(rs);
    }
    toggle.onclick = function () {
      if (panel.style.display === "none") { render(); panel.style.display = "block"; } else panel.style.display = "none";
    };
    document.body.appendChild(host);
  };
})();
`;
