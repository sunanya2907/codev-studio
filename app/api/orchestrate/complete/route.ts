import { NextResponse } from "next/server";
import { enterCostScope } from "@/lib/cost-scope";
import { readJsonBody } from "@/lib/body-limit";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reportError } from "@/lib/debug-agent";
import { AiUnavailableError, generateText } from "@/lib/ai";
import { completePagesPrompt } from "@/lib/agents";
import { contractSections } from "@/lib/contract";
import { parseFiles } from "@/lib/files";
import { dropCutFile } from "@/lib/build/truncation";
import { validateFrontend } from "@/lib/validate";
import { applyQualityFrontend, isCommerceText, mergeCompletion, missingPages, type MissingPage } from "@/lib/quality";
import { applyBlockFiles, blocksFor } from "@/lib/blocks";
import { applyDesign, designFor } from "@/lib/design";
import { applyAppMode, isAppFrontend } from "@/lib/app-mode";
import { industryPages, pickIndustry, withIndustryBlocks } from "@/lib/industries";
import { applyIndiaFiles, hasIndiaPack } from "@/lib/india-pack";

// Completeness pass: after a build is saved, every page that the contract promises (and the standard pages) must exist.
// Missing pages are written in small batches in parallel, up to 3 rounds. Own request = own time budget. No token cost.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

const BATCH = 4;
const ROUNDS = 3;

const strip = (t: string) =>
  (t.match(/```/g) || []).length === 2 && t.startsWith("```") ? t.replace(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/, "").replace(/\r?\n?```$/, "").trim() : t;

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
    const userId = session.user.id;

    let body: { historyId?: unknown };
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    const historyId = typeof body.historyId === "string" ? body.historyId : "";
    if (!historyId) return NextResponse.json({ error: "Missing build id." }, { status: 400 });
    enterCostScope({ historyId }); // the AI calls below count toward this build's cost (only if the person owns it: checked next)

    const row = await db.generationHistory.findFirst({
      where: { id: historyId, userId }, // ownership check
      select: { id: true, prompt: true, spec: true, frontend: true, status: true },
    });
    if (!row) return NextResponse.json({ error: "Build not found." }, { status: 404 });
    if (row.status !== "DONE") return NextResponse.json({ error: "This build is not finished." }, { status: 409 });

    const contract = contractSections(row.spec) || row.spec;
    const commerce = isCommerceText(row.prompt) || isCommerceText(contract);
    const industry = pickIndustry(row.prompt);
    const blocks = withIndustryBlocks(blocksFor({ idea: row.prompt, shop: commerce, code: [row.frontend] }), industry, row.prompt);
    const pagesOfIndustry = industryPages(industry, contract);
    const design = designFor(row.frontend, row.prompt);
    const india = hasIndiaPack(row.frontend); // made with the India pack: the new pages follow its rules and its files stay
    const deadline = Date.now() + (maxDuration - 25) * 1000;
    let frontend = row.frontend;
    const app = isAppFrontend(row.frontend); // an App build: app screens, and the new pages join the tab bar (lib/app-mode.ts)
    let missing = missingPages(contract, frontend, commerce, pagesOfIndustry);
    const startCount = missing.length;
    const sharedNames = /(^|\/)(components\/(Navbar|Footer)\.tsx|components\/admin\/AdminShell\.tsx|lib\/api\.ts|lib\/types[A-Za-z-]*\.ts)$/;

    for (let round = 0; round < ROUNDS && missing.length && deadline - Date.now() > 70_000; round++) {
      const files = parseFiles(frontend, "app/page.tsx");
      const shared = files.filter((f) => sharedNames.test(f.path)).map((f) => `=== FILE: ${f.path} ===\n${f.content.slice(0, 6000)}`).join("\n\n");
      const paths = files.map((f) => f.path);
      const batches: MissingPage[][] = [];
      for (let i = 0; i < missing.length; i += BATCH) batches.push(missing.slice(i, i + BATCH));

      const results = await Promise.allSettled(
        batches.map((b) =>
          generateText(completePagesPrompt(contract, b, paths, shared, { blocks, theme: design.theme, industry, india, app }), {
            deadline,
            attemptTimeoutMs: 170_000,
            thinkingBudget: 1024,
            maxOutputTokens: 24000,
            meta: { userId, purpose: "complete-pages" },
          }).then((r) => {
            // a cut-off answer: keep only its complete pages; the cut one stays "missing" and the next round asks for it again
            const text = strip(r.text.trim());
            if (!r.truncated) return { b, text };
            const cut = dropCutFile(text);
            console.log("ANSWER CUT", JSON.stringify({ agent: "complete-pages", dropped: cut.dropped }));
            return { b, text: cut.text };
          })
        )
      );
      let merged = frontend;
      for (const r of results) {
        if (r.status === "rejected") {
          console.error("COMPLETE PAGES BATCH FAILED:", r.reason instanceof AiUnavailableError ? r.reason.reason : r.reason);
          continue;
        }
        const next = mergeCompletion(merged, r.value.text, r.value.b);
        if (validateFrontend(next).length <= validateFrontend(merged).length) merged = next;
      }
      const withBlocks = applyBlockFiles(applyQualityFrontend(merged, commerce), "frontend", blocks);
      frontend = applyDesign(india ? applyIndiaFiles(withBlocks, "frontend") : withBlocks, design);
      if (app) frontend = applyAppMode(frontend);
      const after = missingPages(contract, frontend, commerce, pagesOfIndustry);
      const progressed = after.length < missing.length;
      missing = after;
      if (!progressed) break;
    }

    if (frontend !== row.frontend) {
      await db.generationHistory.updateMany({ where: { id: row.id, userId, frontend: row.frontend }, data: { frontend } });
    }
    return NextResponse.json({ frontend, added: startCount - missing.length, missing: missing.map((m) => m.route) });
  } catch (error) {
    console.error("COMPLETE PAGES ROUTE ERROR:", error);
    void reportError(error, { source: "server", route: "/api/orchestrate/complete", method: "POST" });
    return NextResponse.json({ error: "Could not complete the pages." }, { status: 500 });
  }
}
