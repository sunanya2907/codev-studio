"use client";
// "Deploy live" window: the website goes live in the person's OWN Vercel account, with its database in their OWN Neon account.
// Their Vercel token and Neon key stay in this window only (sent with each request, never saved by Build_Core). After the deploy
// the window follows the build, shows the live address and the health check, and connects a domain they already own.
import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Copy, ExternalLink, Globe, Loader2, Rocket, X, XCircle } from "lucide-react";
import { DATABASES, HOSTS, type Host } from "@/lib/deploy/catalog";
import { DB_ENGINES, ENGINE_INFO, type DbEngine } from "@/lib/db-engines";

type Check = { name: string; ok: boolean; detail: string };
type DnsRecord = { type: string; name: string; value: string; why: string };
type DomainState = { name: string; verified: boolean; configured: boolean; records: DnsRecord[]; checkedAt: string };
type Kit = { host: { id: string; name: string; url: string }; steps: string[]; env: string; adminEmail: string; adminPassword: string; notes: string[]; conversion?: { engine: DbEngine; name: string; changed: string[] } | null };
type Deployment = {
  id: string;
  projectName: string;
  url: string | null;
  status: string;
  health: { ok: boolean; checkedAt: string; checks: Check[] } | null;
  domains: DomainState[];
  error: string | null;
  teamId: string | null;
};

const BUSY = new Set(["QUEUED", "INITIALIZING", "BUILDING"]);
const input =
  "mt-1 w-full rounded-lg bg-[#0A120F] border border-slate-700 focus:border-emerald-500 outline-none px-3 py-2 text-base sm:text-sm text-white placeholder-slate-600";

async function post(url: string, body: unknown): Promise<{ ok: boolean; data: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any -- the routes' JSON is read field by field
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({ error: "The server did not answer. Please try again." }));
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: { error: "No connection. Please try again." } };
  }
}

