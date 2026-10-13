import { describe, it, expect } from 'vitest';
import { buildTaskerProject } from './tasker-export.js';

const baseOptions = {
  banks: [
    { slug: 'example-bank', senderMatch: 'Example Bank' },
    { slug: 'other-bank', senderMatch: 'Other Bank' },
  ],
  webhookUrl: 'https://ashkeeper.example.com/api/webhook',
  cfAccessClientId: 'cf-client-id-123',
  cfAccessClientSecret: 'cf-client-secret-456',
  retryTriggerBssid: 'aa:bb:cc:dd:ee:ff',
};

describe('buildTaskerProject', () => {
  it('emits one SMS-received profile per bank plus one shared retry profile', () => {
    const xml = buildTaskerProject(baseOptions);
    const profileCount = (xml.match(/<Profile /g) ?? []).length;
    expect(profileCount).toBe(baseOptions.banks.length + 1);
  });

  it('emits one entry-point task per bank plus one shared retry task', () => {
    const xml = buildTaskerProject(baseOptions);
    const taskCount = (xml.match(/<Task /g) ?? []).length;
    expect(taskCount).toBe(baseOptions.banks.length + 1);
  });

  it('wraps the output in a <Project> element listing every generated profile and task id', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('<Project ');
    const pidsMatch = xml.match(/<pids>([\d,]+)<\/pids>/);
    const tidsMatch = xml.match(/<tids>([\d,]+)<\/tids>/);
    expect(pidsMatch).not.toBeNull();
    expect(tidsMatch).not.toBeNull();
    const profileIds = [...xml.matchAll(/<Profile sr="prof(\d+)"/g)].map((m) => m[1]);
    const taskIds = [...xml.matchAll(/<Task sr="task(\d+)"/g)].map((m) => m[1]);
    expect(pidsMatch![1].split(',')).toEqual(profileIds);
    expect(tidsMatch![1].split(',')).toEqual(taskIds);
  });

  it('keeps every sr and id value unique across the whole file (§8.3)', () => {
    const xml = buildTaskerProject(baseOptions);
    const srValues = [...xml.matchAll(/sr="(prof\d+|task\d+|act\d+)"/g)].map((m) => m[1]);
    // act ids are only scoped within their own <Task>, not globally, so only
    // check global uniqueness for prof/task ids, not act ids.
    const globalIds = srValues.filter((v) => !v.startsWith('act'));
    expect(new Set(globalIds).size).toBe(globalIds.length);

    const idValues = [...xml.matchAll(/<id>(\d+)<\/id>/g)].map((m) => m[1]);
    expect(new Set(idValues).size).toBe(idValues.length);
  });

  it('hardcodes the bank slug literally in the JSON payload, matching §8.1', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('{"bank":"example-bank","ts":"%TXDATETIME","sms":"%smsbody"}');
    expect(xml).toContain('{"bank":"other-bank","ts":"%TXDATETIME","sms":"%smsbody"}');
  });

  it('embeds the CF Access client id and secret in HTTP headers (§8.4)', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('CF-Access-Client-Id:cf-client-id-123');
    expect(xml).toContain('CF-Access-Client-Secret:cf-client-secret-456');
  });

  it('never embeds a Firefly token anywhere in the generated file (§8.4, §13)', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml.toLowerCase()).not.toContain('firefly');
  });

  it('sanitizes newlines by replacing every occurrence with a single space (§8.5)', () => {
    const xml = buildTaskerProject(baseOptions);
    // The search-replace action: arg1 is the \n pattern, arg7 the replacement.
    expect(xml).toMatch(/<Str sr="arg1" ve="3">\\n<\/Str>\s*<Int sr="arg2" val="0"\/>\s*<Int sr="arg3" val="0"\/>\s*<Int sr="arg4" val="0"\/>\s*<Str sr="arg5" ve="3"\/>\s*<Int sr="arg6" val="1"\/>\s*<Str sr="arg7" ve="3"> <\/Str>/);
  });

  it('places the newline sanitize step before the HTTP request in each entry-point task', () => {
    const xml = buildTaskerProject(baseOptions);
    const sanitizeIdx = xml.indexOf('Sanitize newlines');
    const httpIdx = xml.indexOf('Submit to Ashkeeper');
    expect(sanitizeIdx).toBeGreaterThan(-1);
    expect(sanitizeIdx).toBeLessThan(httpIdx);
  });

  it('uses the SMS-received event (code 7) with the bank sender match as the trigger', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('<code>7</code>');
    expect(xml).toContain('<Str sr="arg1" ve="3">Example Bank</Str>');
    expect(xml).toContain('<Str sr="arg1" ve="3">Other Bank</Str>');
  });

  it('uses the Wifi-connected state (code 160) with the configured BSSID for the retry trigger', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('<code>160</code>');
    expect(xml).toContain('<Str sr="arg1" ve="3">aa:bb:cc:dd:ee:ff</Str>');
  });

  it('replays queued entries verbatim in the retry task rather than re-parsing them', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('<Str sr="arg5" ve="3">%current_entry</Str>');
  });

  it('mirrors the reference retry loop exactly — idx starts at 1, plain subscript, op-6 loop-continue', () => {
    const xml = buildTaskerProject(baseOptions);
    // Deliberately not "fixed" to %idx+1 arithmetic in the subscript, since
    // that depends on an unverified Tasker feature. This exact shape (idx=1,
    // %failedq(%idx), op 6 "<") is proven working on the reference device —
    // whether it visits every queued entry each run is flagged to the user,
    // not silently changed. See the top-of-file comment in tasker-export.ts.
    expect(xml).toContain('<Str sr="arg1" ve="3">%failedq(%idx)</Str>');
    expect(xml).toMatch(/<lhs>%idx<\/lhs>\s*<op>6<\/op>\s*<rhs>%failedq\(#\)<\/rhs>/);
  });

  it('targets the Goto action at LOOP_START using a 1-based position (reference: sr="act16" -> arg1=17)', () => {
    const xml = buildTaskerProject(baseOptions);
    const loopStartMatch = xml.match(/<Action sr="act(\d+)" ve="7">\s*<code>547<\/code>\s*<label>LOOP_START<\/label>/);
    expect(loopStartMatch).not.toBeNull();
    const loopStartIndex = Number(loopStartMatch![1]);
    const gotoMatch = xml.match(/<code>135<\/code>\s*<Int sr="arg0" val="1"\/>\s*<Int sr="arg1" val="(\d+)"\/>\s*<Str sr="arg2" ve="3">LOOP_START<\/Str>/);
    expect(gotoMatch).not.toBeNull();
    expect(Number(gotoMatch![1])).toBe(loopStartIndex + 1);
  });

  it('escapes XML-significant characters in bank sender match values', () => {
    const xml = buildTaskerProject({
      ...baseOptions,
      banks: [{ slug: 'weird-bank', senderMatch: 'Foo & <Bar>' }],
    });
    expect(xml).toContain('Foo &amp; &lt;Bar&gt;');
    expect(xml).not.toContain('Foo & <Bar>');
  });

  it('uses the caller-supplied webhook URL, not a hardcoded one', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('https://ashkeeper.example.com/api/webhook');
  });

  it('defaults the queue file path when none is supplied', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('Tasker/ashkeeper/ashkeeper_failed.txt');
  });

  it('honors a custom queue file path when supplied', () => {
    const xml = buildTaskerProject({ ...baseOptions, queueFilePath: 'Tasker/custom/queue.txt' });
    expect(xml).toContain('Tasker/custom/queue.txt');
    expect(xml).not.toContain('ashkeeper_failed.txt');
  });

  it('defaults the project name to "Ashkeeper" when none is supplied', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toContain('<name>Ashkeeper</name>');
  });

  it('items 5/6/7.1 — honors a custom project name when supplied', () => {
    const xml = buildTaskerProject({ ...baseOptions, projectName: 'My Bank SMS' });
    expect(xml).toContain('<name>My Bank SMS</name>');
    expect(xml).not.toContain('<name>Ashkeeper</name>');
  });

  it('emits the HTTP-post action\'s args in the reference\'s string-sorted order, not numeric order (import-failure fix)', () => {
    const xml = buildTaskerProject(baseOptions);
    // Reference file sorts arg children as strings (arg0, arg1, arg10, arg11,
    // arg12, arg2, ..., arg9), confirmed at two different action codes.
    // actionHttpPost is the only action here with 10+ args, so it's the
    // only place a numeric-vs-string sort produces a visible difference.
    // arg0 (the RELEVANT_VARIABLES Bundle, added round 3) sorts first.
    const httpAction = xml.match(/<code>339<\/code>[\s\S]*?<\/Action>/)!;
    const argOrder = [...httpAction[0].matchAll(/sr="(arg\d+)"/g)].map((m) => m[1]);
    expect(argOrder).toEqual(['arg0', 'arg1', 'arg10', 'arg11', 'arg12', 'arg2', 'arg3', 'arg4', 'arg5', 'arg6', 'arg7', 'arg8', 'arg9']);
  });

  it('Round 3 — includes the RELEVANT_VARIABLES Bundle (sr="arg0") on every code-339 HTTP-Post action, confirmed byte-identical across four real Tasker-export samples', () => {
    const xml = buildTaskerProject(baseOptions);
    const httpActions = [...xml.matchAll(/<code>339<\/code>[\s\S]*?<\/Action>/g)];
    expect(httpActions.length).toBeGreaterThan(0);
    for (const action of httpActions) {
      // Exactly one Bundle per HTTP-Post action, right after <se>false</se>,
      // before the rest of the sorted args.
      expect(action[0]).toMatch(/<se>false<\/se>\s*<Bundle sr="arg0">/);
      expect(action[0]).toContain('<net.dinglisch.android.tasker.RELEVANT_VARIABLES-type>[Ljava.lang.String;</net.dinglisch.android.tasker.RELEVANT_VARIABLES-type>');
      expect(action[0]).toContain('%http_cookies');
      expect(action[0]).toContain('%http_data');
      expect(action[0]).toContain('%http_file_output');
      expect(action[0]).toContain('%http_response_code');
      expect(action[0]).toContain('%http_headers()');
      expect(action[0]).toContain('%http_response_length');
      const bundleCount = (action[0].match(/<Bundle sr="arg0">/g) ?? []).length;
      expect(bundleCount).toBe(1);
    }
  });

  it('includes <se>false</se> on the HTTP post action, matching every code-339 instance in the reference (import-failure fix)', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).toMatch(/<code>339<\/code>\s*<label>Submit to Ashkeeper<\/label>\s*<se>false<\/se>/);
  });

  it('orders <TaskerData> children as Profiles, then Project, then Tasks — matching the reference (import-failure fix)', () => {
    const xml = buildTaskerProject(baseOptions);
    const firstProfileIdx = xml.indexOf('<Profile ');
    const projectIdx = xml.indexOf('<Project ');
    const firstTaskIdx = xml.indexOf('<Task ');
    expect(firstProfileIdx).toBeGreaterThan(-1);
    expect(projectIdx).toBeGreaterThan(firstProfileIdx);
    expect(firstTaskIdx).toBeGreaterThan(projectIdx);
  });

  it('items 5/6 — omits CF-Access headers entirely for a LAN-only export (no client id/secret)', () => {
    const { cfAccessClientId: _id, cfAccessClientSecret: _secret, ...lanOnly } = baseOptions;
    const xml = buildTaskerProject(lanOnly);
    expect(xml).not.toContain('CF-Access-Client-Id');
    expect(xml).not.toContain('CF-Access-Client-Secret');
    // The rest of the headers block still gets built normally.
    expect(xml).toContain('Content-Type:application/json');
    expect(xml).toContain('Accept:application/json');
  });

  it('Round 2 — omits <dmetric> entirely when no screenDmetric is supplied (unchanged prior behavior)', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).not.toContain('<dmetric>');
  });

  it('Round 2 — emits <dmetric> as the first child of <TaskerData>, before any Profile, when screenDmetric is supplied', () => {
    const xml = buildTaskerProject({ ...baseOptions, screenDmetric: '1080.0,2273.0' });
    expect(xml).toMatch(/<TaskerData[^>]*>\s*<dmetric>1080\.0,2273\.0<\/dmetric>/);
    const dmetricIdx = xml.indexOf('<dmetric>');
    const firstProfileIdx = xml.indexOf('<Profile ');
    expect(dmetricIdx).toBeGreaterThan(-1);
    expect(dmetricIdx).toBeLessThan(firstProfileIdx);
  });

  it('Round 2 — ends the file with a trailing newline after </TaskerData>, matching every reference export', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml.endsWith('</TaskerData>\n')).toBe(true);
  });

  it('Round 2 — never leaks a literal "§" doc-section marker into shipped label/content text', () => {
    const xml = buildTaskerProject(baseOptions);
    expect(xml).not.toContain('§');
  });
});
