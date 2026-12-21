// Every place a generated website can be hosted, and every database it can use (Phase 3, deploy anywhere).
// Pure data + text, also used by the browser (components/DeployDialog.tsx): no server-only imports here.
//
// Hosts come in three groups:
//   oneclick   Build_Core creates and deploys everything through the host's API with the person's own token
//   guided     the person deploys themselves with Build_Core's ready files (GitHub push or ZIP, Dockerfile, docker-compose.yml,
//              DEPLOY.md) and a personal settings block (database, secrets, admin, trial key) made for them
//   unsupported  cannot run this kind of site, said clearly with the reason and what to use instead
// A host marked `planned` gets one-click later; until then it is guided, so it is never missing.

export type HostGroup = "oneclick" | "guided" | "unsupported";
export type Host = {
  id: string;
  name: string;
  group: HostGroup;
  /** one-click is being built for this host: today it is guided */
  planned?: boolean;
  /** examples shown under the name */
  covers?: string;
  /** free plan or price hint, in plain words */
  cost: string;
  /** where the person signs up / reads more */
  url: string;
  /** the person's steps (guided), {name} = the site name */
  steps: string[];
  /** unsupported: why, and what to use instead */
  reason?: string;
  /** one-click: where the person gets the token Build_Core needs, and whether the host builds from GitHub */
  token?: { label: string; url: string };
  fromGitHub?: boolean;
};

const fromGitHub = (host: string, extra: string[] = []) => [
  "Push the project to GitHub (button \"Push to GitHub\" in Build_Core).",
  `In ${host}, create a new app from that GitHub repository.`,
  ...extra,
  "Add the settings below as environment variables (copy the block).",
  "Deploy. The first build creates the database tables and the admin account by itself.",
  "Open your site, then /admin/login with the admin email and password below.",
];

