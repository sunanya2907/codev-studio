// Fixed project files so the exported ZIP is a project you can run (npm install && npm run dev).
import type { GenFile } from "@/lib/files";
import { deployFiles } from "@/lib/deploy-files";
import { secureScaffoldFiles } from "@/lib/secure-scaffold";
import { projectTestFiles } from "@/lib/project-tests";
import { tailwindConfigSource } from "@/lib/design/tailwind";
import { THEME_PATH, themeCss } from "@/lib/design/catalog";
import { THEMES } from "@/lib/design/themes";
import { appShellScaffold } from "@/lib/app-shell-sources";

/**
 * Exact versions of every package of a generated project. Published 14+ days before they were chosen (supply-chain
 * hygiene: a brand-new release can be malicious before anyone notices). Next stays on 15 for generated sites on purpose:
 * Next 16 renames middleware.ts to proxy.ts, and the whole generated security layer is written for 15.
 */
export const PINNED_VERSIONS = {
  "@prisma/client": "5.22.0",
  bcryptjs: "2.4.3",
  jose: "5.10.0",
  "lucide-react": "0.468.0",
  next: "15.5.29",
  react: "19.1.10",
  "react-dom": "19.1.10",
  zod: "3.25.76",
  "@types/bcryptjs": "2.4.6",
  "@types/node": "20.19.43",
  "@types/react": "19.3.3",
  "@types/react-dom": "19.3.0",
  autoprefixer: "10.7.1",
  postcss: "8.5.34",
  prisma: "5.22.0",
  tailwindcss: "3.4.19",
  typescript: "5.9.3",
} as const;

// Project files + the files that let the project be hosted anywhere (Docker, Render, Railway, Vercel ...).
export function scaffoldFiles(appName: string, opts: { description?: string } = {}): GenFile[] {
  return [...baseScaffoldFiles(appName, opts.description), ...secureScaffoldFiles(), ...deployFiles(appName), ...projectTestFiles()];
}

