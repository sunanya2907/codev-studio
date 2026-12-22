// The project's documents (Phase 4b), built by code from its files and its build check: docs/SRS.md, docs/DIAGRAMS.md,
// docs/TEST_REPORT.md, docs/SECURITY_REPORT.md, docs/COMPLIANCE.md (Phase 4c) and docs/README.md. They go into the ZIP, the GitHub push and every deploy, and the
// studio shows them on /documents/<build>. Pure (no database, no network).
import type { VerificationRecord } from "@/lib/build/job-runner";
import type { GenFile } from "@/lib/files";
import { assembleProject, type ProjectParts } from "@/lib/project";
import { diagramsMarkdown } from "@/lib/docs/diagrams";
import { inventory } from "@/lib/docs/inventory";
import { table } from "@/lib/docs/md";
import { securityReportMarkdown, testReportMarkdown } from "@/lib/docs/reports";
import { srsMarkdown, verdictLine } from "@/lib/docs/srs";
import { complianceMarkdown } from "@/lib/docs/compliance";

export const DOC_FILES = ["docs/README.md", "docs/SRS.md", "docs/DIAGRAMS.md", "docs/TEST_REPORT.md", "docs/SECURITY_REPORT.md", "docs/COMPLIANCE.md"] as const;

/** The saved verification text (JSON), without screenshots; null when missing or broken. */
export function parseVerification(raw: string | null | undefined): VerificationRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as VerificationRecord;
    if (!v || typeof v !== "object" || typeof v.status !== "string") return null;
    delete v.browserShots;
    return v;
  } catch {
    return null;
  }
}

export function projectDocs(o: { buildId: string; appName: string; idea: string; spec: string; files: GenFile[]; verification: VerificationRecord | null }): GenFile[] {
  const inv = inventory(o.files);
  const v = o.verification;
  const readme = [
    `# Documents: ${o.appName}`,
    "",
    verdictLine(v),
    "",
    "Made by Build_Core from the code and from the results of its build check, so they describe what was really built and tested.",
    "",
    table(["Document", "What is in it"], [
      ["[SRS.md](SRS.md)", `Requirements: ${inv.pages.length} pages, ${inv.apis.length} endpoints, ${inv.models.length} tables, quality requirements and the traceability table`],
      ["[DIAGRAMS.md](DIAGRAMS.md)", "Site map, data model, API map, tested user journeys"],
      ["[TEST_REPORT.md](TEST_REPORT.md)", "Every build step, journey and browser check with its result, repair rounds, what was not tested"],
      ["[SECURITY_REPORT.md](SECURITY_REPORT.md)", "Attack probes with evidence, dependency audit, secrets scan, protections in the code"],
      ["[COMPLIANCE.md](COMPLIANCE.md)", "The legal checklist of this kind of business (privacy, children, health, selling online, food, location), checked against the code"],
    ]),
    "",
    "These documents describe the build as it was checked. If you change the code yourself, they no longer prove it: run the checks again (`npm run test:journeys`, `npm audit`).",
    "",
  ].join("\n");
  return [
    { path: "docs/README.md", content: readme },
    { path: "docs/SRS.md", content: srsMarkdown({ appName: o.appName, idea: o.idea, spec: o.spec, inv, verification: v, buildId: o.buildId }) },
    { path: "docs/DIAGRAMS.md", content: diagramsMarkdown(o.appName, inv, v?.journeys) },
    { path: "docs/TEST_REPORT.md", content: testReportMarkdown({ appName: o.appName, buildId: o.buildId, verification: v, files: o.files }) },
    { path: "docs/SECURITY_REPORT.md", content: securityReportMarkdown({ appName: o.appName, buildId: o.buildId, verification: v, files: o.files, inv }) },
    { path: "docs/COMPLIANCE.md", content: complianceMarkdown({ appName: o.appName, buildId: o.buildId, idea: o.idea, files: o.files, inv, verification: v }) },
  ];
}

export type SavedBuild = ProjectParts & { id: string; prompt: string; verification: string | null };

/** The documents of a saved build (its current code and its last check). */
export function documentsOfBuild(row: SavedBuild): GenFile[] {
  const project = assembleProject({ spec: row.spec, qa: row.qa, flow: row.flow ?? "", frontend: row.frontend, backend: row.backend, database: row.database });
  return projectDocs({ buildId: row.id, appName: project.appName, idea: row.prompt, spec: row.spec, files: project.files, verification: parseVerification(row.verification) });
}

export { withDocuments } from "@/lib/docs/merge";
