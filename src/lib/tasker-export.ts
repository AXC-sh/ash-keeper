// Generates a Tasker .prj.xml bundle: one SMS-received forward task per bank
// plus one shared retry task, per PRD §8. Action codes, the Entry Point /
// Retry trigger shapes (Event code 7 "Received Text", State code 160
// "Wifi Connected"), the <Project> wrapper shape, and the Goto action's
// 1-based arg1 numbering are all mirrored from real, working Tasker exports
// supplied by the project owner — not reconstructed from memory, since
// Tasker's binary-derived XML format cannot be verified by running it here.
// The second reference (a full .prj.xml, not just .tsk.xml fragments) is the
// project's OLD pre-Ashkeeper pipeline: it classifies SMS via regex inside
// Tasker and posts straight to Firefly with hardcoded merchant names. Only
// format-level facts were borrowed from it (Project wrapper shape, Goto
// numbering) — the classify-in-Tasker/direct-post architecture and its
// hardcoded values were deliberately NOT carried over; Ashkeeper forwards
// raw SMS to its own webhook and classifies/reviews/posts server-side.
//
// HDD-TODO #253: payload building and the retry task now mirror the
// owner's proven on-device project (JSON.stringify JavaScriptlet, %PAYLOAD,
// queue lines in ashkeeper_failed.json, tolerant retry cleanup). That also
// resolves the idx/op-6 last-entry concern below: the loop bound is
// %failedq(#)+1.
//
// Known residual risks, flagged rather than silently assumed away — see the
// PR/chat summary for the full list (the retry loop's idx=1 + op-6 "<" check
// possibly dropping the last queued entry each run, and whether Tasker's
// Received-Text Sender field accepts banks.sender_match's regex dialect).
// None of these are "fixed" here by introducing unverified Tasker behavior;
// this generator mirrors the proven reference exactly and surfaces the
// question instead. Confirm with one real on-device test import before
// relying on this in daily use.
//
// Real-world report: a generated .prj.xml failed to import on
// the project owner's phone (no error surfaced by Tasker). Close structural
// diff against a second reference (the user's actual, currently-working
// "Example Bank SMS" .prj.xml, not just .tsk.xml fragments) found and fixed:
//   - actionHttpPost's arg children were emitted in numeric order; the
//     reference emits them string-sorted (arg1, arg10, arg11, arg12, arg2,
//     ..., arg9) — confirmed independently at two different action codes in
//     the reference. Only visible once an action has 10+ args (only
//     actionHttpPost, here). Fixed via sortArgsAlphabetically().
//   - <se>false</se> was missing from the code-339 HTTP action, present on
//     every instance in the reference. Added.
//   - <TaskerData>'s top-level children were ordered Profiles/Tasks/Project;
//     the reference orders Profiles/Project/Scene/Tasks. Reordered to
//     Profiles/Project/Tasks (no Scene emitted here).
// Deliberately NOT changed, flagged instead:
//   - The reference's top-level <dmetric>WIDTH,HEIGHT</dmetric> (screen
//     metrics) is absent from generated output. Its value is device-specific
//     (the user's own screen resolution) and this generator has no reference
//     value to mirror for an arbitrary target device, so fabricating one
//     would violate "mirror, don't guess." Its necessity for a Scene-less
//     project is unconfirmed either way — open question, not resolved here.
//   - The reference's code-339 actions also carry a <Bundle sr="arg0"> with
//     RELEVANT_VARIABLES autocomplete metadata that Tasker itself populates
//     only after the action has been run once on-device. Not reproduced —
//     no reference value exists for a never-run action, and the boilerplate
//     is large; fabricating it would be a guess, not a mirror.
// None of the above three fixes could be confirmed as *the* fatal cause in
// isolation — there is no local way to test-import a .prj.xml. They were
// closed together in one pass specifically so a single on-device retest by
// the project owner can be decisive, rather than iterating one hypothesis
// per expensive human round-trip. Still needs that on-device retest.
//
// Round 2 — the owner re-exported with the three fixes above and
// it STILL failed on-device with the same "no Project found" error, so none
// of those three were the (sole) cause. Re-diffed exhaustively (every action
// code used here — 547/129/598/339/37/38/410/417/888/135 — against the same
// reference, plus Profile/Task/Event/State child order, ve= version numbers
// per element type, and byte-level file framing). Findings:
//   - The retry-loop mechanism (idx=1, LOOP_START via code 547, code 888
//     increment, code 135 Goto with op-6 "<") is NOT unprecedented as
//     previously believed — the reference file contains the *same*
//     construct wired the same way (its own retry task, action codes
//     135/888/417/410/547 in identical shape and relative order). This
//     removes it as a suspect; no fix applied, none needed.
//   - Every other action-code shape and every ve= attribute matched the
//     reference exactly. No new structural divergence found at the
//     Action/Profile/Task/Event/State level.
//   - Trailing newline: every reference file examined ends with one after
//     the closing </TaskerData>; generated output didn't. Added. XML is
//     indifferent to trailing whitespace outside the root element, so this
//     is a cosmetic mirror, not a serious candidate for the fatal cause.
//   - A literal "§8.5" internal-doc-section marker had leaked from a source
//     comment into an actual shipped <label> string (visible in the
//     generated XML, not just this file). Removed — this is a content
//     hygiene fix, independent of the import bug: the reference file's own
//     labels are full of multi-byte UTF-8 (emoji) and that project works,
//     which is direct counter-evidence against non-ASCII label content
//     itself being able to corrupt a Tasker import.
//   - <dmetric>WIDTH,HEIGHT</dmetric> (see screenDmetric above) is now
//     wired as an optional passthrough instead of a flatly-omitted gap —
//     still not fabricated, since the value has to come from the target
//     device. This is the one remaining reference-backed divergence whose
//     absence could plausibly explain a whole-file rejection (it's the
//     first child of every working export we've seen). UNCONFIRMED — needs
//     an on-device test with the value actually supplied, not assumed.
// Recommended next test (not run here — no way to import a .prj.xml
// locally): try importing an unmodified copy of the reference file itself
// (renamed) first, as a control. If even that fails, the problem is in the
// import mechanism/environment, not in anything this generator produces.
//
// Round 3 — new evidence overturned one of round 2's open items.
// The owner manually built a minimal Ashkeeper-equivalent project directly in
// Tasker's UI and exported it fresh — a second, independent, guaranteed-valid
// reference distinct from the old "Example Bank SMS" project. Its single code-339
// HTTP-Post action carries the same <Bundle sr="arg0"> RELEVANT_VARIABLES
// metadata block, and it is byte-for-byte identical (verified via diff, not
// eyeballed) to all three code-339 instances in the old reference, despite
// every one of those four instances having a different URL, headers, body,
// and export date. That is direct evidence against round 1/2's assumption
// that this Bundle is per-execution, Tasker-populated autocomplete data
// filled in only after an action has run on-device — it's static content
// tied to the action TYPE (code 339), attached by Tasker's editor at
// creation/save time. Corroborated by contrast: a code-360 action's Bundle
// in the same files carries different (also static, own-type-specific) text.
// Reproduced verbatim as HTTP_POST_RELEVANT_VARIABLES_BUNDLE, wired into
// actionHttpPost's sortArgsAlphabetically() array as the sr="arg0" entry
// (rather than hardcoded at a fixed position) so it sorts to the same
// position — right after <se>false</se> — observed in both references.
// Still unconfirmed: whether this Bundle's prior absence was actually part of
// the fatal cause, since round 2's <dmetric> passthrough was applied in the
// same untested state. Needs an on-device re-import test to confirm.
// Separately, and out of scope for this fix: the fresh sample's code-339
// action omits <label>/<se> entirely (the old reference has both) — noted
// here so it isn't later mistaken for a fresh divergence; not touched.

