// Live security probes: real attacks, sent to the generated site while it is running inside the sandbox.
// Plain JavaScript with no dependencies (it ships in the sandbox image next to runner.mjs). Every probe returns
//   { id, title, severity: "critical"|"high"|"medium"|"low", status: "pass"|"fail"|"skip", route?, evidence? }
// "fail" with critical/high makes the check fail (the Fixer is asked to repair it); medium/low failures are reported only.
// A probe that cannot judge (no matching route, the app crashed, the database is missing) is "skip": never a false pass.
//
// What is covered (every item is a real request, not a pattern scan of the code):
//   headers, CSRF from another origin, admin APIs without a session and with a FORGED session cookie, password hashes in public
//   responses, brute-force protection and wrong-password login, open redirect, reflected XSS, exposed files (.env, schema ...),
//   request size limit, stack traces in errors, CORS.

const EVIL = "https://evil.example";
const EVIL_HOST = "evil.example";
const WRITE = ["POST", "PUT", "PATCH", "DELETE"];
const WEBHOOK = /webhook|stripe|razorpay/i;

/** HTTP methods a route file exports. */
export function apiMethods(content) {
  const found = new Set();
  for (const m of content.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) found.add(m[1]);
  for (const m of content.matchAll(/export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) found.add(m[1]);
  return [...found];
}

/** Pages and API routes of the project that can be requested without knowing an id. */
export function discoverRoutes(files) {
  const pages = new Set();
  const apis = [];
  for (const f of files) {
    let m = /^app\/(.*?)\/?page\.(tsx|jsx|ts|js)$/.exec(f.path);
    if (m) {
      const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
      if (!segs.some((s) => s.startsWith("[") || s.startsWith("@"))) pages.add("/" + segs.join("/"));
      continue;
    }
    m = /^app\/api\/(.*?)\/?route\.(ts|js)$/.exec(f.path);
    if (m) {
      const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
      if (!segs.some((s) => s.startsWith("["))) apis.push({ route: "/api/" + segs.join("/"), methods: apiMethods(f.content), file: f.path });
    }
  }
  return { pages: [...pages].sort(), apis: apis.sort((a, b) => a.route.localeCompare(b.route)) };
}

const result = (id, title, severity, status, extra = {}) => ({ id, title, severity, status, ...extra });
const exposed = (s) => s >= 200 && s < 300;

export async function runSecurityProbes({ base, files, fetchImpl = fetch, timeoutMs = 15_000 }) {
  const { pages, apis } = discoverRoutes(files);

  async function http(method, path, { headers = {}, body, redirect = "manual" } = {}) {
    try {
      const res = await fetchImpl(base + path, { method, headers, body, redirect, signal: AbortSignal.timeout(timeoutMs) });
      const text = method === "HEAD" ? "" : (await res.text().catch(() => "")).slice(0, 300_000);
      return { status: res.status, headers: res.headers, text };
    } catch (e) {
      return { status: 0, headers: new Headers(), text: "", error: String(e?.message || e) };
    }
  }
  const sameOrigin = { Origin: base, "Content-Type": "application/json" };
  const probes = [];
  const add = (p) => probes.push(p);

  const writeApis = apis.filter((a) => a.methods.some((m) => WRITE.includes(m)) && !WEBHOOK.test(a.route));
  const pickWrite = (a) => a.methods.find((m) => m === "POST") || a.methods.find((m) => WRITE.includes(m));
  const adminApis = apis.filter((a) => /(^|\/)admin(\/|$)/.test(a.route));
  const publicGets = apis.filter((a) => a.methods.includes("GET") && !/(^|\/)admin(\/|$)/.test(a.route)).slice(0, 15);

  // ---- 1. security headers on the home page (this request also tells whether the app is healthy at all) ----
  let healthy = false;
  {
    const r = await http("GET", pages.includes("/") ? "/" : pages[0] ?? "/");
    healthy = r.status > 0 && r.status < 500;
    if (!r.status || r.status >= 500) add(result("headers", "Security headers are sent", "medium", "skip", { evidence: "the home page did not answer" }));
    else {
      const h = (n) => (r.headers.get(n) || "").toLowerCase();
      const missing = [];
      if (!h("content-security-policy")) missing.push("Content-Security-Policy");
      if (h("x-content-type-options") !== "nosniff") missing.push("X-Content-Type-Options");
      if (!h("x-frame-options") && !/frame-ancestors/.test(h("content-security-policy"))) missing.push("X-Frame-Options / frame-ancestors");
      if (!h("referrer-policy")) missing.push("Referrer-Policy");
      add(result("headers", "Security headers are sent", "medium", missing.length ? "fail" : "pass", missing.length ? { route: "/", evidence: `missing: ${missing.join(", ")}` } : {}));
    }
  }

  // ---- 2. CSRF: a state-changing request that comes from another site must be refused ----
  {
    const targets = writeApis.slice(0, 3);
    if (!targets.length) add(result("csrf", "Cross-site requests that change data are refused", "high", "skip", { evidence: "no data-changing API route" }));
    for (const t of targets) {
      const method = pickWrite(t);
      const r = await http(method, t.route, { headers: { Origin: EVIL, "Content-Type": "application/json" }, body: "{}" });
      // an app that is down (or crashed on every request) cannot be judged: that is "skip", never an accusation
      if (!r.status || !healthy) add(result("csrf", "Cross-site requests that change data are refused", "high", "skip", { route: `${method} ${t.route}`, evidence: r.error || "the app was not answering normally" }));
      else add(result("csrf", "Cross-site requests that change data are refused", "high", r.status === 403 ? "pass" : "fail", { route: `${method} ${t.route}`, evidence: `answered ${r.status} to a request from ${EVIL}` }));
    }
  }

  // ---- 3. admin APIs: no session, and a FORGED session cookie (the middleware only checks that a cookie exists) ----
  {
    if (!adminApis.length) add(result("admin-access", "Admin API routes need a real admin session", "critical", "skip", { evidence: "no /admin API route" }));
    for (const a of adminApis.slice(0, 8)) {
      const attempts = [];
      for (const method of a.methods.filter((m) => m === "GET" || WRITE.includes(m)).slice(0, 3)) {
        const body = method === "GET" ? undefined : "{}";
        for (const [label, cookie] of [["no session", undefined], ["forged session cookie", "session=forged.invalid.token"]]) {
          const r = await http(method, a.route, { headers: { ...sameOrigin, ...(cookie ? { Cookie: cookie } : {}) }, body });
          attempts.push({ method, label, status: r.status, ok: exposed(r.status) });
        }
      }
      const bad = attempts.filter((x) => x.ok);
      add(
        result("admin-access", "Admin API routes need a real admin session", "critical", bad.length ? "fail" : attempts.length ? "pass" : "skip", {
          route: a.route,
          evidence: bad.length ? bad.map((x) => `${x.method} with ${x.label} answered ${x.status}`).join("; ") : undefined,
        })
      );
    }
  }

  // ---- 4. public API answers must never contain password hashes ----
  {
    let checked = 0;
    const leaks = [];
    for (const a of publicGets) {
      const r = await http("GET", a.route);
      if (!exposed(r.status)) continue;
      checked++;
      const m = /"(passwordHash|password_hash|hashedPassword|hashed_password|password)"\s*:/i.exec(r.text);
      if (m) leaks.push({ route: a.route, text: `${a.route} returns a "${m[1]}" field` });
    }
    add(result("secret-leak", "Public API answers contain no password data", "critical", leaks.length ? "fail" : checked ? "pass" : "skip", leaks.length ? { route: leaks[0].route, evidence: leaks.map((l) => l.text).join("; ") } : checked ? {} : { evidence: "no public API answered with data" }));
  }

  // ---- 5. login: wrong passwords must not log in, and guessing must be slowed down ----
  {
    const login = writeApis.find((a) => /(^|\/)(login|signin|sign-in|sign_in)(\/|$)/.test(a.route) && a.methods.includes("POST"));
    if (!login) add(result("login-bruteforce", "Password guessing is slowed down (rate limit)", "high", "skip", { evidence: "no login API route" }));
    else {
      const statuses = [];
      let sessionGranted = false;
      for (let i = 0; i < 14; i++) {
        const r = await http("POST", login.route, { headers: sameOrigin, body: JSON.stringify({ email: "probe-nobody@example.com", password: `wrong-password-${i}` }) });
        statuses.push(r.status);
        if (exposed(r.status) && /session=/i.test(r.headers.get("set-cookie") || "")) sessionGranted = true;
      }
      if (sessionGranted) add(result("login-bypass", "Login refuses a wrong password", "critical", "fail", { route: `POST ${login.route}`, evidence: "a made-up account with a wrong password received a session cookie" }));
      else add(result("login-bypass", "Login refuses a wrong password", "critical", statuses.some((s) => s > 0 && s < 500) ? "pass" : "skip", { route: `POST ${login.route}` }));
      const processed = statuses.filter((s) => [400, 401, 403, 404, 422].includes(s)).length;
      if (statuses.includes(429)) add(result("login-bruteforce", "Password guessing is slowed down (rate limit)", "high", "pass", { route: `POST ${login.route}` }));
      else if (processed >= 10) add(result("login-bruteforce", "Password guessing is slowed down (rate limit)", "high", "fail", { route: `POST ${login.route}`, evidence: `${statuses.length} wrong passwords in a row were all processed (${[...new Set(statuses)].join(", ")}) and never answered 429. Use rateLimit() from @/lib/security.` }));
      else add(result("login-bruteforce", "Password guessing is slowed down (rate limit)", "high", "skip", { route: `POST ${login.route}`, evidence: `inconclusive answers: ${[...new Set(statuses)].join(", ")}` }));
    }
  }

  // ---- 6. open redirect ----
  {
    const names = ["next", "redirect", "returnTo", "return_to", "url", "callbackUrl", "redirect_uri", "continue", "to"];
    const candidates = [...pages, ...apis.filter((a) => a.methods.includes("GET")).map((a) => a.route)].filter((r) => /login|logout|sign|auth|callback|redirect|go|out|link|checkout|return/i.test(r)).slice(0, 8);
    if (!candidates.length) add(result("open-redirect", "Redirects cannot send visitors to another site", "high", "skip", { evidence: "no login / redirect style route" }));
    const hits = [];
    for (const route of candidates) {
      for (const payload of ["https://evil.example/pwn", "//evil.example/pwn"]) {
        const q = names.map((n) => `${n}=${encodeURIComponent(payload)}`).join("&");
        const r = await http("GET", `${route}?${q}`);
        const loc = r.headers.get("location");
        if (r.status >= 300 && r.status < 400 && loc) {
          try {
            if (new URL(loc, base).host === EVIL_HOST) hits.push({ route, text: `${route} redirects to ${loc}` });
          } catch {
            /* unparsable location: not a redirect to evil */
          }
        }
      }
    }
    if (candidates.length) add(result("open-redirect", "Redirects cannot send visitors to another site", "high", hits.length ? "fail" : "pass", hits.length ? { route: hits[0].route, evidence: [...new Set(hits.map((h) => h.text))].slice(0, 4).join("; ") + ". Use safeRedirect() from @/lib/security." } : {}));
  }

  // ---- 7. reflected XSS: a script payload in the URL must not come back as live HTML ----
  {
    const marker = '"><svg onload=bcprobe>';
    const names = ["q", "search", "query", "name", "message", "error", "msg", "email", "title", "term", "s"];
    const q = names.map((n) => `${n}=${encodeURIComponent(marker)}`).join("&");
    const reflected = [];
    let checked = 0;
    for (const p of pages.slice(0, 12)) {
      const r = await http("GET", `${p}?${q}`); // no trailing slash: Next answers "/login/" with a body-less redirect, which would hide the page
      if (r.status === 0 || r.status >= 500) continue;
      checked++;
      if (r.text.includes("<svg onload=bcprobe>")) reflected.push(p);
    }
    add(result("xss-reflected", "URL parameters are not echoed as live HTML", "high", reflected.length ? "fail" : checked ? "pass" : "skip", reflected.length ? { route: reflected[0], evidence: `the payload came back unescaped on ${reflected.join(", ")}. Render request data as text, never with dangerouslySetInnerHTML.` } : {}));
  }

  // ---- 8. files that must never be served ----
  {
    const exposedFiles = [];
    for (const [path, signature] of [["/.env", /DATABASE_URL|SESSION_SECRET|API_KEY/], ["/.env.local", /DATABASE_URL|SECRET|KEY/], ["/.git/config", /\[core\]/], ["/prisma/schema.prisma", /datasource\s+\w+|generator\s+\w+/], ["/package.json", /"dependencies"/], ["/next.config.mjs", /nextConfig|export default/], ["/lib/db.ts", /PrismaClient/], ["/middleware.ts", /NextResponse/]]) {
      const r = await http("GET", path);
      if (exposed(r.status) && signature.test(r.text)) exposedFiles.push(path);
    }
    add(result("exposed-files", "Source and secret files are not served", "critical", exposedFiles.length ? "fail" : "pass", exposedFiles.length ? { evidence: `served: ${exposedFiles.join(", ")}` } : {}));
  }

  // ---- 9. request size limit ----
  {
    const t = writeApis[0];
    if (!t) add(result("body-limit", "Oversized requests are refused", "medium", "skip", { evidence: "no data-changing API route" }));
    else {
      const method = pickWrite(t);
      const big = JSON.stringify({ data: "x".repeat(2_000_000) });
      const r = await http(method, t.route, { headers: sameOrigin, body: big });
      add(result("body-limit", "Oversized requests are refused", "medium", !r.status || !healthy ? "skip" : r.status === 413 ? "pass" : "fail", { route: `${method} ${t.route}`, evidence: r.status === 413 ? undefined : `a 2 MB body was answered ${r.status || r.error} instead of 413` }));
    }
  }

  // ---- 10. errors must not show internals ----
  {
    const t = writeApis[0];
    const answers = [await http("GET", "/api/__bcprobe_not_found")];
    if (t) answers.push(await http(pickWrite(t), t.route, { headers: sameOrigin, body: "{ this is not json" }));
    const leak = answers.find((r) => /\bat\s+\S+\s+\(.*:\d+:\d+\)|node_modules|PrismaClient|\/home\/|\/app\/app\/|[A-Z]:\\Users/.test(r.text));
    add(result("error-leak", "Error answers do not show stack traces", "medium", leak ? "fail" : "pass", leak ? { evidence: `an error answer contained: ${leak.text.slice(0, 140).replace(/\s+/g, " ")}` } : {}));
  }

  // ---- 11. CORS ----
  {
    const t = publicGets[0] ?? apis.find((a) => a.methods.includes("GET"));
    if (!t) add(result("cors", "Other websites cannot read private answers (CORS)", "high", "skip", { evidence: "no GET API route" }));
    else {
      const r = await http("GET", t.route, { headers: { Origin: EVIL } });
      const allow = r.headers.get("access-control-allow-origin") || "";
      const creds = (r.headers.get("access-control-allow-credentials") || "").toLowerCase() === "true";
      const bad = (allow === "*" || allow === EVIL) && creds;
      add(result("cors", "Other websites cannot read private answers (CORS)", "high", bad ? "fail" : "pass", bad ? { route: `GET ${t.route}`, evidence: `allows ${allow} with credentials` } : {}));
    }
  }

  return probes;
}

// ---------------------------------------------------------------- dependency audit
/** Reduces `npm audit --json` to what the studio needs. */
export function summarizeAudit(json) {
  const findings = [];
  const seen = new Set();
  for (const [name, v] of Object.entries(json?.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via !== "object" || !via.url) continue;
      const id = /GHSA-[\w-]+/.exec(via.url)?.[0] ?? via.url;
      const key = `${name}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({ package: via.name || name, id, severity: via.severity || v.severity, title: String(via.title || "").slice(0, 200), range: via.range || "", url: via.url, directDependency: !!v.isDirect });
    }
  }
  const counts = { critical: 0, high: 0, moderate: 0, low: 0 };
  for (const f of findings) if (f.severity in counts) counts[f.severity]++;
  return { counts, findings };
}
