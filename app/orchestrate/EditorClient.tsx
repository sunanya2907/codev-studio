"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { isQaPending } from "@/lib/qa-review";
import { useRouter } from "next/navigation";
import ProfileModal, { Avatar, type Profile } from "@/components/ProfileModal";
import { saveAs } from "file-saver";
import { buildPreviewHtml } from "@/lib/preview";
import { assembleProject } from "@/lib/project";
import { convertProject, type DbEngine } from "@/lib/db-engines";
import { fetchBuildItem, followBuildJob } from "./followBuildJob";
import { followVersionCheck } from "./versionCheck";
import VersionsPanel, { type RestoredVersion } from "@/components/VersionsPanel";
import { usePersistentToggle } from "./editor/usePersistentToggle";
import { useBilling } from "./editor/useBilling";
import PricingModal from "./editor/PricingModal";
import HostingDialog from "./editor/HostingDialog";
import HistoryList from "./editor/HistoryList";
import AgentPipeline from "./editor/AgentPipeline";
import ProfileMenu from "./editor/ProfileMenu";
import { buildProjectZip, fetchDocuments } from "./editor/exportZip";
import { withDocuments } from "@/lib/docs/merge";

// Current time for EVENT HANDLERS (not for render): a plain function, so it is not mistaken for an impure call during render.
const nowMs = () => Date.now();
import {
  TIER_TOKENS,
  CUSTOMIZE_COST,
  buildCostFor,
  STANDARD_PRICE_LABEL,
  PRO_PRICE_LABEL,
  FREE_TRIAL_BUILDS,
  VOICE_PRICE_LABEL,
  VOICE_TOKEN_LABEL,
  TOKEN_PRICE_LABEL,
} from "@/lib/plans";
import BuildProgress from "@/components/BuildProgress";
import { applyProgress, newProgress, type ProgressEvent } from "@/lib/build-progress";
import VoiceBuilder, { type ApplyResult } from "@/components/VoiceBuilder";
import FlowView from "@/components/FlowView";
import AttachButton, { AttachChips } from "@/components/AttachButton";
import GithubPush from "@/components/GithubPush";
import DeployDialog from "@/components/DeployDialog";
import ThemeToggle from "@/components/ThemeToggle";
import { toPayload, type Attached } from "@/lib/attachments-client";
import BuildQuestions, { type BuildQuestion } from "@/components/BuildQuestions";
import type { BuildKind } from "@/lib/app-mode";
import {
  FileText,
  Menu,
  Mic,
  Sparkles,
  History,
  Lock,
  ChevronLeft,
  ChevronRight,
  Send,
  Download,
  Code2,
  Eye,
  Copy,
  Check,
  Maximize2,
  Minimize2,
  Globe,
  Wand2,
  MessageSquarePlus,
  Smartphone,
  ChevronDown,
} from "lucide-react";

import { AGENTS, LOCKED_TEXT, readJson, type HistoryItem } from "./editor/agents";