export interface TaskerExportBank {
  slug: string;
  senderMatch: string;
}

export interface TaskerExportOptions {
  banks: TaskerExportBank[];
  webhookUrl: string;
  // Items 5/6 — optional: when either is absent, the generated project
  // omits the CF-Access-Client-Id/Secret headers entirely and only works
  // for a webhook reachable directly on the LAN, not behind the tunnel's
  // Service Auth application (CLAUDE.md §5/§13's two-Access-app posture —
  // this is the deliberate no-Access escape hatch, not a workaround of it).
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  retryTriggerBssid: string;
  queueFilePath?: string;
  // Item 7.1 — the generated .prj.xml's <Project><name>, editable so it
  // doesn't silently collide with an existing "Ashkeeper" project on
  // import. Defaults to "Ashkeeper" if omitted.
  projectName?: string;
  // Round 2 — every reference .prj.xml this generator has been
  // compared against carries a top-level <dmetric>WIDTH,HEIGHT</dmetric> as
  // the first child of <TaskerData> (screen resolution in pixels, comma-
  // separated, no unit). Omitted here unless explicitly supplied — the value
  // is the target device's own screen resolution, which this generator has
  // no way to know for an arbitrary device, so a hardcoded default would be
  // a guess, not a mirror. Wire from the caller (e.g. the project owner's own
  // phone resolution, or a per-request override) rather than assuming one.
  // UNCONFIRMED whether its absence is what causes Tasker's "no Project
  // found" import error — flagged as a hypothesis pending an on-device test,
  // not a proven fix.
  screenDmetric?: string;
}