function baseScaffoldFiles(appName: string, description?: string): GenFile[] {
  const siteName = appName || "My App";
  const desc = description || `${siteName}: website`;
  const name =
    appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-app";
  return [
    {
      path: "package.json",
      content: JSON.stringify(
        {
          name,
          version: "0.1.0",
          private: true,
          engines: { node: ">=20.9.0" },
          scripts: {
            dev: "next dev",
            "db:push": "prisma db push",
            "db:seed": "node prisma/seed.mjs",
            build: "prisma generate && next build",
            typecheck: "tsc --noEmit",
            start: "next start",
            "deploy:setup": "prisma db push && node prisma/seed.mjs",
            "vercel-build": "prisma generate && prisma db push --skip-generate && node prisma/seed.mjs && next build",
            postinstall: "prisma generate",
            // user journeys and logged-in attacks against the running site (same checks as the build sandbox): see TESTING.md
            "test:journeys": "node tests/run-journeys.mjs",
          },
          // EXACT versions on purpose (no ^ or ~): the sandbox proves THIS set compiles, and the user gets the same set.
          // Raise them only together, after the benchmark build suite passes (see PINNED_VERSIONS in lib/scaffold.ts).
          dependencies: {
            "@prisma/client": PINNED_VERSIONS["@prisma/client"],
            bcryptjs: PINNED_VERSIONS.bcryptjs,
            jose: PINNED_VERSIONS.jose,
            "lucide-react": PINNED_VERSIONS["lucide-react"],
            next: PINNED_VERSIONS.next,
            react: PINNED_VERSIONS.react,
            "react-dom": PINNED_VERSIONS["react-dom"],
            zod: PINNED_VERSIONS.zod,
          },
          devDependencies: {
            "@types/bcryptjs": PINNED_VERSIONS["@types/bcryptjs"],
            "@types/node": PINNED_VERSIONS["@types/node"],
            "@types/react": PINNED_VERSIONS["@types/react"],
            "@types/react-dom": PINNED_VERSIONS["@types/react-dom"],
            autoprefixer: PINNED_VERSIONS.autoprefixer,
            postcss: PINNED_VERSIONS.postcss,
            prisma: PINNED_VERSIONS.prisma,
            tailwindcss: PINNED_VERSIONS.tailwindcss,
            typescript: PINNED_VERSIONS.typescript,
          },
        },
        null,
        2
      ),
    },
    {
      path: "tsconfig.json",
      content: JSON.stringify(
        {
          compilerOptions: {
            target: "ES2017",
            lib: ["dom", "dom.iterable", "esnext"],
            allowJs: true,
            skipLibCheck: true,
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            module: "esnext",
            moduleResolution: "bundler",
            resolveJsonModule: true,
            isolatedModules: true,
            jsx: "preserve",
            incremental: true,
            plugins: [{ name: "next" }],
            paths: { "@/*": ["./*"] },
          },
          include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
          exclude: ["node_modules"],
        },
        null,
        2
      ),
    },
    {
      path: "next.config.mjs",
      // No typescript.ignoreBuildErrors and no eslint.ignoreDuringBuilds: a site that does not compile must not be shipped.
      // (They used to be switched on, which hid real bugs until the user found them.)
      content: "/** @type {import('next').NextConfig} */\nconst nextConfig = { poweredByHeader: false, productionBrowserSourceMaps: false };\nexport default nextConfig;\n",
    },
    { path: "postcss.config.mjs", content: "export default {\n  plugins: { tailwindcss: {}, autoprefixer: {} },\n};\n" },
    {
      path: "tailwind.config.ts",
      content: tailwindConfigSource(), // colours, fonts and corners from the theme (lib/design)
    },
    {
      path: "app/globals.css",
      content:
        "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
    },
    // the colour theme (lib/design): every build writes the one chosen for its idea; this default keeps any project readable
    { path: THEME_PATH, content: themeCss(THEMES.indigo) },
    {
      path: "app/layout.tsx",
      content: `import "./globals.css";\nimport "./theme.css";\nimport type { Metadata, Viewport } from "next";\nimport type { ReactNode } from "react";\nimport PwaRegister from "@/components/PwaRegister";\nimport { APP_BRAND } from "@/lib/app-brand";\n\nfunction siteUrl(): URL {\n  try {\n    return new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000");\n  } catch {\n    return new URL("http://localhost:3000");\n  }\n}\n\nexport const metadata: Metadata = {\n  metadataBase: siteUrl(),\n  title: { default: ${JSON.stringify(siteName)}, template: ${JSON.stringify("%s | " + siteName)} },\n  description: ${JSON.stringify(desc)},\n  openGraph: { type: "website", siteName: ${JSON.stringify(siteName)}, title: ${JSON.stringify(siteName)}, description: ${JSON.stringify(desc)} },\n  twitter: { card: "summary_large_image", title: ${JSON.stringify(siteName)}, description: ${JSON.stringify(desc)} },\n  robots: { index: true, follow: true },\n  appleWebApp: { capable: true, title: ${JSON.stringify(appName || "My App")}, statusBarStyle: "black-translucent" },\n};\n\nexport const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: APP_BRAND.background };\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="en">\n      <body>\n        {children}\n        <PwaRegister />\n      </body>\n    </html>\n  );\n}\n`,
    },
    {
      path: "public/icon.svg",
      content:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#0b0f19"/><circle cx="256" cy="256" r="150" fill="#2563eb"/><circle cx="256" cy="256" r="60" fill="#fff"/></svg>\n',
    },
    {
      path: "public/sw.js",
      content:
        '// Minimal service worker: makes the app installable. It never caches API calls or pages (private data),\n// it only shows /offline.html when the network is down.\nself.addEventListener("install", (e) => {\n  self.skipWaiting();\n  e.waitUntil(caches.open("offline-v1").then((c) => c.add("/offline.html")).catch(() => {}));\n});\nself.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));\nself.addEventListener("fetch", (event) => {\n  if (event.request.mode !== "navigate") return;\n  event.respondWith(\n    fetch(event.request).catch(() => caches.open("offline-v1").then((c) => c.match("/offline.html")).then((r) => r || new Response("Offline", { status: 503 })))\n  );\n});\n',
    },
    {
      path: "capacitor.config.json",
      content: JSON.stringify(
        {
          appId: "com.example." + name.replace(/-/g, "").slice(0, 24),
          appName: appName || "My App",
          webDir: "public",
          server: { url: "https://YOUR-DEPLOYED-SITE.vercel.app", cleartext: false },
          android: { allowMixedContent: false },
        },
        null,
        2
      ),
    },
    // "Every website is also an app": manifest, home-screen icons, install prompt, offline page, Google Play link (lib/app-shell.ts)
    ...appShellScaffold(siteName, desc),
    {
      path: "lib/db.ts",
      content:
        'import { PrismaClient } from "@prisma/client";\n\nconst g = globalThis as unknown as { prisma?: PrismaClient };\nexport const db = g.prisma ?? new PrismaClient();\nif (process.env.NODE_ENV !== "production") g.prisma = db;\n',
    },
    {
      path: ".env.example",
      content:
        'DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/DBNAME"\n# Any long random text (32+ chars), used to sign login cookies\nSESSION_SECRET="change-me-to-a-long-random-string"\n# The person who registers with this email becomes the admin\nADMIN_EMAIL="you@example.com"\n# First admin password (10+ characters). If empty, a random one is printed once by the seed.\nADMIN_PASSWORD=""\n# Optional: your own provider keys for production (when set they are used instead of the Build_Core trial gateway)\n# RESEND_API_KEY=""\n# MAIL_FROM="Shop <no-reply@yourdomain.com>"\n# STRIPE_SECRET_KEY=""\n# STRIPE_WEBHOOK_SECRET=""\n# RAZORPAY_KEY_ID=""\n# RAZORPAY_KEY_SECRET=""\n# RAZORPAY_WEBHOOK_SECRET=""\n# Sign in with Google (see INTEGRATIONS.md when the site has it)\n# GOOGLE_CLIENT_ID=""\n# GOOGLE_CLIENT_SECRET=""\n# GEMINI_API_KEY=""\n# Trial services from Build_Core (the exported ZIP comes with a .env that has these, valid for a few days)\n# BUILD_CORE_GATEWAY_URL=""\n# BUILD_CORE_GATEWAY_TOKEN=""\n# Google Play app (optional, see MOBILE_APP.md): the package ID and the SHA-256 fingerprint(s) of its signing key\n# ANDROID_PACKAGE_NAME=""\n# ANDROID_SHA256_FINGERPRINTS=""\n# Public address of the site (used in password-reset links)\nNEXT_PUBLIC_APP_URL="http://localhost:3000"\n',
    },
    {
      path: "prisma/seed.mjs",
      content:
        'import { PrismaClient } from "@prisma/client";\nimport bcrypt from "bcryptjs";\nimport { randomBytes } from "crypto";\n\nconst db = new PrismaClient();\nconst email = (process.env.ADMIN_EMAIL || "admin@example.com").toLowerCase();\n// No default password: use ADMIN_PASSWORD, or a random one that is printed once.\nconst given = process.env.ADMIN_PASSWORD;\nconst password = given || randomBytes(12).toString("base64url");\n\n// Creates the admin account once. An existing admin keeps their password.\nconst existing = await db.user.findUnique({ where: { email } }).catch(() => null);\nif (existing) {\n  await db.user.update({ where: { email }, data: { role: "ADMIN" } }).catch((e) => console.error("Seed skipped:", e.message));\n  console.log("Admin ready:", email, "(password unchanged)");\n} else {\n  await db.user\n    .create({ data: { email, name: "Admin", passwordHash: await bcrypt.hash(password, 12), role: "ADMIN" } })\n    .then(() => console.log("Admin created:", email, given ? "(password from ADMIN_PASSWORD)" : "/ one-time password: " + password + "  (save it now, change it after login)"))\n    .catch((e) => console.error("Seed skipped:", e.message));\n}\nawait db.$disconnect();\n',
    },
    { path: ".gitignore", content: "node_modules\n.next\n.env\n.env.local\nnext-env.d.ts\n" },
    {
      path: "README.md",
      content: `# ${appName || "My App"}\n\nGenerated by Build_Core. Docs: see SRS.md (requirements) and QA_REPORT.md (review and deploy checklist). Want it as a phone app (Android, iPhone, Google Play)? See MOBILE_APP.md.\n\n## Run it\n\n1. \`npm install\`\n2. Copy \`.env.example\` to \`.env\` and fill in DATABASE_URL (any PostgreSQL, e.g. Neon), SESSION_SECRET (a long random text) and ADMIN_EMAIL (your email)\n3. \`npx prisma db push\` then \`npm run db:seed\` (creates the admin account)\n4. \`npm run dev\` and open http://localhost:3000\n\n## Test it\n\nWith the site running, \`npm run test:journeys\` checks it like real users and attackers would (accounts, admin, checkout, IDOR and price tampering). See TESTING.md.\n\n## Pages\n\nHosting: push to GitHub, then follow DEPLOY.md (Vercel, Render, Railway, Docker/VPS, Hostinger Node.js ...).\n\nHome is \`/\`. Users sign in at \`/login\`, administrators at \`/admin/login\` (use ADMIN_EMAIL and your ADMIN_PASSWORD (or the one-time password printed by the seed), then change it).\n\n## Deploy\n\nPush to GitHub and import the repo in Vercel. Add DATABASE_URL, SESSION_SECRET and ADMIN_EMAIL as environment variables, then run \`npx prisma db push\` once.\n\nAI-generated code: read QA_REPORT.md and test before real use.\n`,
    },
  ];
}
