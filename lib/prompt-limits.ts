// How long an idea may be. The editor shows no counter any more (people write their idea the way they want); this hidden cap
// only stops someone pasting a whole book, which would cost a lot of AI money per build. One place, used by the editor and
// every route that takes an idea.
export const IDEA_MAX_CHARS = 10_000;
/** idea + every answer of the planning chat (lib/planning.ts: at most PLANNING_MAX_ROUNDS rounds of short answers) */
export const BUILD_PROMPT_MAX = IDEA_MAX_CHARS + 40_000;
/** what "Enhance prompt" may write back (a fuller version of a long idea can be longer than it) */
export const ENHANCED_MAX_CHARS = 4_000;