const DEFAULT_QUEUE_FILE_PATH = 'Tasker/ashkeeper/ashkeeper_failed.json';
const TASKER_VERSION = '6.6.20';

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// HDD-TODO #253 — the webhook body is built by JSON.stringify inside a Tasker
// JavaScriptlet (proven on the owner's device), never by substituting %smsbody
// into a hand-written JSON string: SMS containing a double quote made that
// invalid JSON. The result lives in %PAYLOAD; HTTP bodies and queue lines use it.
function actionBuildPayloadJs(bankSlug: string): string {
  const { sr } = nextActionSr();
  const js = `setGlobal("PAYLOAD", JSON.stringify({bank: ${JSON.stringify(bankSlug)}, ts: global("TXDATETIME"), sms: smsbody}));`;
  return `<Action sr="${sr}" ve="7">
<code>129</code>
<label>Build payload</label>
<Str sr="arg0" ve="3">${escapeXml(js)}</Str>
<Str sr="arg1" ve="3"/>
<Int sr="arg2" val="1"/>
<Int sr="arg3" val="45"/>
</Action>`;
}

function headersBlock(clientId: string | undefined, clientSecret: string | undefined): string {
  const lines: string[] = [];
  if (clientId && clientSecret) {
    lines.push(`CF-Access-Client-Id:${clientId}`, `CF-Access-Client-Secret:${clientSecret}`);
  }
  lines.push('Content-Type:application/json', 'Accept:application/json');
  return lines.join('\n');
}

let actionCounter = 0;
function resetActions(): void {
  actionCounter = 0;
}
function nextActionSr(): { sr: string; index: number } {
  const index = actionCounter;
  actionCounter += 1;
  return { sr: `act${index}`, index };
}

function actionVarSet(name: string, value: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>547</code>
<Str sr="arg0" ve="3">${escapeXml(name)}</Str>
<Str sr="arg1" ve="3">${escapeXml(value)}</Str>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
<Int sr="arg4" val="0"/>
<Int sr="arg5" val="3"/>
<Int sr="arg6" val="1"/>
</Action>`;
}

function actionSetDateTimeNowJs(): string {
  const { sr } = nextActionSr();
  const js = 'function pad(n) { return n < 10 ? "0" + n : "" + n; }\n'
    + 'var now = new Date();\n'
    + 'var iso = now.getFullYear() + "-" +\n'
    + '  pad(now.getMonth() + 1) + "-" +\n'
    + '  pad(now.getDate()) + "T" +\n'
    + '  pad(now.getHours()) + ":" +\n'
    + '  pad(now.getMinutes()) + ":" +\n'
    + '  pad(now.getSeconds()) + "+03:00";\n'
    + 'setGlobal("TXDATETIME", iso);';
  return `<Action sr="${sr}" ve="7">
<code>129</code>
<label>Set DateTime to Now</label>
<Str sr="arg0" ve="3">${escapeXml(js)}</Str>
<Str sr="arg1" ve="3"/>
<Int sr="arg2" val="1"/>
<Int sr="arg3" val="45"/>
</Action>`;
}

// §8.5 — replace every newline with a single space, in place, before %smsbody
// is used anywhere else. Mirrors the reference's working search-replace
// shape exactly (arg6=1, arg7=replacement), swapping the replacement text.
function actionSanitizeNewlines(varName: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>598</code>
<label>Sanitize newlines</label>
<Str sr="arg0" ve="3">${escapeXml(varName)}</Str>
<Str sr="arg1" ve="3">\\n</Str>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
<Int sr="arg4" val="0"/>
<Str sr="arg5" ve="3"/>
<Int sr="arg6" val="1"/>
<Str sr="arg7" ve="3"> </Str>
</Action>`;
}

