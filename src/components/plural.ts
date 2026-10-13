// English count/agreement helpers for UI copy.
//
// These exist because of a real, shipped bug, not as general tidiness. The
// Auto tag pane's retro-apply strip carried a local
// `plural(n, word) => n + ' ' + word + (n === 1 ? '' : 's')`, which rendered
// "4 matchs this rule" live. Naive -s is wrong for any sibilant stem
// (match/matches, box/boxes, class/classes) and for every irregular, and the
// failure mode is invisible in development: the developer tries one count,
// it reads fine, and the broken form only appears for a count their fixture
// data never produced.
//
// A component-local `.ts` module rather than src/lib: these are presentation
// helpers with no consumer outside the UI layer, and this directory already
// holds non-component helper modules (select-style.ts, antd-theme.ts,
// useIsMobile.ts) with their own sibling tests.
//
// Not applied retroactively to the inline `${n === 1 ? '' : 's'}` sites that
// predate this (SettingsPopup's Firefly retry line, TableFilters'
// summarizeAmountRange). Both happen to be correct for their own words; they
// can adopt these when something else takes them to them.

// A counted noun phrase: "1 match", "4 matches", "0 matches".
//
// `plural` is optional and defaults to `singular + 's'`, so the common case
// stays a two-argument call — but passing it explicitly is how you avoid the
// bug above, and it is always available rather than requiring a caller to
// notice that a rule exists and does not cover their word. There is
// deliberately NO suffix heuristic here (no "ends in -ch/-s/-x so add -es"):
// a half-right rule is worse than an explicit form, because it looks correct
// until it silently isn't.
export function pluralize(n: number, singular: string, plural?: string): string {
  return `${n} ${n === 1 ? singular : (plural ?? `${singular}s`)}`;
}

// Subject-verb agreement, which runs the OPPOSITE way to a noun plural: one
// message HAS, four messages HAVE. That inversion is exactly why a verb must
// never be glued onto pluralize()'s output — doing so is what produced
// "1 message already have a value".
//
// Both forms are required, with no default. English verb agreement has no
// rule simple enough to be worth guessing at (is/are, has/have,
// matches/match), and a caller who has to type both cannot get the
// direction backwards without noticing.
export function agree(n: number, singular: string, plural: string): string {
  return n === 1 ? singular : plural;
}