export const HOSTS: readonly Host[] = [
  { id: "vercel", name: "Vercel", group: "oneclick", cost: "Free Hobby plan (personal, non-commercial); Pro $20/month for business use", url: "https://vercel.com", steps: [] },
  {
    id: "netlify",
    name: "Netlify",
    group: "guided",
    planned: true,
    cost: "Free starter plan",
    url: "https://www.netlify.com",
    steps: fromGitHub("Netlify (Add new site, Import an existing project)", ["Build command: npm run deploy:setup && npm run build. Netlify detects Next.js by itself."]),
  },
  {
    id: "render",
    name: "Render",
    group: "oneclick",
    cost: "Starter plan, about $7/month, paid to Render (Render's API cannot create free services; for the free plan use the guided steps)",
    url: "https://render.com",
    steps: fromGitHub("Render (New, Blueprint)", ["The repository has render.yaml: Render reads the build and start commands from it."]),
    token: { label: "Render API key", url: "https://dashboard.render.com/u/settings#api-keys" },
    fromGitHub: true,
  },
  {
    id: "railway",
    name: "Railway",
    group: "oneclick",
    cost: "Usage-based, paid to Railway (trial credit first, then about $5/month for a small site)",
    url: "https://railway.com",
    steps: fromGitHub("Railway (New Project, Deploy from GitHub repo)", ["Railway builds with the Dockerfile in the repository. You can add a PostgreSQL database in the same project and use its DATABASE_URL."]),
    token: { label: "Railway account token", url: "https://railway.com/account/tokens" },
    fromGitHub: true,
  },
  {
    id: "heroku",
    name: "Heroku",
    group: "oneclick",
    cost: "Paid to Heroku, from about $5/month (Eco dynos); no GitHub needed",
    url: "https://www.heroku.com",
    steps: fromGitHub("Heroku (New app, Deploy, GitHub)", ["The repository has a Procfile: Heroku runs the site with it."]),
    token: { label: "Heroku API key", url: "https://dashboard.heroku.com/account" },
  },
  {
    id: "digitalocean",
    name: "DigitalOcean App Platform",
    group: "oneclick",
    cost: "From about $5/month, paid to DigitalOcean; Bangalore region available",
    url: "https://www.digitalocean.com/products/app-platform",
    steps: fromGitHub("DigitalOcean (Apps, Create App, GitHub)", ["Choose the Dockerfile as the build method."]),
    token: { label: "DigitalOcean personal access token (write)", url: "https://cloud.digitalocean.com/account/api/tokens" },
    fromGitHub: true,
  },
  { id: "koyeb", name: "Koyeb", group: "guided", planned: true, cost: "Free tier available", url: "https://www.koyeb.com", steps: fromGitHub("Koyeb (Create Web Service, GitHub)", ["Builder: Dockerfile. Port: 3000."]) },
  {
    id: "flyio",
    name: "Fly.io",
    group: "guided",
    planned: true,
    cost: "Usage-based, small sites cost a few dollars a month",
    url: "https://fly.io",
    steps: [
      "Download the project (Export ZIP) and unzip it.",
      "Install flyctl, then in the folder run: fly launch --no-deploy (it finds the Dockerfile).",
      "Set the settings below: fly secrets set DATABASE_URL=... SESSION_SECRET=... (one per setting).",
      "Run: fly deploy",
      "Open your site, then /admin/login with the admin email and password below.",
    ],
  },
  {
    id: "vps",
    name: "Any VPS or cloud server (Docker)",
    group: "guided",
    covers: "Hostinger VPS, GoDaddy VPS, DigitalOcean Droplet, AWS EC2 / Lightsail, Google Cloud, Azure, Oracle Cloud, Linode, a home server",
    cost: "From about $4 to $6/month for a small server",
    url: "https://docs.docker.com/engine/install/",
    steps: [
      "On the server, install Docker (one command, see the link).",
      "Copy the project to the server (Export ZIP and upload it, or git clone your GitHub repository).",
      "In the project folder, create a file named .env and paste the settings below into it.",
      "Run: docker compose up -d --build   (this starts the site AND a PostgreSQL database; to use your own database instead, keep its DATABASE_URL in .env).",
      "Point your domain's A record to the server's IP address. For HTTPS install Caddy and put one line in /etc/caddy/Caddyfile: yourdomain.com { reverse_proxy localhost:3000 } (Caddy gets the certificate by itself).",
      "Open your site, then /admin/login with the admin email and password below.",
    ],
  },
  {
    id: "node-panel",
    name: "Node.js hosting panel",
    group: "guided",
    covers: "Hostinger Node.js (Business / Cloud), GoDaddy Node.js, cPanel \"Setup Node.js App\", Plesk Node.js",
    cost: "Included in plans that list Node.js support",
    url: "https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger",
    steps: [
      "In your panel, create a Node.js app (Node 20 or newer) and connect your GitHub repository or upload the ZIP.",
      "Add the settings below as environment variables in the panel.",
      "Build command: npm install && npm run deploy:setup && npm run build",
      "Start command: npm run start",
      "Open your site, then /admin/login with the admin email and password below.",
    ],
  },
  {
    id: "aws-cloud",
    name: "AWS Amplify, Google Cloud Run, Azure App Service",
    group: "guided",
    covers: "Big cloud platforms",
    cost: "Pay as you go, free tiers available",
    url: "https://docs.aws.amazon.com/amplify/latest/userguide/getting-started-next.html",
    steps: [
      "Push the project to GitHub (button \"Push to GitHub\").",
      "AWS Amplify: New app, connect the repository (Next.js is detected). Google Cloud Run and Azure App Service: deploy the repository's Dockerfile as a container.",
      "Add the settings below as environment variables.",
      "Build: npm run deploy:setup && npm run build (Amplify), or the Dockerfile (Cloud Run, Azure).",
      "Open your site, then /admin/login with the admin email and password below.",
    ],
  },
  {
    id: "shared-php",
    name: "Shared web hosting without Node.js",
    group: "unsupported",
    covers: "Basic cPanel / PHP plans, Hostinger Single/Premium web hosting, GoDaddy Economy",
    cost: "",
    url: "",
    steps: [],
    reason: "These plans run only PHP and static files. This website has a server, logins and a database, so it needs Node.js. Use a Node.js plan or a VPS from the same company (both are in this list), or a free host such as Vercel. Your domain from that company can still point to it.",
  },
  {
    id: "static-only",
    name: "Static-only hosts (GitHub Pages, Firebase Hosting alone, S3 website)",
    group: "unsupported",
    cost: "",
    url: "",
    steps: [],
    reason: "They only serve fixed files and cannot run the site's server, login and database. Use any host above.",
  },
];