// Reference-confirmed (structural diff against a real working
// .prj.xml): Tasker's own exporter serializes an Action's arg children in
// string-sorted order (arg1, arg10, arg11, arg12, arg2, ..., arg9), not
// numeric order — verified independently at two different action codes (339
// and 548) in the reference file. This only produces a visible difference
// once an action has 10+ args, which in this generator is only actionHttpPost
// (arg1..arg12). Mirrored here rather than left in numeric-declaration order,
// per the "mirror the proven reference exactly" rule for unverifiable formats.
function sortArgsAlphabetically(elements: string[]): string[] {
  return [...elements].sort((a, b) => {
    const ak = a.match(/sr="(arg\d+)"/)?.[1] ?? '';
    const bk = b.match(/sr="(arg\d+)"/)?.[1] ?? '';
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
}

// Round 3 — this exact block (sr="arg0", the six %http_* variable
// descriptions verbatim) was confirmed byte-for-byte identical across FOUR
// independent code-339 HTTP-Post instances in two separate real Tasker
// exports: the single instance in a freshly-built, guaranteed-valid minimal
// project the owner exported straight from Tasker's UI, and all three
// instances in the older full "Example Bank SMS" reference (different URLs,
// headers, bodies, dates — same Bundle text in every one). That rules out
// the round-1/round-2 assumption that this is per-execution runtime
// metadata populated only after an action has been run on-device; it's
// static content Tasker's editor attaches to every action of this specific
// type (code 339) at creation/save time, confirmed by contrast against a
// code-360 action's Bundle in the same files, which carries different
// (also static, type-specific) variable text. Safe to mirror verbatim.
const HTTP_POST_RELEVANT_VARIABLES_BUNDLE = `<Bundle sr="arg0">
<Vals sr="val">
<net.dinglisch.android.tasker.RELEVANT_VARIABLES>&lt;StringArray sr=""&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES0&gt;%http_cookies
Cookies
The cookies the server sent in the response in the Cookie:COOKIE_VALUE format. You can use this directly in the 'Headers' field of the HTTP Request action&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES0&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES1&gt;%http_data
Data
Data that the server responded from the HTTP request.&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES1&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES2&gt;%http_file_output
File Output
Will always contain the file's full path even if you specified a directory as the File to save.&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES2&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES3&gt;%http_response_code
Response Code
The HTTP Code the server responded&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES3&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES4&gt;%http_headers()
Response Headers
The HTTP Headers the server sent in the response. Each header is in the 'key:value' format&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES4&gt;&lt;_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES5&gt;%http_response_length
Response Length
The size of the response in bytes&lt;/_array_net.dinglisch.android.tasker.RELEVANT_VARIABLES5&gt;&lt;/StringArray&gt;</net.dinglisch.android.tasker.RELEVANT_VARIABLES>
<net.dinglisch.android.tasker.RELEVANT_VARIABLES-type>[Ljava.lang.String;</net.dinglisch.android.tasker.RELEVANT_VARIABLES-type>
</Vals>
</Bundle>`;

function actionHttpPost(url: string, headers: string, body: string): string {
  const { sr } = nextActionSr();
  const args = sortArgsAlphabetically([
    HTTP_POST_RELEVANT_VARIABLES_BUNDLE,
    `<Int sr="arg1" val="1"/>`,
    `<Str sr="arg2" ve="3">${escapeXml(url)}</Str>`,
    `<Str sr="arg3" ve="3">${escapeXml(headers)}</Str>`,
    `<Str sr="arg4" ve="3"/>`,
    `<Str sr="arg5" ve="3">${escapeXml(body)}</Str>`,
    `<Str sr="arg6" ve="3"/>`,
    `<Str sr="arg7" ve="3"/>`,
    `<Int sr="arg8" val="30"/>`,
    `<Int sr="arg9" val="0"/>`,
    `<Int sr="arg10" val="1"/>`,
    `<Int sr="arg11" val="0"/>`,
    `<Int sr="arg12" val="1"/>`,
  ]);
  // <se>false</se> is present on every code-339 action in the reference
  // (right after <label>, before the args) — mirrored here. Its meaning
  // wasn't identified (possibly a "stop on error"/"secure" flag internal to
  // the HTTP action editor), but it's cheap and universally present in the
  // reference. HTTP_POST_RELEVANT_VARIABLES_BUNDLE (sr="arg0") is included in
  // the sorted args array above rather than hardcoded immediately after
  // <se>, so it participates in the same string-sort-order rule as the rest
  // of the args (sortArgsAlphabetically) — "arg0" sorts before "arg1", which
  // lands it in the same position observed in both real references.
  return `<Action sr="${sr}" ve="7">
<code>339</code>
<label>Submit to Ashkeeper</label>
<se>false</se>
${args.join('\n')}
</Action>`;
}

// Matches the reference's "if failed" check exactly: op 5 = Doesn't Match.
function actionIfHttpFailed(): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>37</code>
<coll>false</coll>
<label>If failed</label>
<ConditionList sr="if">
<Condition sr="c0" ve="3">
<lhs>%http_response_code</lhs>
<op>5</op>
<rhs>2\\d\\d</rhs>
</Condition>
</ConditionList>
</Action>`;
}

function actionEndIf(): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>38</code>
</Action>`;
}

function actionAppendToQueueFile(path: string, content: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>410</code>
<label>Queue on failure</label>
<Str sr="arg0" ve="3">${escapeXml(path)}</Str>
<Str sr="arg1" ve="3">${escapeXml(content)}</Str>
<Int sr="arg2" val="1"/>
<Int sr="arg3" val="1"/>
</Action>`;
}

function actionReadFileToArray(path: string, varName: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>417</code>
<label>Read failed queue</label>
<Str sr="arg0" ve="3">${escapeXml(path)}</Str>
<Str sr="arg1" ve="3">${escapeXml(varName)}</Str>
<Int sr="arg2" val="0"/>
</Action>`;
}

// Truncates the queue: Write File, Append off, content a single real newline
// (mirrors the reference). Add Newline off since the content already is one.
function actionTruncateFile(path: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>410</code>
<label>Clear queue file</label>
<Str sr="arg0" ve="3">${escapeXml(path)}</Str>
<Str sr="arg1" ve="3">
</Str>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
</Action>`;
}

function actionVarClearPattern(pattern: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>549</code>
<label>Clear any residual queues</label>
<Str sr="arg0" ve="3">${escapeXml(pattern)}</Str>
<Int sr="arg1" val="1"/>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
</Action>`;
}

// Stop (code 137) when lhs op rhs holds. Ops: 0 = equals, 13 = isn't set.
function actionStopIf(lhs: string, op: number, rhs: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>137</code>
<Int sr="arg0" val="0"/>
<Str sr="arg1" ve="3"/>
<ConditionList sr="if">
<Condition sr="c0" ve="3">
<lhs>${escapeXml(lhs)}</lhs>
<op>${op}</op>
<rhs>${escapeXml(rhs)}</rhs>
</Condition>
</ConditionList>
</Action>`;
}

// Tolerant per-line cleanup of the queue (verbatim from the owner's working
// project): split lines, trim incl. U+00A0, drop the trailing comma, JSON.parse,
// regex fallback for legacy lines with unescaped quotes, re-stringify.
export const RETRY_CLEAN_QUEUE_JS = String.raw`var out = [];
failedq.split("\n").forEach(function(line){
  line = line.replace(/^[\s\u00A0]+|[\s\u00A0]+$/g, "").replace(/,$/, "");
  if (!line) return;
  var e;
  try { e = JSON.parse(line); }
  catch (x) {
    var m = line.match(/^\{"bank":"([^"]*)","ts":"([^"]*)","sms":"([\s\S]*)"\}$/);
    if (!m) return;
    e = {bank: m[1], ts: m[2], sms: m[3]};
  }
  out.push(JSON.stringify(e));
});
setGlobal("CLEANQ", out.join("\n"));
setGlobal("QCOUNT", out.length);`;

function actionCleanQueueJs(): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>129</code>
<label>Clean queue lines</label>
<Str sr="arg0" ve="3">${escapeXml(RETRY_CLEAN_QUEUE_JS)}</Str>
<Str sr="arg1" ve="3"/>
<Int sr="arg2" val="1"/>
<Int sr="arg3" val="45"/>
</Action>`;
}

function actionVariableSplitNewline(varName: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>590</code>
<label>Split on a real newline</label>
<Str sr="arg0" ve="3">${escapeXml(varName)}</Str>
<Str sr="arg1" ve="3">
</Str>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
</Action>`;
}

function actionArraySquash(varName: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>369</code>
<Str sr="arg0" ve="3">${escapeXml(varName)}</Str>
<Int sr="arg1" val="13"/>
</Action>`;
}

function actionVariableAddOne(varName: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>888</code>
<Str sr="arg0" ve="3">${escapeXml(varName)}</Str>
<Int sr="arg1" val="1"/>
<Int sr="arg2" val="0"/>
</Action>`;
}

// arg1 is the target action's 1-based position, not its 0-based sr index —
// confirmed against a real reference: a Goto targeting the action sr="act16"
// emits arg1=17. Callers must pass targetIndex (0-based, matching the
// target's own act<N> sr) + 1, not the raw 0-based index.
function actionGotoIfLess(lhs: string, rhs: string, targetPosition: number, label: string): string {
  const { sr } = nextActionSr();
  return `<Action sr="${sr}" ve="7">
<code>135</code>
<Int sr="arg0" val="1"/>
<Int sr="arg1" val="${targetPosition}"/>
<Str sr="arg2" ve="3">${escapeXml(label)}</Str>
<ConditionList sr="if">
<Condition sr="c0" ve="3">
<lhs>${escapeXml(lhs)}</lhs>
<op>6</op>
<rhs>${escapeXml(rhs)}</rhs>
</Condition>
</ConditionList>
</Action>`;
}

function buildEntryPointTask(taskId: number, bank: TaskerExportBank, webhookUrl: string, headers: string, queueFilePath: string): string {
  resetActions();
  const actions = [
    actionVarSet('%smsbody', '%SMSRB'),
    actionSetDateTimeNowJs(),
    actionSanitizeNewlines('%smsbody'),
    actionBuildPayloadJs(bank.slug),
    actionHttpPost(webhookUrl, headers, '%PAYLOAD'),
    actionIfHttpFailed(),
    actionAppendToQueueFile(queueFilePath, '%PAYLOAD,'),
    actionEndIf(),
  ].join('\n');
  const now = Date.now();
  return `<Task sr="task${taskId}">
<cdate>${now}</cdate>
<edate>${now}</edate>
<id>${taskId}</id>
<nme>Ashkeeper - ${escapeXml(bank.slug)} Entry Point</nme>
<pri>6</pri>
${actions}
</Task>`;
}

function buildEntryPointProfile(profileId: number, taskId: number, bank: TaskerExportBank): string {
  const now = Date.now();
  return `<Profile sr="prof${profileId}" ve="2">
<cdate>${now}</cdate>
<edate>${now}</edate>
<flags>8</flags>
<id>${profileId}</id>
<mid0>${taskId}</mid0>
<nme>Ashkeeper - ${escapeXml(bank.slug)}</nme>
<Event sr="con0" ve="2">
<code>7</code>
<pri>0</pri>
<Int sr="arg0" val="2"/>
<Str sr="arg1" ve="3">${escapeXml(bank.senderMatch)}</Str>
<Str sr="arg2" ve="3"/>
<Str sr="arg3" ve="3"/>
<Str sr="arg4" ve="3"/>
</Event>
</Profile>`;
}

function buildRetryTask(taskId: number, webhookUrl: string, headers: string, queueFilePath: string): string {
  resetActions();
  // HDD-TODO #253 — mirrors the owner's proven retry task: clean the queue
  // tolerantly, truncate, then replay each line. idx starts at 1 and the loop
  // continues while %idx < %failedq(#)+1, so the last entry is visited too.
  const prelude = [
    actionVarClearPattern('%failedq*'),
    actionReadFileToArray(queueFilePath, '%failedq'),
    actionStopIf('%failedq', 13, ''),
    actionCleanQueueJs(),
    actionStopIf('%QCOUNT', 0, '0'),
    actionVarSet('%failedq', '%CLEANQ'),
    actionVariableSplitNewline('%failedq'),
    actionArraySquash('%failedq'),
    actionTruncateFile(queueFilePath),
    actionVarSet('%idx', '1'),
  ];
  const loopStart = nextActionSr();
  const loopStartAction = `<Action sr="${loopStart.sr}" ve="7">
<code>547</code>
<label>LOOP_START</label>
<Str sr="arg0" ve="3">%current_entry</Str>
<Str sr="arg1" ve="3">%failedq(%idx)</Str>
<Int sr="arg2" val="0"/>
<Int sr="arg3" val="0"/>
<Int sr="arg4" val="0"/>
<Int sr="arg5" val="3"/>
<Int sr="arg6" val="1"/>
</Action>`;
  const actions = [
    ...prelude,
    loopStartAction,
    actionHttpPost(webhookUrl, headers, '%current_entry'),
    actionIfHttpFailed(),
    actionAppendToQueueFile(queueFilePath, '%current_entry,'),
    actionEndIf(),
    actionVariableAddOne('%idx'),
    // loopStart.index is 0-based (matches its own sr="act<N>"); Goto's arg1 is 1-based.
    actionGotoIfLess('%idx', '%failedq(#)+1', loopStart.index + 1, 'LOOP_START'),
  ].join('\n');
  const now = Date.now();
  return `<Task sr="task${taskId}">
<cdate>${now}</cdate>
<edate>${now}</edate>
<id>${taskId}</id>
<nme>Ashkeeper - Retry</nme>
<pri>100</pri>
${actions}
</Task>`;
}

function buildRetryProfile(profileId: number, taskId: number, bssid: string): string {
  const now = Date.now();
  return `<Profile sr="prof${profileId}" ve="2">
<cdate>${now}</cdate>
<edate>${now}</edate>
<flags>8</flags>
<id>${profileId}</id>
<mid0>${taskId}</mid0>
<nme>Ashkeeper Retry</nme>
<State sr="con0" ve="2">
<code>160</code>
<Str sr="arg0" ve="3"/>
<Str sr="arg1" ve="3">${escapeXml(bssid)}</Str>
<Str sr="arg2" ve="3"/>
<Int sr="arg3" val="0"/>
</State>
</Profile>`;
}

export function buildTaskerProject(options: TaskerExportOptions): string {
  const queueFilePath = options.queueFilePath ?? DEFAULT_QUEUE_FILE_PATH;
  const headers = headersBlock(options.cfAccessClientId, options.cfAccessClientSecret);

  // §8.3 — a single incrementing counter maintained across the loop of banks
  // so every <id>/sr stays unique within the generated file.
  let nextId = 0;
  const profiles: string[] = [];
  const tasks: string[] = [];
  const pids: number[] = [];
  const tids: number[] = [];

  for (const bank of options.banks) {
    const profileId = nextId++;
    const taskId = nextId++;
    profiles.push(buildEntryPointProfile(profileId, taskId, bank));
    tasks.push(buildEntryPointTask(taskId, bank, options.webhookUrl, headers, queueFilePath));
    pids.push(profileId);
    tids.push(taskId);
  }

  const retryTaskId = nextId++;
  const retryProfileId = nextId++;
  profiles.push(buildRetryProfile(retryProfileId, retryTaskId, options.retryTriggerBssid));
  tasks.push(buildRetryTask(retryTaskId, options.webhookUrl, headers, queueFilePath));
  pids.push(retryProfileId);
  tids.push(retryTaskId);

  // <Project> wrapper shape (pids/scenes/tids) confirmed against a real
  // .prj.xml reference — earlier drafts omitted it since only .tsk.xml
  // fragments had been seen. No <Scene> is emitted here, so scenes is empty.
  const projectId = nextId++;
  const now = Date.now();
  const project = `<Project sr="proj${projectId}" ve="2">
<cdate>${now}</cdate>
<name>${escapeXml(options.projectName || 'Ashkeeper')}</name>
<pids>${pids.join(',')}</pids>
<scenes></scenes>
<tids>${tids.join(',')}</tids>
</Project>`;

  // Element order within <TaskerData>: Profiles, then Project, then Tasks —
  // mirrors the reference file exactly (Profiles, Project, Scene, Tasks;
  // no Scene here since none is emitted). The prior order emitted Project
  // last, after every Task, which the reference never does. Top-level
  // heterogeneous children are usually parsed order-independently by a
  // tag-dispatching parser, so this is unconfirmed as the fatal cause on its
  // own, but it's a free, verifiable gap to close rather than leave open.
  const dmetric = options.screenDmetric ? `\n<dmetric>${escapeXml(options.screenDmetric)}</dmetric>` : '';

  // Trailing newline after the closing root tag — every reference .prj.xml
  // examined ends the file with one; the prior output did not. XML itself
  // is indifferent to trailing whitespace outside the root element, so this
  // is mirrored as a harmless, verified-cheap match rather than a candidate
  // fix for the import failure.
  return `<TaskerData sr="" dvi="1" tv="${TASKER_VERSION}">${dmetric}
${profiles.join('\n')}
${project}
${tasks.join('\n')}
</TaskerData>
`;
}