export default function DeployDialog({
  historyId,
  defaultName,
  onClose,
  onLocked,
  onGithub,
  onExportZip,
}: {
  historyId: string;
  defaultName: string;
  onClose: () => void;
  onLocked: () => void;
  onGithub: (engine: DbEngine) => void;
  onExportZip: (engine: DbEngine) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [dbEngine, setDbEngine] = useState<DbEngine>("postgresql");
  const [hostId, setHostId] = useState("");
  const [guided, setGuided] = useState(false);
  const [dbMode, setDbMode] = useState<"neon" | "url" | "bundled">("neon");
  const [dbUrl, setDbUrl] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [kit, setKit] = useState<Kit | null>(null);
  const [envCopied, setEnvCopied] = useState(false);
  const [dep, setDep] = useState<Deployment | null>(null);
  const [keysList, setKeysList] = useState<string[]>([]);
  const [regions, setRegions] = useState<{ id: string; label: string }[]>([]);
  const [hostRegions, setHostRegions] = useState<Record<string, { id: string; label: string }[]>>({});
  const [hostRegion, setHostRegion] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [repoPrivate, setRepoPrivate] = useState(true);
  const [repoUrl, setRepoUrl] = useState<string | null>(null);
  const [vercelToken, setVercelToken] = useState("");
  const [teamId, setTeamId] = useState("");
  const [neonKey, setNeonKey] = useState("");
  const [name, setName] = useState(defaultName);
  const [region, setRegion] = useState("aws-ap-southeast-1");
  const [adminEmail, setAdminEmail] = useState("");
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [admin, setAdmin] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [buildLog, setBuildLog] = useState<string[]>([]);
  const [inspector, setInspector] = useState<string | null>(null);
  const [domain, setDomain] = useState("");
  const [domainBusy, setDomainBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the parent passes new functions on every render: kept in refs so loading runs once
  const closeRef = useRef(onClose);
  const lockedRef = useRef(onLocked);
  useEffect(() => {
    closeRef.current = onClose;
    lockedRef.current = onLocked;
  }, [onClose, onLocked]);

  useEffect(() => {
    let live = true;
    fetch(`/api/deploy?historyId=${encodeURIComponent(historyId)}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!live) return;
        if (r.status === 403 && d.code === "PLAN_LOCKED") {
          closeRef.current();
          lockedRef.current();
          return;
        }
        setDep(d.deployment ?? null);
        if (d.deployment) setHostId(d.deployment.provider || "vercel"); // already deployed: straight to its status
        setKeysList(Array.isArray(d.optionalKeys) ? d.optionalKeys : []);
        setRegions(Array.isArray(d.regions) ? d.regions : []);
        setHostRegions(d.hostRegions && typeof d.hostRegions === "object" ? d.hostRegions : {});
        if (typeof d.adminEmail === "string") setAdminEmail(d.adminEmail);
        if (d.deployment?.teamId) setTeamId(d.deployment.teamId);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [historyId]);

  // follow the build every 5 seconds while Vercel is working on it
  async function poll(id: string) {
    const r = await post("/api/deploy/status", { id, vercelToken, hostToken: vercelToken, teamId: teamId || undefined });
    if (!r.ok) {
      setError(r.data.error || "Could not read the deploy status.");
      return;
    }
    setDep(r.data.deployment);
    setBuildLog(Array.isArray(r.data.buildLog) ? r.data.buildLog : []);
    setInspector(typeof r.data.inspectorUrl === "string" ? r.data.inspectorUrl : null);
    if (BUSY.has(r.data.state) || r.data.rebuilding) timer.current = setTimeout(() => void poll(id), 5000);
  }

  const deploy = async () => {
    setError("");
    setBusy(true);
    setBuildLog([]);
    const database = dep ? undefined : dbMode === "url" ? { mode: "url", url: dbUrl, engine: dbEngine } : { mode: "neon" };
    const other = hostId !== "vercel";
    const r = await post("/api/deploy", {
      historyId,
      host: other ? hostId : undefined,
      vercelToken,
      hostToken: other ? vercelToken : undefined,
      githubToken: other && githubToken ? githubToken : undefined,
      repoPrivate,
      teamId: teamId || undefined,
      neonKey: dep || dbMode !== "neon" ? undefined : neonKey,
      projectName: name,
      region: other ? hostRegion || hostRegions[hostId]?.[0]?.id : region,
      neonRegion: region,
      adminEmail,
      keys,
      database,
    });
    setBusy(false);
    if (!r.ok) {
      if (r.data.code === "PLAN_LOCKED") {
        onClose();
        onLocked();
        return;
      }
      setError(r.data.error || "The deploy failed.");
      return;
    }
    setDep(r.data.deployment);
    setNeonKey("");
    setKeys({});
    if (r.data.repo) setRepoUrl(r.data.repo);
    if (r.data.adminPassword) setAdmin({ email: r.data.adminEmail, password: r.data.adminPassword });
    timer.current = setTimeout(() => void poll(r.data.deployment.id), 4000);
  };

  const makeKit = async () => {
    setError("");
    setBusy(true);
    const database = dbMode === "url" ? { mode: "url", url: dbUrl, engine: dbEngine } : dbMode === "bundled" ? { mode: "bundled" } : { mode: "neon" };
    const r = await post("/api/deploy/kit", { historyId, host: hostId, database, neonKey: dbMode === "neon" ? neonKey : undefined, region, siteUrl, adminEmail, keys });
    setBusy(false);
    if (!r.ok) {
      if (r.data.code === "PLAN_LOCKED") {
        onClose();
        onLocked();
        return;
      }
      return setError(r.data.error || "Could not make the deploy kit.");
    }
    setKit(r.data.kit);
    setNeonKey("");
    setDbUrl("");
    setKeys({});
  };

  const domainAction = async (action: "add" | "check", name: string) => {
    if (!dep) return;
    setError("");
    setDomainBusy(true);
    const r = await post("/api/deploy/domain", { id: dep.id, vercelToken, hostToken: vercelToken, teamId: teamId || undefined, domain: name, action });
    setDomainBusy(false);
    if (!r.ok) return setError(r.data.error || "Could not connect the domain.");
    setDep(r.data.deployment);
    if (action === "add") setDomain("");
  };

  const status = dep?.status ?? "";
  const building = BUSY.has(status);
  const tokenOk = vercelToken.trim().length >= 20;

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 select-text" role="dialog" aria-modal="true" aria-labelledby="deploy-title">
      <div className="w-full max-w-lg max-h-[92dvh] overflow-y-auto rounded-2xl bg-[#0C1612] border border-slate-700 shadow-2xl p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center">
              <Rocket className="w-5 h-5 text-white" aria-hidden="true" />
            </div>
            <div>
              <h2 id="deploy-title" className="text-base font-extrabold text-white">Deploy live</h2>
              <p className="text-xs text-slate-400">Any host, any database, on your own accounts. You own everything.</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800">
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="py-10 flex justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-slate-400" aria-label="Loading" />
          </div>
        ) : (
          <div className="mt-5 space-y-4 text-sm">
            {!hostId ? (
              <HostPicker
                onPick={(id, asGuide) => {
                  setHostId(id);
                  setGuided(asGuide);
                  setDbMode(id === "vps" ? "bundled" : "neon");
                  setError("");
                }}
              />
            ) : (
            <>
            {!dep && !kit && (
              <button onClick={() => { setHostId(""); setError(""); }} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white">
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" /> Choose another host
              </button>
            )}
            {HOSTS.find((h) => h.id === hostId)?.group !== "oneclick" || guided ? (
              <KitPanel
                host={HOSTS.find((h) => h.id === hostId)!}
                kit={kit}
                busy={busy}
                error={error}
                dbMode={dbMode}
                setDbMode={setDbMode}
                dbUrl={dbUrl}
                setDbUrl={setDbUrl}
                neonKey={neonKey}
                setNeonKey={setNeonKey}
                region={region}
                setRegion={setRegion}
                regions={regions}
                siteUrl={siteUrl}
                setSiteUrl={setSiteUrl}
                adminEmail={adminEmail}
                setAdminEmail={setAdminEmail}
                keysList={keysList}
                keys={keys}
                setKeys={setKeys}
                envCopied={envCopied}
                onCopyEnv={() => {
                  if (kit) void navigator.clipboard.writeText(kit.env);
                  setEnvCopied(true);
                }}
                onMake={() => void makeKit()}
                onGithub={() => onGithub(kit?.conversion?.engine ?? "postgresql")}
                onExportZip={() => onExportZip(kit?.conversion?.engine ?? "postgresql")}
                dbEngine={dbEngine}
                setDbEngine={setDbEngine}
              />
            ) : (
            <>
            {admin && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4" role="status">
                <p className="font-bold text-amber-200">Your admin login. Save the password now: it is shown only once.</p>
                <p className="mt-2 text-amber-100 break-all">Email: {admin.email}</p>
                <div className="mt-1 flex items-center gap-2">
                  <code className="flex-1 break-all rounded bg-black/40 px-2 py-1 text-amber-100">{admin.password}</code>
                  <button
                    onClick={() => {
                      void navigator.clipboard.writeText(admin.password);
                      setCopied(true);
                    }}
                    aria-label="Copy the admin password"
                    className="p-2 rounded-lg bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
                {copied && <p className="mt-1 text-xs text-amber-200">Copied.</p>}
                <p className="mt-2 text-xs text-amber-200/80">Sign in at /admin/login on your site, then change it.</p>
              </div>
            )}

            {dep && (
              <div className="rounded-xl border border-slate-700 bg-slate-800/40 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-bold text-white">{dep.projectName}</p>
                  <span className={`text-xs font-bold ${status === "READY" ? "text-emerald-300" : status === "ERROR" || status === "CANCELED" ? "text-red-300" : "text-emerald-300"}`}>
                    {building ? "Building…" : status === "READY" ? "Live" : status === "ERROR" ? "Build failed" : status || "Not deployed"}
                  </span>
                </div>
                {building && <p className="text-xs text-slate-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Vercel is installing and building your site (about 2 to 4 minutes).</p>}
                {dep.url && status === "READY" && (
                  <a href={dep.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-emerald-200 underline break-all">
                    {dep.url} <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </a>
                )}
                {dep.health && status === "READY" && (
                  <ul className="text-xs space-y-1" aria-label="Health check">
                    {dep.health.checks.map((c) => (
                      <li key={c.name} className="flex items-center gap-1.5">
                        {c.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" /> : <XCircle className="w-3.5 h-3.5 text-red-300" aria-hidden="true" />}
                        <span className="text-slate-200">{c.name}:</span> <span className="text-slate-400">{c.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {dep.error && status !== "READY" && <p className="text-xs text-red-300">{dep.error}</p>}
                {buildLog.length > 0 && (
                  <pre className="max-h-48 overflow-auto rounded bg-black/50 p-2 text-[11px] leading-snug text-slate-300 whitespace-pre-wrap">{buildLog.join("\n")}</pre>
                )}
                {inspector && status !== "READY" && (
                  <a href={inspector} target="_blank" rel="noreferrer" className="text-xs text-emerald-300 underline">
                    Full build log on Vercel
                  </a>
                )}
                {!building && tokenOk && (
                  <button onClick={() => void poll(dep.id)} className="text-xs text-emerald-300 underline">
                    Check status again
                  </button>
                )}
              </div>
            )}

            {(() => {
              const h = HOSTS.find((x) => x.id === hostId);
              const label = hostId === "vercel" ? "Vercel token" : (h?.token?.label ?? "Token");
              const link = hostId === "vercel" ? "https://vercel.com/account/tokens" : (h?.token?.url ?? "");
              return (
                <div>
                  {hostId !== "vercel" && h && <p className="mb-2 text-[11px] text-amber-200/90">{h.cost}</p>}
                  <label htmlFor="deploy-vercel-token" className="text-xs font-semibold text-slate-300">{label}</label>
                  <input id="deploy-vercel-token" type="password" value={vercelToken} onChange={(e) => setVercelToken(e.target.value)} autoComplete="off" spellCheck={false} className={input} />
                  <p className="mt-1 text-[11px] text-slate-500">
                    <a href={link} target="_blank" rel="noreferrer" className="text-emerald-300 underline">Create it here</a>. Used for this window only, never saved.
                  </p>
                  {h?.fromGitHub && (
                    <div className="mt-3 space-y-2">
                      <label htmlFor="deploy-github-token" className="text-xs font-semibold text-slate-300">GitHub token (the code goes to a new repository in your account)</label>
                      <input id="deploy-github-token" type="password" value={githubToken} onChange={(e) => setGithubToken(e.target.value)} autoComplete="off" spellCheck={false} className={input} />
                      <p className="text-[11px] text-slate-500">
                        <a href="https://github.com/settings/personal-access-tokens/new?name=Build_Core&expires_in=7" target="_blank" rel="noreferrer" className="text-emerald-300 underline">Create a fine-grained token</a> (All repositories; Administration and Contents: Read and write), or a <a href="https://github.com/settings/tokens/new?scopes=repo&description=Build_Core" target="_blank" rel="noreferrer" className="text-emerald-300 underline">classic token with &quot;repo&quot;</a>. {h.name} must be allowed to read your GitHub repositories (connect GitHub in {h.name} once).
                      </p>
                      {!dep && (
                        <label className="flex items-center gap-2 text-xs text-slate-300">
                          <input type="checkbox" checked={repoPrivate} onChange={(e) => setRepoPrivate(e.target.checked)} /> Private repository
                        </label>
                      )}
                    </div>
                  )}
                  {repoUrl && (
                    <a href={repoUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-emerald-300 underline">Your repository on GitHub</a>
                  )}
                </div>
              );
            })()}

            {!dep && (
              <>
                <DatabaseChoice mode={dbMode} setMode={setDbMode} url={dbUrl} setUrl={setDbUrl} neonKey={neonKey} setNeonKey={setNeonKey} allowBundled={false} engine={dbEngine} setEngine={setDbEngine} allowSqlite={false} />
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="deploy-name" className="text-xs font-semibold text-slate-300">Site name</label>
                    <input id="deploy-name" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} className={input} />
                  </div>
                  <div>
                    <label htmlFor="deploy-region" className="text-xs font-semibold text-slate-300">Region</label>
                    {hostId === "vercel" ? (
                      <select id="deploy-region" value={region} onChange={(e) => setRegion(e.target.value)} className={input}>
                        {regions.map((r) => (
                          <option key={r.id} value={r.id}>{r.label}</option>
                        ))}
                      </select>
                    ) : (
                      <select id="deploy-region" value={hostRegion || hostRegions[hostId]?.[0]?.id || ""} onChange={(e) => setHostRegion(e.target.value)} className={input}>
                        {(hostRegions[hostId] ?? []).map((r) => (
                          <option key={r.id} value={r.id}>{r.label}</option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
                {hostId === "vercel" && <p className="text-[11px] text-slate-500">Address: https://{name || "your-site"}.vercel.app</p>}
                {hostId !== "vercel" && dbMode === "neon" && (
                  <div>
                    <label htmlFor="deploy-neon-region" className="text-xs font-semibold text-slate-300">Database region</label>
                    <select id="deploy-neon-region" value={region} onChange={(e) => setRegion(e.target.value)} className={input}>
                      {regions.map((r) => (
                        <option key={r.id} value={r.id}>{r.label}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label htmlFor="deploy-admin" className="text-xs font-semibold text-slate-300">Admin email</label>
                  <input id="deploy-admin" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} className={input} />
                </div>
              </>
            )}

            <details className="rounded-lg border border-slate-800 p-3">
              <summary className="cursor-pointer text-xs font-semibold text-slate-300">More settings (optional)</summary>
              <div className="mt-3 space-y-3">
                {!dep && hostId === "vercel" && (
                  <div>
                    <label htmlFor="deploy-team" className="text-xs font-semibold text-slate-300">Vercel team ID (only for a team account)</label>
                    <input id="deploy-team" value={teamId} onChange={(e) => setTeamId(e.target.value.trim())} placeholder="team_…" className={input} />
                  </div>
                )}
                <p className="text-[11px] text-slate-500">Your own provider keys. Without them the site uses Build_Core&apos;s trial services for 7 days.</p>
                {keysList.map((k) => (
                  <div key={k}>
                    <label htmlFor={`deploy-key-${k}`} className="text-[11px] font-mono text-slate-400">{k}</label>
                    <input id={`deploy-key-${k}`} type="password" value={keys[k] ?? ""} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })} autoComplete="off" spellCheck={false} className={input} />
                  </div>
                ))}
              </div>
            </details>

            {error && <p className="text-xs text-red-300" role="alert">{error}</p>}

            <button
              onClick={() => void deploy()}
              disabled={busy || building || !tokenOk || (HOSTS.find((h) => h.id === hostId)?.fromGitHub === true && githubToken.trim().length < 20) || (!dep && (!name || (dbMode === "neon" ? neonKey.trim().length < 20 : !dbUrl.trim())))}
              className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-sm font-bold text-emerald-950 transition flex items-center justify-center gap-2"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Rocket className="w-4 h-4" aria-hidden="true" />}
              {busy ? "Starting…" : dep ? "Deploy the latest version" : "Deploy"}
            </button>

            {dep && status === "READY" && (
              <div className="rounded-xl border border-slate-800 p-4 space-y-3">
                <p className="font-bold text-white flex items-center gap-2"><Globe className="w-4 h-4 text-emerald-300" aria-hidden="true" /> Your own domain</p>
                <p className="text-[11px] text-slate-500">Connect a domain you already own. Nothing is bought here.</p>
                <div className="flex gap-2">
                  <label htmlFor="deploy-domain" className="sr-only">Domain</label>
                  <input id="deploy-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="myclinic.in" className={input + " mt-0"} />
                  <button onClick={() => void domainAction("add", domain)} disabled={domainBusy || !domain.trim() || !tokenOk} className="px-3 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-xs font-bold text-white">
                    Connect
                  </button>
                </div>
                {dep.domains.map((d) => (
                  <div key={d.name} className="rounded-lg bg-slate-900/60 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white break-all">{d.name}</span>
                      <span className={`text-xs font-bold ${d.verified && d.configured ? "text-emerald-300" : "text-amber-300"}`}>{d.verified && d.configured ? "Working" : "Waiting for DNS"}</span>
                    </div>
                    {d.records.length > 0 && (
                      <table className="w-full text-[11px]">
                        <caption className="text-left text-slate-400 pb-1">Add these records at your domain provider:</caption>
                        <thead>
                          <tr className="text-slate-500 text-left"><th scope="col">Type</th><th scope="col">Name</th><th scope="col">Value</th></tr>
                        </thead>
                        <tbody>
                          {d.records.map((r) => (
                            <tr key={r.type + r.name + r.value} className="text-slate-200 align-top">
                              <td className="pr-2 font-mono">{r.type}</td>
                              <td className="pr-2 font-mono break-all">{r.name}</td>
                              <td className="font-mono break-all">{r.value}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {!(d.verified && d.configured) && (
                      <button onClick={() => void domainAction("check", d.name)} disabled={domainBusy || !tokenOk} className="text-xs text-emerald-300 underline disabled:opacity-50">
                        Check again (DNS changes can take up to an hour)
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            </>
            )}
            </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------ pieces
function HostPicker({ onPick }: { onPick: (id: string, guided: boolean) => void }) {
  const groups: [string, Host[]][] = [
    ["One click: Build_Core does everything", HOSTS.filter((h) => h.group === "oneclick")],
    ["Guided: your settings and steps, made for you", HOSTS.filter((h) => h.group === "guided")],
    ["Cannot run this website", HOSTS.filter((h) => h.group === "unsupported")],
  ];
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-400">Where should your website run? Every option uses your own account.</p>
      {groups.map(([title, hosts]) => (
        <section key={title} aria-label={title}>
          <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{title}</h3>
          <ul className="mt-2 space-y-2">
            {hosts.map((h) => (
              <li key={h.id}>
                {h.group === "unsupported" ? (
                  <div className="rounded-lg border border-slate-800 p-3 opacity-80">
                    <p className="font-semibold text-slate-300">{h.name}</p>
                    {h.covers && <p className="text-[11px] text-slate-500">{h.covers}</p>}
                    <p className="mt-1 text-[11px] text-amber-200/90">{h.reason}</p>
                  </div>
                ) : (
                  <div>
                  <button onClick={() => onPick(h.id, false)} className="w-full text-left rounded-lg border border-slate-700 hover:border-emerald-500 bg-slate-800/40 p-3">
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">{h.name}</span>
                      {h.planned && <span className="text-[10px] text-emerald-300">one-click coming</span>}
                    </span>
                    {h.covers && <span className="block text-[11px] text-slate-400">{h.covers}</span>}
                    <span className="block text-[11px] text-slate-500">{h.cost}</span>
                  </button>
                  {h.group === "oneclick" && h.steps.length > 0 && (
                    <button onClick={() => onPick(h.id, true)} className="mt-1 text-[11px] text-emerald-300 underline">
                      Guided steps for {h.name} instead (you deploy it yourself, any plan)
                    </button>
                  )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function DatabaseChoice(p: {
  mode: "neon" | "url" | "bundled";
  setMode: (m: "neon" | "url" | "bundled") => void;
  url: string;
  setUrl: (s: string) => void;
  neonKey: string;
  setNeonKey: (s: string) => void;
  allowBundled: boolean;
  engine: DbEngine;
  setEngine: (e: DbEngine) => void;
  allowSqlite: boolean;
}) {
  const soon = DATABASES.filter((d) => !d.ready);
  const engines = DB_ENGINES.filter((e) => e !== "sqlite" || p.allowSqlite);
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-semibold text-slate-300">Database</legend>
      {p.allowBundled && (
        <label className="flex items-start gap-2 text-xs text-slate-300">
          <input type="radio" name="deploy-db" checked={p.mode === "bundled"} onChange={() => p.setMode("bundled")} className="mt-0.5" />
          <span>PostgreSQL on the same server (included in docker-compose.yml)</span>
        </label>
      )}
      <label className="flex items-start gap-2 text-xs text-slate-300">
        <input type="radio" name="deploy-db" checked={p.mode === "neon"} onChange={() => p.setMode("neon")} className="mt-0.5" />
        <span>Create a free PostgreSQL on Neon</span>
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-300">
        <input type="radio" name="deploy-db" checked={p.mode === "url"} onChange={() => p.setMode("url")} className="mt-0.5" />
        <span>My own database (PostgreSQL, MySQL / MariaDB, SQL Server, CockroachDB, MongoDB{p.allowSqlite ? ", SQLite" : ""})</span>
      </label>
      {p.mode === "neon" && (
        <div>
          <label htmlFor="deploy-neon-key" className="text-xs font-semibold text-slate-300">Neon API key</label>
          <input id="deploy-neon-key" type="password" value={p.neonKey} onChange={(e) => p.setNeonKey(e.target.value)} autoComplete="off" spellCheck={false} className={input} />
          <p className="mt-1 text-[11px] text-slate-500">
            <a href="https://console.neon.tech/app/settings/api-keys" target="_blank" rel="noreferrer" className="text-emerald-300 underline">Create an API key</a> (free plan). Used once to create the database, never saved.
          </p>
        </div>
      )}
      {p.mode === "url" && (
        <div>
          <label htmlFor="deploy-db-engine" className="text-xs font-semibold text-slate-300">Database type</label>
          <select id="deploy-db-engine" value={p.engine} onChange={(e) => p.setEngine(e.target.value as DbEngine)} className={input}>
            {engines.map((e) => (
              <option key={e} value={e}>{ENGINE_INFO[e].name}</option>
            ))}
          </select>
          {p.engine !== "postgresql" && (
            <p className="mt-1 text-[11px] text-amber-200/90">
              The site was built and tested on PostgreSQL; Build_Core converts it for {ENGINE_INFO[p.engine].name} and Prisma checks the result. {ENGINE_INFO[p.engine].note}
            </p>
          )}
        </div>
      )}
      {p.mode === "url" && (
        <div>
          <label htmlFor="deploy-db-url" className="text-xs font-semibold text-slate-300">Connection URL</label>
          <input id="deploy-db-url" type="password" value={p.url} onChange={(e) => p.setUrl(e.target.value)} placeholder={ENGINE_INFO[p.engine].example} autoComplete="off" spellCheck={false} className={input} />
          <p className="mt-1 text-[11px] text-slate-500">Your provider shows it as &quot;connection string&quot;. It goes to your host as a secret setting and is never saved by Build_Core.</p>
        </div>
      )}
      {soon.length > 0 && <p className="text-[11px] text-slate-500">Coming: {soon.map((d) => d.name).join(", ")}.</p>}
    </fieldset>
  );
}

function KitPanel(p: {
  host: Host;
  kit: Kit | null;
  busy: boolean;
  error: string;
  dbMode: "neon" | "url" | "bundled";
  setDbMode: (m: "neon" | "url" | "bundled") => void;
  dbUrl: string;
  setDbUrl: (s: string) => void;
  neonKey: string;
  setNeonKey: (s: string) => void;
  region: string;
  setRegion: (s: string) => void;
  regions: { id: string; label: string }[];
  siteUrl: string;
  setSiteUrl: (s: string) => void;
  adminEmail: string;
  setAdminEmail: (s: string) => void;
  keysList: string[];
  keys: Record<string, string>;
  setKeys: (k: Record<string, string>) => void;
  envCopied: boolean;
  onCopyEnv: () => void;
  onMake: () => void;
  onGithub: () => void;
  onExportZip: () => void;
  dbEngine: DbEngine;
  setDbEngine: (e: DbEngine) => void;
}) {
  if (p.kit) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4" role="status">
          <p className="font-bold text-amber-200">Your deploy kit for {p.kit.host.name}. Copy it now: it is shown only once.</p>
          <p className="mt-2 text-xs text-amber-100">Admin: {p.kit.adminEmail} / password <code className="break-all">{p.kit.adminPassword}</code></p>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-300">Settings (environment variables)</h3>
            <button onClick={p.onCopyEnv} className="inline-flex items-center gap-1 text-xs text-emerald-300">
              <Copy className="w-3.5 h-3.5" aria-hidden="true" /> {p.envCopied ? "Copied" : "Copy all"}
            </button>
          </div>
          <pre className="mt-1 max-h-48 overflow-auto rounded bg-black/50 p-2 text-[11px] text-slate-200 whitespace-pre-wrap break-all">{p.kit.env}</pre>
        </div>
        <div>
          <h3 className="text-xs font-semibold text-slate-300">Steps</h3>
          <ol className="mt-1 list-decimal pl-5 space-y-1 text-xs text-slate-300">
            {p.kit.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button onClick={p.onGithub} className="py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-bold text-white">Push to GitHub</button>
          <button onClick={p.onExportZip} className="py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-bold text-white">Download ZIP</button>
        </div>
        <ul className="list-disc pl-5 text-[11px] text-slate-400 space-y-1">
          {p.kit.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        {p.kit.host.url && (
          <a href={p.kit.host.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-emerald-300 underline">
            Open {p.kit.host.name} <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
        )}
      </div>
    );
  }
  const ready = p.dbMode === "bundled" || (p.dbMode === "neon" ? p.neonKey.trim().length >= 20 : p.dbUrl.trim().length > 10);
  return (
    <div className="space-y-4">
      <div>
        <p className="font-bold text-white">{p.host.name}</p>
        {p.host.covers && <p className="text-[11px] text-slate-400">{p.host.covers}</p>}
        <p className="text-[11px] text-slate-500">{p.host.cost}{p.host.planned ? " · one-click deploy for this host is coming; for now Build_Core makes your settings and steps." : ""}</p>
      </div>
      <DatabaseChoice mode={p.dbMode} setMode={p.setDbMode} url={p.dbUrl} setUrl={p.setDbUrl} neonKey={p.neonKey} setNeonKey={p.setNeonKey} allowBundled={p.host.id === "vps"} engine={p.dbEngine} setEngine={p.setDbEngine} allowSqlite={p.host.id === "vps" || p.host.id === "node-panel"} />
      {p.dbMode === "neon" && p.regions.length > 0 && (
        <div>
          <label htmlFor="kit-region" className="text-xs font-semibold text-slate-300">Database region</label>
          <select id="kit-region" value={p.region} onChange={(e) => p.setRegion(e.target.value)} className={input}>
            {p.regions.map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </select>
        </div>
      )}
      <div>
        <label htmlFor="kit-site-url" className="text-xs font-semibold text-slate-300">Your site&apos;s address (if you know it)</label>
        <input id="kit-site-url" value={p.siteUrl} onChange={(e) => p.setSiteUrl(e.target.value)} placeholder="https://myclinic.in" className={input} />
      </div>
      <div>
        <label htmlFor="kit-admin" className="text-xs font-semibold text-slate-300">Admin email</label>
        <input id="kit-admin" type="email" value={p.adminEmail} onChange={(e) => p.setAdminEmail(e.target.value)} className={input} />
      </div>
      <details className="rounded-lg border border-slate-800 p-3">
        <summary className="cursor-pointer text-xs font-semibold text-slate-300">Your own provider keys (optional)</summary>
        <div className="mt-3 space-y-3">
          {p.keysList.map((k) => (
            <div key={k}>
              <label htmlFor={`kit-key-${k}`} className="text-[11px] font-mono text-slate-400">{k}</label>
              <input id={`kit-key-${k}`} type="password" value={p.keys[k] ?? ""} onChange={(e) => p.setKeys({ ...p.keys, [k]: e.target.value })} autoComplete="off" spellCheck={false} className={input} />
            </div>
          ))}
        </div>
      </details>
      {p.error && <p className="text-xs text-red-300" role="alert">{p.error}</p>}
      <button onClick={p.onMake} disabled={p.busy || !ready} className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-sm font-bold text-emerald-950 flex items-center justify-center gap-2">
        {p.busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Rocket className="w-4 h-4" aria-hidden="true" />}
        {p.busy ? "Making your kit…" : "Make my deploy kit"}
      </button>
    </div>
  );
}
