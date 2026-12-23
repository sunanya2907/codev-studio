// The editor's fixed data: the agent tabs, the saved-build shape, the locked-code text, and a safe JSON reader.
import { Layers, Layout, Server, Database, ShieldCheck, GitBranch } from "lucide-react";

export interface HistoryItem {
  id: string;
  prompt: string;
  spec: string;
  frontend: string;
  backend: string;
  database: string;
  qa?: string;
  flow?: string | null; // pseudocode & flowchart
  createdAt: string;
  status?: string; // BUILDING | DONE | FAILED
  error?: string | null;
  jobId?: string; // a BUILDING build's job: its stored events rebuild the progress panel
}

/**
 * A build that did not pass its checks but whose code was kept (lib/build/worker-deps.ts saveDraft): it opens as a DRAFT, with its
 * QA report saying what still fails. A build that failed before any code was written has nothing to open.
 */
export const isDraftItem = (item: Pick<HistoryItem, "status" | "frontend">): boolean =>
  item.status === "FAILED" && typeof item.frontend === "string" && item.frontend.trim().length > 0;

// What a free user sees instead of code. The real code never reaches the editor box.
export const LOCKED_TEXT = "// Locked on Free Plan.\n// Your Live Preview works. Upgrade to view, copy, edit and export the code.";

export const AGENTS = [
  {
    id: 1,
    key: "spec",
    name: "Agent 1",
    role: "SRS Document",
    badgeColor: "from-brand-700 to-brand-800",
    icon: Layers,
    placeholder: "Ask Agent 1 to change the SRS (requirements, data model, API)...",
    buttonLabel: "Customize SRS",
    freeAccessible: false,
  },
  {
    id: 2,
    key: "frontend",
    name: "Agent 2",
    role: "Frontend UI",
    badgeColor: "from-brand-700 to-brand-800",
    icon: Layout,
    placeholder: "Ask Agent 2 to change pages or components...",
    buttonLabel: "Customize UI",
    freeAccessible: false,
  },
  {
    id: 3,
    key: "backend",
    name: "Agent 3",
    role: "Backend API",
    badgeColor: "from-brand-700 to-brand-800",
    icon: Server,
    placeholder: "Ask Agent 3 to change or add API routes...",
    buttonLabel: "Customize API",
    freeAccessible: false,
  },
  {
    id: 4,
    key: "database",
    name: "Agent 4",
    role: "Database Schema",
    badgeColor: "from-brand-700 to-brand-800",
    icon: Database,
    placeholder: "Ask Agent 4 to update Prisma/SQL schema...",
    buttonLabel: "Customize DB",
    freeAccessible: false,
  },
  {
    id: 5,
    key: "qa",
    name: "Agent 5",
    role: "Security & Deploy QA",
    badgeColor: "from-brand-700 to-brand-800",
    icon: ShieldCheck,
    placeholder: "Ask Agent 5 to audit security & deployment...",
    buttonLabel: "Customize QA",
    freeAccessible: false,
  },
  {
    id: 6,
    key: "flow",
    name: "Pseudocode & Flowchart",
    role: "", // not one of the 5 agents: shown under its own name
    isAgent: false,
    badgeColor: "from-brand-700 to-brand-800",
    icon: GitBranch,
    placeholder: "Ask to change or add a flowchart or pseudocode...",
    buttonLabel: "Customize Flow",
    freeAccessible: false,
  },
];

export type EditorAgent = (typeof AGENTS)[number];

// An App build has its own agents (the same steps, working to the app rules in lib/app-mode.ts): the tabs name them so, and
// their customize box asks for app changes.
const APP_AGENT_TEXT: Record<string, { role: string; placeholder: string; buttonLabel: string }> = {
  spec: { role: "App Spec", placeholder: "Ask Agent 1 to change the app's screens, data or API...", buttonLabel: "Customize Spec" },
  frontend: { role: "App Screens", placeholder: "Ask Agent 2 to change a screen, the tab bar or a form...", buttonLabel: "Customize Screens" },
  backend: { role: "App API", placeholder: "Ask Agent 3 to change or add an API route of the app...", buttonLabel: "Customize API" },
  database: { role: "App Data", placeholder: "Ask Agent 4 to update the app's database schema...", buttonLabel: "Customize Data" },
  qa: { role: "Mobile QA & Security", placeholder: "Ask Agent 5 to review the app on phones and its security...", buttonLabel: "Customize QA" },
};

/** The editor's agents for a website or an App build. */
export function agentsFor(kind: "website" | "app"): EditorAgent[] {
  if (kind !== "app") return AGENTS;
  return AGENTS.map((a) => (APP_AGENT_TEXT[a.key] ? { ...a, ...APP_AGENT_TEXT[a.key] } : a));
}

// If the server times out, Vercel answers with an HTML error page instead of JSON.
// Calling res.json() on that throws "Unexpected token '<'" - show something readable instead.
export async function readJson(res: Response) {
  try {
    return await res.json();
  } catch {
    return {
      error:
        res.status === 504 || res.status === 408
          ? "The request timed out. Please try again."
          : `Server error (${res.status}). Please try again.`,
    };
  }
}
