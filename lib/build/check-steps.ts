// The check's steps as a person sees them: the runner's step names (sandbox/runner.mjs, plus the verify loop's own pre-checks)
// grouped into a few plain stages. No imports: the worker uses it for its STAGE log lines (lib/build/stage-log.ts) and the
// browser for the progress panel (lib/build-progress.ts).

export type CheckGroup = {
  key: string;
  /** Name in the panel and the activity list ("Compiling done (2m 05s)"). */
  label: string;
  /** For "Still working on <short>, this step can take a while." */
  short: string;
  /** The "what is happening now" line while it runs. */
  working: string;
  /** The runner's step names that belong to it, in their order. */
  steps: string[];
  /** Share of the check in the progress bar (0 = a pre-check that is only shown when it ran). */
  weight: number;
};

export const CHECK_GROUPS: CheckGroup[] = [
  { key: "secrets", label: "Key scan", short: "the key scan", working: "Looking for passwords and keys written into the code", steps: ["secrets"], weight: 0 },
  { key: "accessibility", label: "Accessibility basics", short: "the accessibility check", working: "Checking labels, picture texts and button names", steps: ["accessibility"], weight: 0 },
  { key: "phone", label: "Phone checks", short: "the phone checks", working: "Checking form fields, screen height, widths and hover-only buttons at phone size", steps: ["phone"], weight: 0 },
  { key: "install", label: "Installing packages", short: "installing packages", working: "Installing packages, the first build on a new machine can take several minutes", steps: ["install", "audit"], weight: 0.16 },
  { key: "database", label: "Database", short: "the database setup", working: "Setting up the database", steps: ["prisma-validate", "prisma-generate", "db-push", "seed"], weight: 0.12 },
  { key: "typecheck", label: "Type check", short: "the type check", working: "Checking the code for type errors", steps: ["typecheck"], weight: 0.12 },
  { key: "compile", label: "Compiling", short: "compiling", working: "Compiling your site", steps: ["build"], weight: 0.24 },
  { key: "start", label: "Starting the site", short: "starting the site", working: "Starting your site and opening every page", steps: ["smoke"], weight: 0.1 },
  { key: "journeys", label: "User journeys", short: "the user journeys", working: "Testing what visitors can do: sign up, log in, order", steps: ["journeys"], weight: 0.1 },
  { key: "browser", label: "Browser tests", short: "the browser tests", working: "Testing your site in a real browser", steps: ["browser"], weight: 0.1 },
  { key: "security", label: "Security tests", short: "the security tests", working: "Testing your site against common attacks", steps: ["security"], weight: 0.06 },
];

/** A step this list does not know (a newer runner, or "runner" when the runner itself failed). */
export const OTHER_CHECKS: CheckGroup = { key: "other", label: "Other checks", short: "the check", working: "Checking your site", steps: [], weight: 0 };

export function checkGroupOf(step: string): CheckGroup {
  return CHECK_GROUPS.find((g) => g.steps.includes(step)) ?? OTHER_CHECKS;
}