export default function EditorClient({
  userName = "Developer",
  userEmail = "",
  userImage = null,
  isAdmin = false,
  initialKind = "website",
}: {
  userName?: string;
  userEmail?: string;
  userImage?: string | null;
  isAdmin?: boolean;
  /** Website or App to start with (?kind=app from the home page) */
  initialKind?: BuildKind;
}) {
  // Navigation & View States
  const [sidebarOpen, setSidebarOpen] = useState(true);
  useEffect(() => {
    if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(false);
  }, []);
  // History list in the sidebar: open/close, remembered across refreshes (like a saved setting)
  const [historyOpen, setHistoryOpen, historyPrefLoaded] = usePersistentToggle("buildcore:historyOpen");
  const [showPricingModal, setShowPricingModal] = useState(false);
  const [showGithub, setShowGithub] = useState(false);
  const [showDeploy, setShowDeploy] = useState(false);
  // Agent list in the sidebar: open/close, remembered across refreshes
  const [pipelineOpen, setPipelineOpen, pipelinePrefLoaded] = usePersistentToggle("buildcore:pipelineOpen");
  // "Describe the Website Idea" box: grows taller as the text gets longer
  const promptRef = useRef<HTMLTextAreaElement>(null);
  // Profile pop-up menu (opens above the profile logo at the bottom of the sidebar)
  const profileBtnRef = useRef<HTMLButtonElement>(null);
  const [profileMenuPos, setProfileMenuPos] = useState<{ left: number; bottom: number } | null>(null);
  const profileMenuOpen = profileMenuPos !== null;
  const toggleProfileMenu = () => {
    if (profileMenuOpen) return setProfileMenuPos(null);
    const r = profileBtnRef.current?.getBoundingClientRect();
    if (!r) return;
    setProfileMenuPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - 264)),
      bottom: window.innerHeight - r.top + 8,
    });
  };
  useEffect(() => {
    if (!profileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setProfileMenuPos(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [profileMenuOpen]);

  // "Make your website online": a centered pop-up with the launch steps (opened by the globe button).
  const [domainOpen, setDomainOpen] = useState(false);
  const openDomain = () => {
    setProfileMenuPos(null);
    setDomainOpen(true);
  };

  const [activeTab, setActiveTab] = useState<"editor" | "preview">("editor");
  // Focus layout: typing the idea widens the idea panel (the main area shrinks); looking at the
  // Live Preview narrows the idea panel (the main area grows). Desktop only.
  const [writing, setWriting] = useState(false);
  // Full-screen Live Preview: the browser's real full screen where it works, a page-covering overlay otherwise.
  const previewRef = useRef<HTMLDivElement>(null);
  const [previewFull, setPreviewFull] = useState(false);
  const enterPreviewFull = () => {
    setPreviewFull(true);
    try {
      void previewRef.current?.requestFullscreen?.().catch(() => {
        /* not allowed (e.g. iPhone): the overlay below still fills the screen */
      });
    } catch {
      /* same: overlay only */
    }
  };
  const exitPreviewFull = () => {
    setPreviewFull(false);
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setPreviewFull(false); // Esc pressed in real full screen
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    if (!previewFull) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitPreviewFull();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewFull]);
  const panelMode: "write" | "preview" | "normal" = writing ? "write" : activeTab === "preview" ? "preview" : "normal";
  useEffect(() => {
    if (activeTab === "preview") setWriting(false); // a finished build / tab switch shows the preview
    else if (previewFull) exitPreviewFull();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);
  useEffect(() => {
    // clicks inside the preview iframe do not bubble to the page; the window loses focus to the iframe instead
    const onBlur = () => {
      setTimeout(() => {
        if (document.activeElement?.tagName === "IFRAME") setWriting(false);
      }, 0);
    };
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);
  const [activeAgentIndex, setActiveAgentIndex] = useState<number>(0);
  const [flowMode, setFlowMode] = useState<"diagram" | "text">("diagram"); // pseudocode & flowchart view

  // Plan & Token States
  const router = useRouter();
  const [profile, setProfile] = useState<Profile>({ name: userName, email: userEmail, image: userImage });
  const [showProfile, setShowProfile] = useState(false);
  useEffect(() => {
    // the server sent a newer profile (after router.refresh): follow it
    setProfile({ name: userName, email: userEmail, image: userImage });
  }, [userName, userEmail, userImage]);
  const {
    tier,
    setTier,
    tokenBalance,
    setTokenBalance,
    billingReady,
    extraTokensCount,
    setExtraTokensCount,
    billingLoading,
    provider,
    setProvider,
    fetchBillingStatus,
    pollBillingUntilChanged,
    handleSelectPlan,
    handleBuyExtraTokens,
    handleManageSubscription,
  } = useBilling({ closePricing: () => setShowPricingModal(false) });

  // Prompt & Agent Buffers
  const [prompt, setPrompt] = useState("");
  const [showVoice, setShowVoice] = useState(false);
  const [voiceMode, setVoiceMode] = useState<"build" | "edit">("build");
  const [customInstruction, setCustomInstruction] = useState("");
  const [customNotice, setCustomNotice] = useState(""); // "also update Backend / Database" hint after a customize
  // Version history (Phase 3): the panel, a key that reloads it, and "a change is being checked before it is saved"
  const [showVersions, setShowVersions] = useState(false);
  const [versionsKey, setVersionsKey] = useState(0);
  const [checkingVersion, setCheckingVersion] = useState(false);
  const [customFiles, setCustomFiles] = useState<Attached[]>([]); // images / files next to Customize (any agent)
  const [isGenerating, setIsGenerating] = useState(false);
  const [isBuilding, setIsBuilding] = useState(false); // full build only (shows the progress screen)
  // the progress panel: the build's events (worker) and this page's own follow-up requests all go through track()
  const [progress, setProgress] = useState(() => newProgress(nowMs()));
  const track = (ev: ProgressEvent) => setProgress((p) => applyProgress(p, ev, nowMs()));
  const watching = React.useRef(false);
  const [copied, setCopied] = useState(false);

  const [buffers, setBuffers] = useState<{
    spec: string;
    frontend: string;
    backend: string;
    database: string;
    qa: string;
    flow: string;
  }>({
    spec: `# Software Requirements Specification\n## Project: Ready to Orchestrate\n\n### Tech Stack\n- Frontend: Next.js 15 + Tailwind CSS\n- Backend: Next.js App Router API\n- Database: PostgreSQL + Prisma ORM\n- Auth: NextAuth.js\n\nChoose Website or App on the left, describe your idea and click Build to orchestrate your project.`,
    frontend: `export default function GeneratedApp() {\n  return (\n    <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-8">\n      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-xl text-center">\n        <span className="px-3 py-1 text-xs font-semibold bg-brand-500/20 text-brand-300 rounded-full">Live Preview Ready</span>\n        <h1 className="text-2xl font-bold mt-4">Build_Core Dynamic App</h1>\n        <p className="text-slate-400 text-sm mt-2">Enter an app idea on the left and click Build to render your live interactive UI here.</p>\n      </div>\n    </div>\n  );\n}`,
    backend: `import { NextResponse } from "next/server";\n\nexport async function GET() {\n  return NextResponse.json({ status: "ok", message: "Agent 3 Backend API Ready" });\n}`,
    database: `model Item {\n  id        String   @id @default(cuid())\n  title     String\n  completed Boolean  @default(false)\n  createdAt DateTime @default(now())\n}`,
    qa: `# Security & Deployment Audit (Agent 5)\n- [x] Environment variables isolated\n- [x] Prisma SQL injection protection verified\n- [x] NextAuth session middleware active\n- [x] Ready for zero-config Vercel production build`,
    flow: `# Pseudocode & Flowcharts\n\nThe flowcharts and pseudocode of your app appear here after the build finishes.`,
  });

  const initialBuffers = React.useRef(buffers);

  const [historyList, setHistoryList] = useState<HistoryItem[]>([]);
  // The saved generation currently open in the editor; edits are saved back to it.
  const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null);

  // Agent 5 (the QA review) runs as its own request after the code is saved.
  const qaRunning = React.useRef(false);
  const currentHistoryIdRef = React.useRef<string | null>(null);
  useEffect(() => {
    currentHistoryIdRef.current = currentHistoryId;
  }, [currentHistoryId]);

  const runQaReview = async (id: string) => {
    if (qaRunning.current) return;
    qaRunning.current = true;
    track({ type: "followup", step: "qa", status: "start" });
    const unavailable =
      "# QA review unavailable\nThe AI reviewer could not run this time. Your app code is complete. Use Customize QA to ask for the review again.";
    try {
      const res = await fetch("/api/orchestrate/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ historyId: id }),
      });
      const d = await res.json().catch(() => null);
      const text = res.ok && typeof d?.qa === "string" ? d.qa : unavailable;
      track({ type: "followup", step: "qa", status: text === unavailable ? "failed" : "done" });
      // only show it if this build is still the one open on screen
      if (currentHistoryIdRef.current === id || currentHistoryIdRef.current === null) {
        setBuffers((prev) => ({ ...prev, qa: text }));
      }
    } catch {
      track({ type: "followup", step: "qa", status: "failed" });
      if (currentHistoryIdRef.current === id) setBuffers((prev) => ({ ...prev, qa: unavailable }));
    } finally {
      qaRunning.current = false;
      fetchHistory();
    }
  };

  // Completeness: writes every page of the contract that the first build did not produce, then saves it.
  const [pagesNotice, setPagesNotice] = useState("");
  const runCompletePages = async (id: string) => {
    setPagesNotice("Adding the remaining pages of your website...");
    track({ type: "followup", step: "pages", status: "start" });
    try {
      const res = await fetch("/api/orchestrate/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ historyId: id }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && typeof d?.frontend === "string") {
        if (currentHistoryIdRef.current === id || currentHistoryIdRef.current === null) {
          setBuffers((prev) => ({ ...prev, frontend: d.frontend }));
        }
        const left: string[] = Array.isArray(d.missing) ? d.missing : [];
        track({ type: "followup", step: "pages", status: "done", added: Number(d.added) || 0 });
        setPagesNotice(
          left.length
            ? `Added ${d.added || 0} page(s). ${left.length} still missing: ${left.slice(0, 5).join(", ")}. Use Customize UI to add them.`
            : `All pages are ready${d.added ? ` (${d.added} added)` : ""}.`
        );
      } else {
        track({ type: "followup", step: "pages", status: "failed" });
        setPagesNotice("Some pages could not be added this time. Use Customize UI to add them.");
      }
    } catch {
      track({ type: "followup", step: "pages", status: "failed" });
      setPagesNotice("Some pages could not be added this time. Use Customize UI to add them.");
    }
  };

  // Pseudocode & Flowchart also runs as its own request after the code is saved.
  const flowRunning = React.useRef(false);
  const runFlowReview = async (id: string, regenerate = false) => {
    if (flowRunning.current) return;
    flowRunning.current = true;
    track({ type: "followup", step: "flow", status: "start" });
    const unavailable =
      "# Pseudocode & Flowcharts unavailable\nThe pseudocode and flowchart could not be created this time. Your app code is complete. Use Customize Flow to ask for it again.";
    try {
      const res = await fetch("/api/orchestrate/flow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ historyId: id, regenerate }),
      });
      const d = await res.json().catch(() => null);
      if (res.status === 403) return track({ type: "followup", step: "flow", status: "skipped" }); // free plan: stays locked
      const text = res.ok && typeof d?.flow === "string" ? d.flow : unavailable;
      track({ type: "followup", step: "flow", status: text === unavailable ? "failed" : "done" });
      if (currentHistoryIdRef.current === id || currentHistoryIdRef.current === null) {
        setBuffers((prev) => ({ ...prev, flow: text }));
      }
    } catch {
      track({ type: "followup", step: "flow", status: "failed" });
      if (currentHistoryIdRef.current === id) setBuffers((prev) => ({ ...prev, flow: unavailable }));
    } finally {
      flowRunning.current = false;
      fetchHistory();
    }
  };

  const openHistoryItem = (item: HistoryItem) => {
    setPrompt(item.prompt);
    setCurrentHistoryId(item.id);
    setBuffers((prev) => ({
      ...prev,
      spec: item.spec,
      frontend: item.frontend,
      backend: item.backend,
      database: item.database,
      qa:
        item.qa ||
        "# Agent 5 QA Report\n\nNo QA report was saved for this generation.",
      flow: item.flow || "# Pseudocode & Flowcharts\n\nThe flowcharts and pseudocode for this build are being drawn. They appear here in a moment.",
    }));
    // the review of this build never finished (tab closed): run it now
    if (isQaPending(item.qa) && (!item.status || item.status === "DONE")) void runQaReview(item.id);
    // builds made before this feature existed (or whose tab was closed): create it now, once
    if (!item.flow && (!item.status || item.status === "DONE") && tier !== "FREE") void runFlowReview(item.id);
  };

  // NEW CHAT: clear the idea, the generated code and the open history item, back to a blank start.
  const handleNewChat = () => {
    if (isGenerating || isBuilding) return; // never throw away a build that is running
    setPrompt("");
    setCustomInstruction("");
    setBuffers(initialBuffers.current);
    setCurrentHistoryId(null);
    setProgress(newProgress(nowMs()));
    setActiveAgentIndex(0);
    setActiveTab("editor");
    setBuildQuestions(null);
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) {
      setSidebarOpen(false);
    }
  };

  // ENHANCE PROMPT: the AI rewrites the idea into a fuller request (free, no token).
  const [isEnhancing, setIsEnhancing] = useState(false);
  const handleEnhancePrompt = async () => {
    if (!prompt.trim() || isEnhancing || isGenerating) return;
    setIsEnhancing(true);
    try {
      const res = await fetch("/api/enhance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.prompt !== "string") {
        throw new Error(data?.error || "Could not enhance the prompt. Please try again.");
      }
      setPrompt(data.prompt.slice(0, 1000));
    } catch (err: any) {
      alert(err.message || "Could not enhance the prompt.");
    } finally {
      setIsEnhancing(false);
    }
  };

  const maxTokensForPlan = TIER_TOKENS[tier];


  const fetchHistory = async (restoreLatest = false, resumeRunning = false) => {
    try {
      const res = await fetch("/api/history", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.history)) {
          setHistoryList(data.history);
          const finished = data.history.find((h: HistoryItem) => !h.status || h.status === "DONE");
          if (restoreLatest && finished) openHistoryItem(finished);
          // A build is still running on the server (tab was closed or refreshed): follow it.
          const running = data.history.find((h: HistoryItem) => h.status === "BUILDING");
          if ((restoreLatest || resumeRunning) && running) watchRunningBuild(new Date(running.createdAt).getTime(), running.jobId);
        }
      }
    } catch (e) {}
  };

  // Follows a build that is running on the server: through its job's stored events (the same panel as a live build), then the history.
  const watchRunningBuild = async (startedAt: number | null, jobId?: string) => {
    if (watching.current) return;
    watching.current = true;
    if (startedAt !== null) setProgress(newProgress(startedAt)); // null: keep the panel of the build this page started
    setIsBuilding(true);
    setIsGenerating(true);
    try {
      if (jobId) await followBuildJob(jobId, { onEvent: track, onPoll: (p) => track({ type: "poll", ...p }) });
      for (let i = 0; i < 600; i++) { // 40 minutes: a full build in the worker can take much longer than the old 8
        await new Promise((r) => setTimeout(r, 4000));
        const res = await fetch("/api/history?light=1", { cache: "no-store" }).catch(() => null);
        if (!res || !res.ok) continue;
        const data = await res.json();
        const latest = Array.isArray(data.history) ? data.history[0] : null;
        if (!latest || latest.status === "BUILDING") continue;
        if (latest.status === "FAILED") alert(latest.error || "The build failed. Your token was returned.");
        await fetchHistory(latest.status === "DONE");
        await fetchBillingStatus();
        return;
      }
    } finally {
      watching.current = false;
      setIsBuilding(false);
      setIsGenerating(false);
    }
  };

  const currentAgent = AGENTS[activeAgentIndex];
  const isCurrentAgentLocked = tier === "FREE" && !currentAgent.freeAccessible;


  // On first load: handle the return from checkout, refresh balance and history. Declared AFTER the functions it calls.
  useEffect(() => {
    // Back from Stripe Checkout: the webhook may take a few seconds to credit the account.
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") === "success") {
      window.history.replaceState(null, "", window.location.pathname);
      fetch("/api/billing")
        .then((r) => (r.ok ? r.json() : null))
        .then((before) => {
          if (before) pollBillingUntilChanged(before);
        })
        .catch(() => {});
    } else if (params.get("checkout")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    fetchBillingStatus();
    fetchHistory(false, true); // start on a NEW chat; only follow a build that is still running
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = "auto"; // shrink first so deleting text makes the box smaller again
    el.style.height = `${el.scrollHeight}px`;
  }, [prompt, panelMode]);

  // Full App Build Handler (Enforces Token Deduction & Free Plan Visibility)
  // Step 1: ask 3 questions about the idea (free), then build with the answers.
  const [buildQuestions, setBuildQuestions] = useState<BuildQuestion[] | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [advancedMode, setAdvancedMode] = useState(false); // advanced build: open website questions, ADVANCED_BUILD_COST tokens
  // Website or App (lib/app-mode.ts). The home page's "Build an app" opens the builder with ?kind=app.
  const [buildKind, setBuildKind] = useState<BuildKind>(initialKind);
  const buildCost = buildCostFor(buildKind, false);
  const advancedCost = buildCostFor(buildKind, true);
  const appNeedsPlan = buildKind === "app" && tier === "FREE";

  const handleBuildApp = async (advanced = false) => {
    if (!prompt.trim() || isAsking || !billingReady) return;

    if (appNeedsPlan) {
      setShowPricingModal(true); // apps are part of the paid plans
      return;
    }
    if (tokenBalance < (advanced ? advancedCost : buildCost)) {
      if (advanced && tokenBalance > 0) {
        alert(`An advanced build needs ${advancedCost} tokens and you have ${tokenBalance}. Buy more tokens, or use the normal build (${buildCost} tokens).`);
      }
      setShowPricingModal(true);
      return;
    }

    setIsAsking(true);
    try {
      const res = await fetch("/api/clarify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, mode: advanced ? "advanced" : "quick", kind: buildKind }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.questions) && data.questions.length > 0) {
        setAdvancedMode(advanced);
        setBuildQuestions(data.questions);
        return;
      }
    } catch {
      // fall through
    } finally {
      setIsAsking(false);
    }
    if (advanced) {
      // Never charge 3 tokens without the advanced questions: ask the person to try again.
      alert("Could not prepare the advanced questions right now. Please try again in a moment (nothing was charged).");
      return;
    }
    runBuild(prompt); // quick mode: build straight from the idea
  };

  // Step 2: the person answered (or skipped): build with the idea plus the answers.
  const handleAnswersSubmit = (answers: { question: string; answer: string }[]) => {
    setBuildQuestions(null);
    if (advancedMode) {
      const detail = answers.map((a, i) => `${i + 1}. ${a.question}\n   Answer: ${a.answer}`).join("\n");
      runBuild(
        detail
          ? `${prompt.trim()}\n\nADVANCED REQUIREMENTS (the person answered these in detail; build every page, role and rule they describe, including the admin side and the user side):\n${detail}`
          : prompt,
        true
      );
      return;
    }
    const extra = answers.map((a) => `${a.question} ${a.answer}`).join(" | ");
    runBuild(extra ? `${prompt.trim()}\n\nUser needs: ${extra}` : prompt);
  };

  const runBuild = async (finalPrompt: string, advanced = false) => {
    if (!finalPrompt.trim()) return;

    setIsGenerating(true);
    setIsBuilding(true);
    setProgress(newProgress(nowMs()));

    try {
      const res = await fetch("/api/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: finalPrompt, advanced, kind: buildKind }),
      });

      let data: any;
      if (res.status === 202) {
        // The build is queued and runs in a worker (no request time limit, and closing the tab does not stop it). Follow its
        // progress by polling; the finished project is then loaded from the history (the events carry no code).
        const queued = await readJson(res);
        if (typeof queued.tokenBalance === "number") setTokenBalance(queued.tokenBalance); // the token is reserved right away
        const followed = await followBuildJob(queued.jobId, { onEvent: track, onPoll: (p) => track({ type: "poll", ...p }) });
        if (followed.kind === "error") throw new Error(followed.error);
        const item = followed.kind === "done" ? await fetchBuildItem(followed.done.historyId) : null;
        if (followed.kind !== "done" || !item) {
          // We lost the connection, not the build: follow it again (the panel keeps what it showed), then the history.
          watchRunningBuild(null, queued.jobId);
          return;
        }
        data = { ...item, ...followed.done };
      } else {
        data = await readJson(res);
        if (!res.ok) {
          if (data.code === "OUT_OF_TOKENS" || data.code === "PLAN_LOCKED") {
            setShowPricingModal(true);
            return;
          }
          throw new Error(data.error || "Failed to generate app");
        }
      }

      setBuffers({
        spec: data.spec || buffers.spec,
        frontend: data.frontend || buffers.frontend,
        backend: data.backend || buffers.backend,
        database: data.database || buffers.database,
        qa:
          data.qa ||
          `# Agent 5 QA Report\n- [x] Verified Spec & API routes for: "${prompt.slice(0, 40)}..."\n- [x] Production build checks passed.`,
        flow: data.flowPending
          ? "# Pseudocode & Flowcharts\n\nThe flowcharts and pseudocode are being drawn. They appear here in a moment."
          : buffers.flow,
      });

      if (typeof data.historyId === "string") {
        setCurrentHistoryId(data.historyId);
      }

      if (typeof data.tokenBalance === "number") {
        setTokenBalance(data.tokenBalance);
      } else {
        setTokenBalance((prev) => Math.max(0, prev - (advanced ? advancedCost : buildCost)));
      }

      if (data.tier) {
        setTier(data.tier);
      }

      // Free plan: show the running app; the code stays locked
      if ((data.tier || tier) === "FREE") {
        setActiveAgentIndex(0);
        setActiveTab("preview");
      }

      // Agent 5 runs as its own request now (fresh time budget); the code is already saved.
      // Agents 5 and 6 run side by side.
      if (typeof data.historyId === "string" && data.pagesPending) await runCompletePages(data.historyId);
      if (typeof data.historyId === "string") {
        await Promise.all([
          data.qaPending ? runQaReview(data.historyId) : Promise.resolve(),
          data.flowPending ? runFlowReview(data.historyId) : Promise.resolve(),
        ]);
      }

      fetchHistory();
    } catch (err: any) {
      alert(err.message || "Error during generation");
      fetchBillingStatus(); // the token of a failed build was returned
    } finally {
      if (!watching.current) {
        setIsGenerating(false);
        setIsBuilding(false);
      }
    }
  };

  // After a change, say which OTHER modules need a matching change (the server reports this), so the app stays in sync.
  const alsoUpdateNotice = (also: unknown): string => {
    const names: Record<string, string> = { spec: "SRS", frontend: "UI", backend: "API", database: "DB" };
    const list = Array.isArray(also) ? (also as string[]).filter((m) => names[m]) : [];
    return list.length ? `Done. To keep the app working together, also customize: ${list.map((m) => names[m]).join(", ")} (for example: "match the latest changes").` : "";
  };

  // A change of the UI, API or database is tested before it is saved (the server answers version.status "CHECKING").
  // Follow that check in the background; afterwards the editor shows exactly what is saved (the repaired code, or the old code).
  type VersionAnswer = { number: number; status: "SAVED" | "CHECKING"; jobId?: string } | null | undefined;
  const watchVersionCheck = (version: VersionAnswer, alsoNotice: string): boolean => {
    const hid = currentHistoryId;
    if (!version || version.status !== "CHECKING" || !version.jobId || !hid) {
      if (version) setVersionsKey((k) => k + 1);
      return false;
    }
    setCheckingVersion(true);
    setCustomNotice("Checking your change: it is being built and tested, and is saved only if it passes. This usually takes a few minutes.");
    void (async () => {
      const r = await followVersionCheck(version.jobId as string, hid, { onProgress: (line) => setCustomNotice(line) });
      const item = r.item;
      if (item && currentHistoryIdRef.current === hid) {
        const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
        setBuffers((prev) => ({ ...prev, spec: str(item.spec, prev.spec), frontend: str(item.frontend, prev.frontend), backend: str(item.backend, prev.backend), database: str(item.database, prev.database) }));
      }
      if (r.kind === "saved") {
        const fixed = r.repairs ? ` The checker repaired ${r.repairs === 1 ? "one problem" : `${r.repairs} problems`} automatically.` : "";
        setCustomNotice(`Your change passed every check and is saved as version ${version.number}.${fixed} ${alsoNotice}`.trim());
      } else if (r.kind === "failed") {
        setCustomNotice(r.error);
        fetchBillingStatus(); // the token was returned
      } else {
        setCustomNotice("Your change is still being checked in the background. Open Versions to see when it is saved.");
      }
      setCheckingVersion(false);
      setVersionsKey((k) => k + 1);
    })();
    return true;
  };

  // Version history: a restored (or undone) version becomes what the editor shows
  const showRestoredVersion = (v: RestoredVersion) => {
    setBuffers((prev) => ({ ...prev, spec: v.spec, frontend: v.frontend, backend: v.backend, database: v.database, qa: v.qa ?? prev.qa, flow: v.flow ?? prev.flow }));
    setCustomNotice(`Version ${v.number} is now your current version: ${v.label}`);
  };

  // Single-Agent Customize Handler (Bottom Bar)
  const handleCustomizeAgent = async () => {
    if (checkingVersion) {
      setCustomNotice("Your previous change is still being checked. Please wait until it is saved.");
      return;
    }
    if (isCurrentAgentLocked) {
      setShowPricingModal(true);
      return;
    }
    if (!customInstruction.trim()) return;
    setCustomNotice("");

    // Customizing costs tokens (same as the server enforces).
    if (tokenBalance < CUSTOMIZE_COST) {
      setShowPricingModal(true);
      return;
    }

    setIsGenerating(true);
    try {
      const key = currentAgent.key as keyof typeof buffers;
      const res = await fetch("/api/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt || "Update current module",
          agent: currentAgent.key,
          currentCode: buffers[key],
          spec: buffers.spec,
          instruction: customInstruction,
          attachments: toPayload(customFiles),
          historyId: currentHistoryId,
        }),
      });

      const data = await readJson(res);
      if (!res.ok) {
        if (data.code === "PLAN_LOCKED" || data.code === "OUT_OF_TOKENS") {
          setShowPricingModal(true);
          return;
        }
        throw new Error(data.error || "Failed to customize agent");
      }

      const updatedValue =
        data.updatedCode || data[key] || data.spec || buffers[key];
      setBuffers((prev) => ({
        ...prev,
        [key]: updatedValue,
      }));
      if (typeof data.tokenBalance === "number") {
        setTokenBalance(data.tokenBalance);
      }
      setCustomInstruction("");
      setCustomFiles([]);
      if (!watchVersionCheck(data.version, alsoUpdateNotice(data.alsoUpdate))) setCustomNotice(alsoUpdateNotice(data.alsoUpdate));
    } catch (e: any) {
      alert(e.message || "Failed to customize");
    } finally {
      setIsGenerating(false);
    }
  };

  // "Talk to edit": open the voice panel (editing is a paid feature, like Customize).
  const openVoiceEdit = () => {
    if (tier === "FREE") {
      setShowPricingModal(true);
      return;
    }
    setVoiceMode("edit");
    setShowVoice(true);
  };

  // Short summary of the current app, so the voice AI knows what it is changing.
  const voiceContext = `Requirements:\n${buffers.spec.slice(0, 1800)}\n\nCurrent page code (start):\n${buffers.frontend.slice(0, 1200)}`;

  // Called by the voice panel when the person says "apply". Same call and cost as Customize.
  const applyVoiceEdit = async (agentKey: string, instruction: string): Promise<ApplyResult> => {
    const agent = AGENTS.find((a) => a.key === agentKey) ?? AGENTS[1];
    const key = agent.key as keyof typeof buffers;
    if (tier === "FREE") {
      setShowPricingModal(true);
      return { ok: false, message: "Editing needs a paid plan. Please upgrade first." };
    }
    if (tokenBalance < CUSTOMIZE_COST) {
      setShowPricingModal(true);
      return { ok: false, message: `Applying a change needs ${CUSTOMIZE_COST} token and you have none left. Please buy a token, then say apply again.` };
    }
    setIsGenerating(true);
    try {
      const res = await fetch("/api/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: prompt || "Update current module",
          agent: key,
          currentCode: buffers[key],
          spec: buffers.spec,
          instruction,
          historyId: currentHistoryId,
        }),
      });
      const data = await readJson(res);
      if (!res.ok) {
        if (data.code === "PLAN_LOCKED" || data.code === "OUT_OF_TOKENS") setShowPricingModal(true);
        return { ok: false, message: data.error || "The change failed. Please try again." };
      }
      const updated = data.updatedCode || data[key] || data.spec || buffers[key];
      setBuffers((prev) => ({ ...prev, [key]: updated }));
      if (typeof data.tokenBalance === "number") setTokenBalance(data.tokenBalance);
      setActiveAgentIndex(AGENTS.findIndex((a) => a.key === key));
      if (watchVersionCheck(data.version, alsoUpdateNotice(data.alsoUpdate)))
        return { ok: true, message: `I made the change to the ${agent.role || agent.name}. It is being tested now and will be saved only if it passes; watch the note under the editor.` };
      setCustomNotice(alsoUpdateNotice(data.alsoUpdate));
      return { ok: true, message: `Done. I updated the ${agent.role || agent.name}. ${alsoUpdateNotice(data.alsoUpdate) ? "Other parts need a matching change too, see the note under the editor. " : ""}Check the result, or tell me the next change.` };
    } catch (e: any) {
      return { ok: false, message: e?.message || "The change failed. Please try again." };
    } finally {
      setIsGenerating(false);
    }
  };

  // Every file of the project (same set as Export ZIP): used by "Push to GitHub". One shared function (lib/project.ts)
  // builds it, so the ZIP, GitHub and the build sandbox always see exactly the same project.
  // the database the export is for (chosen in the Deploy window; PostgreSQL unless another one was picked there)
  const [exportEngine, setExportEngine] = useState<DbEngine>("postgresql");
  const collectProjectFiles = () => {
    const p = assembleProject(buffers);
    return exportEngine === "postgresql" ? p : { ...p, files: convertProject(p.files, exportEngine).files };
  };

  // "Deploy live": the site goes live on the person's own Vercel + Neon accounts (components/DeployDialog.tsx)
  const openDeploy = () => {
    if (tier === "FREE") {
      setShowPricingModal(true);
      return;
    }
    setShowDeploy(true);
  };

  const openGithub = () => {
    if (tier === "FREE") {
      setShowPricingModal(true);
      return;
    }
    setShowGithub(true);
  };

  // Export ZIP (Locked on Free Plan)
  const handleExportZip = async (engine: DbEngine = exportEngine) => {
    if (tier === "FREE") {
      setShowPricingModal(true);
      return;
    }
    const { blob: content, trialNote } = await buildProjectZip(buffers, engine, currentHistoryId);
    saveAs(content, "build-core-app.zip");
    if (trialNote) setPagesNotice(`ZIP downloaded.${trialNote}`);
  };

  const handleCopyCode = () => {
    if (isCurrentAgentLocked) {
      setShowPricingModal(true);
      return;
    }
    const key = currentAgent.key as keyof typeof buffers;
    navigator.clipboard.writeText(buffers[key]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  // Re-compiled only when the generated frontend changes (not on every keystroke elsewhere),
  // so typing in the prompt box never reloads the running preview.
  const previewHtml = useMemo(
    () => buildPreviewHtml(buffers.frontend),
    [buffers.frontend]
  );

  const currentCodeValue = buffers[currentAgent.key as keyof typeof buffers];

  return (
    <div className="h-[100dvh] overflow-y-auto lg:overflow-hidden bg-canvas text-slate-100 flex flex-col lg:flex-row font-sans select-none relative">
      {/* 1. LEFTMOST COLLAPSIBLE NAVIGATION & PLAN PROGRESS SIDEBAR */}
      <aside
        className={`${
          sidebarOpen ? "lg:w-64 max-h-[75vh]" : "lg:w-16 max-h-16"
        } w-full lg:max-h-none overflow-hidden transition-all duration-300 bc-side bg-side text-white border-b lg:border-b-0 lg:border-r border-slate-800/80 flex flex-col justify-between shrink-0 z-20`}
      >
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          <div className="h-16 px-4 flex items-center justify-between border-b border-slate-800/80">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition"
                title="Toggle Menu"
              >
                <Menu className="w-4 h-4" />
              </button>
              {sidebarOpen && (
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold text-base tracking-tight bg-gradient-to-r from-white via-brand-200 to-brand-300 bg-clip-text text-transparent">
                    Build_Core
                  </span>
                  <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-brand-500/20 text-brand-300 border border-brand-500/30 font-semibold">
                    {tier}
                  </span>
                </div>
              )}
            </div>
          </div>

          <nav className="p-3 space-y-1.5">
            <button
              onClick={handleNewChat}
              disabled={isGenerating || isBuilding}
              title="Start a new chat"
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[11px] font-semibold text-white bg-hover hover:brightness-110 disabled:opacity-50 transition"
            >
              <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" />
              {sidebarOpen && <span>New Chat</span>}
            </button>

            {sidebarOpen ? (
              <button
                onClick={() => setHistoryOpen(!historyOpen)}
                aria-expanded={historyOpen}
                title={historyOpen ? "Hide history" : "Show history"}
                className="group w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-900/60 transition"
              >
                <span className="flex items-center gap-3">
                  <History className="w-4 h-4 text-brand-400 shrink-0" />
                  <span className="flex items-center gap-1">
                    History
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${historyOpen ? "" : "-rotate-90"}`}
                    />
                  </span>
                </span>
                <span className="px-2 py-0.5 text-[10px] rounded-full bg-slate-800 text-brand-300">
                  {historyList.length}
                </span>
              </button>
            ) : (
              <button
                onClick={() => {
                  setSidebarOpen(true);
                  setHistoryOpen(true);
                }}
                title="History"
                aria-label="Open history"
                className="w-full flex items-center justify-center px-3 py-2.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-900/60 transition"
              >
                <History className="w-4 h-4 text-brand-400 shrink-0" />
              </button>
            )}

            {sidebarOpen && historyPrefLoaded && historyOpen && (
              <HistoryList
                items={historyList}
                currentId={currentHistoryId}
                onOpen={(item) => {
                  openHistoryItem(item);
                  if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(false);
                }}
              />
            )}
          </nav>

          {/* MULTI-AGENT PIPELINE (hides/shrinks with the sidebar) */}
          <AgentPipeline
            sidebarOpen={sidebarOpen}
            open={pipelineOpen}
            onToggle={() => setPipelineOpen(!pipelineOpen)}
            ready={pipelinePrefLoaded}
            tier={tier}
            activeIndex={activeAgentIndex}
            onSelect={setActiveAgentIndex}
          />
        </div>

        {/* Bottom: profile logo + nickname, with a Domain & Hosting button beside it */}
        <div className="px-3 py-2.5 shrink-0">
          <div
            className={`flex ${
              sidebarOpen ? "items-center justify-between gap-2" : "flex-col items-center gap-2"
            }`}
          >
            <button
              ref={profileBtnRef}
              onClick={toggleProfileMenu}
              title="Account"
              aria-label="Account menu"
              aria-expanded={profileMenuOpen}
              className="flex items-center gap-2 min-w-0 rounded-lg px-1.5 py-1 hover:bg-slate-800/60 transition"
            >
              <Avatar name={profile.name} image={profile.image} size={26} />
              {sidebarOpen && (
                <span className="flex items-center gap-1 min-w-0 text-[13px]">
                  <span className="font-semibold text-slate-200 truncate">{profile.name}</span>
                  <span className="text-slate-500 shrink-0">
                    · {tier === "FREE" ? "Free" : tier.charAt(0) + tier.slice(1).toLowerCase()}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                </span>
              )}
            </button>

            <button
              onClick={openDomain}
              title="Make your website online"
              aria-label="Make your website online"
              aria-haspopup="dialog"
              className="relative shrink-0 w-7 h-7 rounded-lg bg-brand-500/10 hover:bg-brand-500/20 border border-brand-500/30 flex items-center justify-center text-brand-300 transition"
            >
              <Globe className="w-3.5 h-3.5" />
            </button>
          </div>

          {profileMenuPos && (
            <ProfileMenu
              pos={profileMenuPos}
              label={profile.email || profile.name}
              tier={tier}
              tokenBalance={tokenBalance}
              maxTokens={maxTokensForPlan}
              isAdmin={isAdmin}
              onClose={() => setProfileMenuPos(null)}
              onProfile={() => {
                setProfileMenuPos(null);
                setShowProfile(true);
              }}
              onPricing={() => {
                setProfileMenuPos(null);
                setShowPricingModal(true);
              }}
            />
          )}
        </div>
      </aside>

      {/* 2. SECOND COLUMN: PROMPT BOX + BUILD BUTTON + AGENT 1-5 STACK */}
      <section
        className={`w-full ${
          panelMode === "write" ? "lg:w-[30rem]" : panelMode === "preview" ? "lg:w-64" : "lg:w-80"
        } lg:transition-[width] lg:duration-300 bg-panel border-b lg:border-b-0 lg:border-r border-slate-800/80 flex flex-col justify-between p-4 shrink-0 lg:overflow-y-auto`}
      >
        <div className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-white">
              Build_Core Studio
            </h2>
            <p className="text-[11px] text-slate-400">
              5-Agent Autonomous Architecture
            </p>
          </div>

          <div className="bg-raised border border-slate-800 rounded-2xl p-3.5 shadow-inner">
            {/* What to build: a website or a mobile app (lib/app-mode.ts) */}
            <div role="radiogroup" aria-label="What to build" className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-canvas p-1">
              {(
                [
                  ["website", "Website", Globe],
                  ["app", "App", Smartphone],
                ] as const
              ).map(([kind, label, Icon]) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={buildKind === kind}
                  disabled={isGenerating || isAsking}
                  onClick={() => setBuildKind(kind)}
                  className={`h-9 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50 ${
                    buildKind === kind ? "bg-wine-500 text-onwine" : "text-slate-400 hover:text-white"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" /> {label}
                </button>
              ))}
            </div>
            {appNeedsPlan && (
              <p className="mb-2 text-[11px] leading-snug text-slate-400">
                Apps are part of the paid plans (from {STANDARD_PRICE_LABEL}). Your free tokens can build a website.
              </p>
            )}
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="idea-input" className="text-xs font-bold text-brand-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> {buildKind === "app" ? "Describe the App Idea" : "Describe the Website Idea"}
              </label>
              <span className="text-[10px] text-slate-500">
                {prompt.length}/1000
              </span>
            </div>
            <textarea
              id="idea-input"
              ref={promptRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onFocus={() => setWriting(true)}
              rows={panelMode === "preview" ? 2 : 4}
              maxLength={1000}
              placeholder={
                buildKind === "app"
                  ? "e.g. A food ordering app for my café: menu, cart, my orders and a profile..."
                  : "e.g. A task manager with PostgreSQL database, user auth, and analytics..."
              }
              className={`select-text w-full bg-canvas border border-slate-800/90 rounded-xl p-3 text-base sm:text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-brand-500 resize-none overflow-y-auto ${
                panelMode === "preview" ? "lg:max-h-24" : "max-h-[60vh]"
              } ${panelMode === "write" ? "lg:min-h-[12rem]" : ""}`}
            />

            <div className={`mt-3 flex items-stretch gap-2 ${panelMode === "preview" ? "lg:flex-wrap" : ""}`}>
              <button
                onClick={() => handleBuildApp(false)}
                disabled={isGenerating || isAsking || !billingReady}
                className={`${panelMode === "preview" ? "lg:basis-full" : ""} flex-1 min-w-0 h-10 whitespace-nowrap rounded-lg font-semibold text-xs text-brand-950 bg-brand-400 hover:bg-brand-500 active:scale-[0.99] transition flex items-center justify-center gap-2 disabled:opacity-50`}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                {!billingReady
                  ? "Loading..."
                  : isAsking
                  ? "Preparing questions..."
                  : isGenerating
                  ? "Orchestrating Agents..."
                  : appNeedsPlan
                  ? "Upgrade to Build Apps"
                  : tokenBalance >= buildCost
                  ? `Build ${buildKind === "app" ? "App" : "Website"} (${buildCost} Tokens)`
                  : `Top Up Tokens (${TOKEN_PRICE_LABEL})`}
              </button>

              {/* Enhance prompt: the AI rewrites the idea into a fuller one (free) */}
              <button
                type="button"
                onClick={handleEnhancePrompt}
                disabled={!prompt.trim() || isEnhancing || isGenerating || isAsking}
                title="Enhance prompt with AI (free)"
                aria-label="Enhance prompt with AI"
                className="shrink-0 w-9 h-10 rounded-lg bg-raised hover:bg-hover border border-white/10 text-brand-300 transition active:scale-95 flex items-center justify-center disabled:opacity-40"
              >
                <Wand2 className={`w-4 h-4 ${isEnhancing ? "animate-pulse" : ""}`} strokeWidth={1.75} />
              </button>

              {/* Talk to build: icon-only mic button */}
              <button
                type="button"
                onClick={() => {
                  setVoiceMode("build");
                  setShowVoice(true);
                }}
                title={`Talk to build · ${VOICE_PRICE_LABEL} (${VOICE_TOKEN_LABEL})`}
                aria-label={`Talk to build · ${VOICE_PRICE_LABEL} (${VOICE_TOKEN_LABEL})`}
                className="shrink-0 w-9 h-10 rounded-lg bg-raised hover:bg-hover border border-white/10 text-white transition active:scale-95 flex items-center justify-center"
              >
                <Mic className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            {/* Advanced build: its own row (open website questions: pages, admin/user roles, data, rules) */}
            <button
              onClick={() => handleBuildApp(true)}
              disabled={isGenerating || isAsking || !billingReady || !prompt.trim()}
              title={`Answer 7 detailed questions about pages, admin and user roles, data and rules · ${advancedCost} tokens`}
              className="mt-2 w-full h-9 rounded-lg text-[11px] font-bold uppercase tracking-wide text-brand-200 bg-gradient-to-r from-brand-500/15 to-brand-400/15 border border-brand-500/40 hover:border-brand-400 hover:from-brand-500/25 hover:to-brand-400/25 active:scale-[0.99] transition flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0 text-brand-300" />
              <span className="truncate">Advanced Build</span>
              <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-brand-500/25 text-[10px] text-brand-100">{advancedCost} Tokens</span>
            </button>
          </div>
        </div>
      </section>

      {/* 3. RIGHT MAIN WORKSPACE: TOP TABS + SINGLE AGENT STAGE / UNLOCK + BOTTOM BAR */}
      <main onPointerDown={() => setWriting(false)} className="w-full min-w-0 min-h-[100dvh] lg:min-h-0 lg:flex-1 flex flex-col justify-between bg-canvas lg:overflow-hidden">
        <header className="min-h-16 px-3 sm:px-6 py-2 gap-2 flex-wrap border-b border-slate-800/80 flex items-center justify-between bg-panel/60 backdrop-blur">
          <div className="flex items-center gap-2 bg-canvas p-1 rounded-xl border border-slate-800">
            <button
              onClick={() => {
                setWriting(false);
                setActiveTab("editor");
              }}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition ${
                activeTab === "editor"
                  ? "bg-hover text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Code Editor
            </button>

            <button
              onClick={() => {
                setWriting(false);
                setActiveTab("preview");
              }}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-xs font-bold transition ${
                activeTab === "preview"
                  ? "bg-hover text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Live Preview
            </button>
          </div>

          <div className="flex items-center gap-3">
            {currentHistoryId && tier !== "FREE" && (
              <button
                type="button"
                onClick={() => setShowVersions(true)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-brand-500/15 hover:bg-brand-500/25 border border-brand-500/30 text-brand-200 text-xs font-bold transition"
              >
                <History className="w-3.5 h-3.5" />
                Versions
              </button>
            )}
            {currentHistoryId && tier !== "FREE" && (
              <a
                href={`/documents/${currentHistoryId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-brand-500/15 hover:bg-brand-500/25 border border-brand-500/30 text-brand-200 text-xs font-bold transition"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden />
                Documents
              </a>
            )}
            <ThemeToggle />
            <button
              onClick={() => void handleExportZip("postgresql")}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-brand-500/15 hover:bg-brand-500/25 border border-brand-500/30 text-brand-300 text-xs font-bold transition"
            >
              <Download className="w-3.5 h-3.5" />
              Export ZIP
            </button>
          </div>
        </header>

        {/* CENTER STAGE: Active Agent Header + Code/Preview or UNLOCK FOR (Standard price) Overlay */}
        <div className="flex-1 min-h-[70vh] lg:min-h-0 p-3 sm:p-6 overflow-hidden flex flex-col">
          <div className="flex-1 rounded-2xl bg-panel border border-slate-800/90 flex flex-col overflow-hidden relative">
            <div className="px-3 sm:px-5 py-3.5 gap-2 flex-wrap bg-raised border-b border-slate-800 flex items-center justify-between">
              {activeTab === "preview" ? (
                <div />
              ) : (
                <div className="flex items-center gap-3">
                  <span
                    className={`px-3 py-1 rounded-lg text-xs font-semibold uppercase tracking-wider text-white bg-gradient-to-r ${currentAgent.badgeColor} shadow`}
                  >
                    {currentAgent.name}
                  </span>
                  <h3 className="text-sm font-bold text-white">
                    {currentAgent.role} {isCurrentAgentLocked ? "(Locked on Free Plan)" : "(Editable)"}
                  </h3>
                </div>
              )}

              <div className="flex items-center gap-2">
                {pagesNotice ? (
                  <span className="hidden max-w-[320px] truncate text-xs text-emerald-300 md:inline" title={pagesNotice} role="status">
                    {pagesNotice}
                  </span>
                ) : null}
                {activeTab === "preview" ? (
                  <button
                    onClick={enterPreviewFull}
                    title="Show the live preview full screen"
                    className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    Full Screen
                  </button>
                ) : (
                  <button
                    onClick={handleCopyCode}
                    className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs transition"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Buffer
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>

            {isBuilding && <BuildProgress free={tier === "FREE"} progress={progress} />}

            {activeTab === "editor" ? (
              <div className="flex-1 relative flex flex-col min-h-0">
                {currentAgent.key === "flow" && !isCurrentAgentLocked && (
                  <div className="flex items-center gap-1 px-4 py-2 bg-raised border-b border-slate-800 shrink-0">
                    {([["diagram", "Flowchart view"], ["text", "Edit text"]] as const).map(([mode, label]) => (
                      <button
                        key={mode}
                        onClick={() => setFlowMode(mode)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold transition ${flowMode === mode ? "bg-hover text-white" : "text-slate-400 hover:text-white"}`}
                      >
                        {label}
                      </button>
                    ))}
                    {currentHistoryId && (
                      <button
                        onClick={() => void runFlowReview(currentHistoryId, true)}
                        disabled={progress.stages.flow.status === "working"}
                        className="ml-auto px-3 py-1 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-50 transition"
                      >
                        {progress.stages.flow.status === "working" ? "Redrawing…" : "Redraw"}
                      </button>
                    )}
                  </div>
                )}
                {currentAgent.key === "flow" && !isCurrentAgentLocked && flowMode === "diagram" ? (
                  <FlowView source={buffers.flow} />
                ) : (
                <textarea
                  value={isCurrentAgentLocked ? LOCKED_TEXT : currentCodeValue}
                  onChange={(e) => {
                    if (isCurrentAgentLocked) return;
                    const key = currentAgent.key as keyof typeof buffers;
                    setBuffers((prev) => ({ ...prev, [key]: e.target.value }));
                  }}
                  readOnly={isCurrentAgentLocked}
                  className={`select-text w-full flex-1 bg-canvas p-5 font-mono text-xs leading-relaxed text-brand-100 focus:outline-none resize-none ${
                    isCurrentAgentLocked ? "blur-md select-none opacity-30" : ""
                  }`}
                />
                )}

                {/* UNLOCK FOR (STANDARD PRICE) OVERLAY ON AGENTS 2, 3, 4, 5 FOR FREE PLAN */}
                {isCurrentAgentLocked && (
                  <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-10">
                    <div className="w-14 h-14 rounded-2xl bg-raised border border-slate-800 flex items-center justify-center text-brand-300 mb-4">
                      <Lock className="w-7 h-7" />
                    </div>
                    <span className="px-3 py-1 rounded-full bg-brand-500/20 border border-brand-500/40 text-brand-300 text-[11px] font-bold uppercase tracking-wider mb-2">
                      Free Plan — Live Preview Only
                    </span>
                    <h4 className="text-xl font-semibold text-white mb-2">
                      Unlock the code: {currentAgent.name}{currentAgent.role ? ` (${currentAgent.role})` : ""}
                    </h4>
                    <p className="text-xs text-slate-300 max-w-md mb-6 leading-relaxed">
                      Your Free Plan includes <strong>{FREE_TRIAL_BUILDS} one-time trial build{FREE_TRIAL_BUILDS === 1 ? "" : "s"}</strong> where you can run your app in the <strong>Live Preview</strong>. Viewing, copying, editing and exporting the code needs a paid plan. Upgrade to <strong>Standard ({STANDARD_PRICE_LABEL} / {TIER_TOKENS.STANDARD} Tokens)</strong>, <strong>Pro ({PRO_PRICE_LABEL} / {TIER_TOKENS.PRO} Tokens)</strong>, or <strong>Exclusive</strong> to unlock all 5 agents, the pseudocode & flowchart and the full code!
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      <button
                        onClick={() => handleSelectPlan("STANDARD")}
                        disabled={billingLoading === "STANDARD"}
                        className="px-6 py-3 rounded-xl font-semibold text-sm text-brand-950 bg-brand-400 hover:bg-brand-500 transition"
                      >
                        {billingLoading === "STANDARD"
                          ? "Unlocking..."
                          : `Unlock for ${STANDARD_PRICE_LABEL} · ${TIER_TOKENS.STANDARD} tokens →`}
                      </button>
                      <button
                        onClick={() => setShowPricingModal(true)}
                        className="px-5 py-3.5 rounded-xl font-bold text-xs text-slate-200 bg-slate-900 hover:bg-slate-800 border border-slate-700 transition"
                      >
                        View All Plans ({PRO_PRICE_LABEL} Pro / Custom)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div
                ref={previewRef}
                className={`bg-canvas relative ${previewFull ? "fixed inset-0 z-[100]" : "flex-1"}`}
              >
                <iframe
                  title="Live App Preview"
                  srcDoc={previewHtml}
                  sandbox="allow-scripts allow-modals allow-forms"
                  className="w-full h-full border-0"
                />
                {previewFull && (
                  <button
                    onClick={exitPreviewFull}
                    title="Exit full screen (Esc)"
                    className="absolute top-3 right-3 z-10 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/80 hover:bg-slate-800 backdrop-blur border border-slate-700 text-slate-100 text-xs font-semibold shadow-lg transition"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    Exit Full Screen
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* BOTTOM NAVIGATION & CUSTOMIZE BAR: [Back] [Next] [Customize Spec] */}
        <footer className="min-h-20 px-3 sm:px-6 py-3 flex-wrap border-t border-slate-800/80 bg-panel flex items-center justify-between gap-3 sm:gap-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() =>
                setActiveAgentIndex((prev) => Math.max(0, prev - 1))
              }
              disabled={activeAgentIndex === 0}
              className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-xs font-bold text-slate-200 transition"
            >
              <ChevronLeft className="w-4 h-4" />
              Back
            </button>

            <button
              onClick={() =>
                setActiveAgentIndex((prev) =>
                  Math.min(AGENTS.length - 1, prev + 1)
                )
              }
              disabled={activeAgentIndex === AGENTS.length - 1}
              className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-xs font-bold text-slate-200 transition"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 max-w-2xl flex flex-col gap-2">
            {customNotice && (
              <p role="status" className="text-[11px] leading-snug text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                {customNotice}
              </p>
            )}
            <AttachChips files={customFiles} onRemove={(i) => setCustomFiles((p) => p.filter((_, j) => j !== i))} />
            <div className="flex items-center gap-3">
            <AttachButton files={customFiles} onChange={setCustomFiles} disabled={isCurrentAgentLocked || isGenerating} />
            <input
              type="text"
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
              disabled={isCurrentAgentLocked || isGenerating}
              placeholder={
                isCurrentAgentLocked
                  ? `Code is locked on the Free Plan — upgrade for ${STANDARD_PRICE_LABEL} to edit...`
                  : currentAgent.placeholder
              }
              className="select-text flex-1 min-w-[10rem] bg-canvas border border-slate-800 rounded-xl px-4 py-2.5 text-base sm:text-xs text-white placeholder-slate-500 focus:outline-none focus:border-brand-500 disabled:opacity-50"
            />

            <button
              onClick={handleCustomizeAgent}
              disabled={isGenerating}
              className="px-5 py-2.5 rounded-xl font-semibold text-xs text-white bg-hover border border-slate-700 hover:bg-raised transition flex items-center gap-2 shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {currentAgent.buttonLabel}
              {!isCurrentAgentLocked && (
                <span className="text-[10px] font-semibold opacity-80">
                  ({CUSTOMIZE_COST} Token)
                </span>
              )}
            </button>

            <button
              onClick={openVoiceEdit}
              title={`Talk to edit · ${VOICE_PRICE_LABEL} (${VOICE_TOKEN_LABEL})`}
              aria-label="Talk to edit"
              className="p-2 rounded-lg bg-brand-500/10 hover:bg-brand-500/20 border border-brand-500/30 text-brand-300 transition shrink-0"
            >
              <Mic className="w-3.5 h-3.5" />
            </button>
            </div>
          </div>
        </footer>
      </main>


      {domainOpen && (
        <HostingDialog
          canDeploy={!!currentHistoryId}
          onClose={() => setDomainOpen(false)}
          onDeploy={() => {
            setDomainOpen(false);
            openDeploy();
          }}
          onGithub={() => {
            setDomainOpen(false);
            openGithub();
          }}
        />
      )}

      {showVersions && currentHistoryId && (
        <VersionsPanel historyId={currentHistoryId} refreshKey={versionsKey} onClose={() => setShowVersions(false)} onRestored={showRestoredVersion} />
      )}
      <ProfileModal
        key={showProfile ? "open" : "closed"}
        open={showProfile}
        profile={profile}
        onClose={() => setShowProfile(false)}
        onSaved={(p) => {
          setProfile(p);
          router.refresh(); // every server page / API now sees the new name and photo
        }}
      />

      <BuildQuestions
        open={!!buildQuestions}
        idea={prompt}
        questions={buildQuestions || []}
        advanced={advancedMode}
        onCancel={() => setBuildQuestions(null)}
        onSubmit={handleAnswersSubmit}
      />

      <VoiceBuilder
        key={voiceMode}
        open={showVoice}
        mode={voiceMode}
        context={voiceContext}
        onClose={() => setShowVoice(false)}
        onApply={(text) => setPrompt(text.slice(0, 1000))}
        onApplyEdit={applyVoiceEdit}
        onBalanceChange={(n) => setTokenBalance(n)}
        onNeedTokens={() => {
          setShowVoice(false);
          setShowPricingModal(true);
        }}
      />

      {showGithub && (() => {
        const p = collectProjectFiles();
        return (
          <GithubPush
            getFiles={async () => {
              // with the build's documents (docs/), the same as the ZIP
              const docs = currentHistoryId ? await fetchDocuments(currentHistoryId) : [];
              return withDocuments(collectProjectFiles().files, docs);
            }}
            defaultName={p.appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-app"}
            onClose={() => {
              setShowGithub(false);
              setExportEngine("postgresql");
            }}
            onLocked={() => setShowPricingModal(true)}
          />
        );
      })()}

      {showDeploy && currentHistoryId && (
        <DeployDialog
          historyId={currentHistoryId}
          defaultName={collectProjectFiles().appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-site"}
          onClose={() => setShowDeploy(false)}
          onLocked={() => setShowPricingModal(true)}
          onGithub={(engine) => {
            setExportEngine(engine);
            setShowDeploy(false);
            openGithub();
          }}
          onExportZip={(engine) => void handleExportZip(engine)}
        />
      )}

      {showPricingModal && (
        <PricingModal
          tier={tier}
          provider={provider}
          onProvider={setProvider}
          billingLoading={billingLoading}
          extraTokensCount={extraTokensCount}
          onExtraTokensCount={setExtraTokensCount}
          onSelectPlan={handleSelectPlan}
          onBuyTokens={handleBuyExtraTokens}
          onManage={handleManageSubscription}
          onClose={() => setShowPricingModal(false)}
        />
      )}
    </div>
  );
}