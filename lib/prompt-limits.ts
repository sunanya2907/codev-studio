// How long an idea may be. The editor shows no counter any more (people write their idea the way they want); this hidden cap
// only stops someone pasting a whole book, which would cost a lot of AI money per build. One place, used by the editor and
// every route that takes an idea.
export const IDEA_MAX_CHARS = 10_000;
/** idea + the answers to the 3 quick questions */
export const BUILD_PROMPT_MAX = IDEA_MAX_CHARS + 2_000;
/** idea + the answers to the advanced website questions */
export const ADVANCED_PROMPT_MAX = IDEA_MAX_CHARS + 6_000;
/** what "Enhance prompt" may write back (a fuller version of a long idea can be longer than it) */
export const ENHANCED_MAX_CHARS = 4_000;