// -------------------------------------------------------------------------------------------------------------- databases
export type DbEngine = "postgresql" | "mysql" | "sqlserver" | "cockroachdb" | "mongodb" | "sqlite";
export type DbOption = {
  id: string;
  name: string;
  engine: DbEngine;
  /** create: Build_Core creates it with the person's key; url: they paste a connection URL */
  mode: "create" | "url";
  /** works today; otherwise shown as coming */
  ready: boolean;
  covers?: string;
  note?: string;
};

export const DATABASES: readonly DbOption[] = [
  { id: "neon", name: "Create a free PostgreSQL on Neon", engine: "postgresql", mode: "create", ready: true, note: "Needs your Neon API key. Free plan." },
  {
    id: "postgres-url",
    name: "Any PostgreSQL (paste its URL)",
    engine: "postgresql",
    mode: "url",
    ready: true,
    covers: "Supabase, Neon, AWS RDS / Aurora, Google Cloud SQL, Azure, DigitalOcean, Railway, Render, Aiven, Timescale, your own server",
  },
  { id: "supabase", name: "Supabase (PostgreSQL)", engine: "postgresql", mode: "url", ready: true, note: "Paste its connection string (Supabase, Project Settings, Database)." },
  { id: "mysql", name: "MySQL / MariaDB", engine: "mysql", mode: "url", ready: true, covers: "PlanetScale, TiDB, AWS RDS MySQL, Hostinger MySQL, your own server", note: "The schema and the code are converted by Build_Core and checked by Prisma." },
  { id: "sqlserver", name: "Microsoft SQL Server / Azure SQL", engine: "sqlserver", mode: "url", ready: true, note: "Converted by Build_Core and checked by Prisma; fixed lists are stored as text." },
  { id: "cockroachdb", name: "CockroachDB", engine: "cockroachdb", mode: "url", ready: true, note: "Converted by Build_Core and checked by Prisma." },
  { id: "mongodb", name: "MongoDB / Atlas", engine: "mongodb", mode: "url", ready: true, note: "Converted by Build_Core and checked by Prisma; needs a replica set (every Atlas cluster has one)." },
  { id: "sqlite", name: "SQLite (a file)", engine: "sqlite", mode: "url", ready: true, note: "Only on a VPS or a Node.js panel (serverless hosts have no permanent disk)." },
];

export const hostById = (id: unknown) => HOSTS.find((h) => h.id === id) ?? null;
export const databaseById = (id: unknown) => DATABASES.find((d) => d.id === id) ?? null;

// ---------------------------------------------------------------------------------------------------- database URLs
const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.local$|.*\.internal$)/i;

/**
 * A pasted PostgreSQL connection URL, checked: right scheme, a host, a database name; not a private address unless the site is
 * hosted on the same server (VPS / panel), because a cloud host cannot reach "localhost" or a home network.
 */
export function checkPostgresUrl(raw: unknown, opts: { allowPrivate?: boolean } = {}): { url: string } | { error: string } {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { error: "Paste the database connection URL." };
  if (s.length > 2000 || /\s/.test(s)) return { error: "The connection URL has spaces or is too long." };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: "This is not a connection URL. It starts with postgresql:// (your database provider shows it as \"connection string\")." };
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") {
    if (/^mysql|^mariadb|^sqlserver|^mongodb/.test(u.protocol)) return { error: "This is not a PostgreSQL URL: choose its database type (MySQL, SQL Server, MongoDB ...) in the list first." };
    return { error: "The URL must start with postgresql://" };
  }
  if (!u.hostname) return { error: "The connection URL has no server name." };
  if (!u.pathname || u.pathname === "/") return { error: "The connection URL has no database name (the part after the last /)." };
  if (!u.username) return { error: "The connection URL has no user name." };
  if (!opts.allowPrivate && PRIVATE_HOST.test(u.hostname)) return { error: `${u.hostname} is a private address: a cloud host cannot reach it. Use your database's public address, or host on the same server (VPS).` };
  return { url: s };
}

/** "postgresql://user:***@host/db": what may be shown back to the person (never the password). */
export function maskDbUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.username ? decodeURIComponent(u.username) + ":***@" : ""}${u.host}${u.pathname}`;
  } catch {
    return "(hidden)";
  }
}
