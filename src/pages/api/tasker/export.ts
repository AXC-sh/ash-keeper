import type { APIRoute } from 'astro';
import { eq, ne } from 'drizzle-orm';
import { db } from '../../../db/index.js';
import { banks, settings, MANUAL_BANK_SLUG } from '../../../db/schema.js';
import { buildTaskerProject } from '../../../lib/tasker-export.js';

export const GET: APIRoute = ({ url }) => {
  const row = db.select().from(settings).where(eq(settings.id, 1)).get();
  const bankRows = db.select().from(banks).where(ne(banks.slug, MANUAL_BANK_SLUG)).all();

  if (bankRows.length === 0) {
    return new Response('No banks configured — add at least one bank before generating a Tasker export', { status: 422 });
  }

  // Item 6 — `?banks=slug1,slug2` narrows the export to a subset of
  // configured banks. Absent entirely (not just empty), all banks are
  // included — this is what keeps the endpoint backward compatible for any
  // existing caller that doesn't know about the param.
  const banksParam = url.searchParams.get('banks');
  let selectedBankRows = bankRows;
  if (banksParam !== null) {
    const requestedSlugs = new Set(
      banksParam.split(',').map((s) => s.trim()).filter(Boolean),
    );
    selectedBankRows = bankRows.filter((b) => requestedSlugs.has(b.slug));
  }
  if (selectedBankRows.length === 0) {
    return new Response('No banks configured — add at least one bank before generating a Tasker export', { status: 422 });
  }
  // Items 5/6 — CF Access is optional, not required: a set-one-but-not-the-
  // other config is almost certainly a mistake (not a deliberate LAN-only
  // choice), so that combination still 422s. Both blank generates a
  // LAN-only project with no CF-Access headers instead.
  const hasClientId = !!row?.cfAccessClientId;
  const hasClientSecret = !!row?.cfAccessClientSecret;
  if (hasClientId !== hasClientSecret) {
    return new Response('Cloudflare Access client_id and client_secret must both be set, or both left blank for a LAN-only export', { status: 422 });
  }
  if (!row?.retryTriggerBssid) {
    return new Response('A Wifi BSSID must be configured for the Retry task trigger first', { status: 422 });
  }

  const webhookUrl = row.webhookUrl || new URL('/api/webhook', url).toString();

  // Round 2 — `?dmetric=WIDTH,HEIGHT` query override lets the
  // owner test the dmetric hypothesis (see tasker-export.ts changelog)
  // immediately without waiting on a Settings UI field for it. The
  // persisted settings.taskerScreenDmetric value is the normal path once
  // (if) this is confirmed to matter.
  const dmetricOverride = url.searchParams.get('dmetric');
  if (dmetricOverride && !/^\d+(\.\d+)?,\d+(\.\d+)?$/.test(dmetricOverride)) {
    return new Response('dmetric query param must be "WIDTH,HEIGHT" in pixels (e.g. "1080.0,2273.0")', { status: 422 });
  }

  const xml = buildTaskerProject({
    banks: selectedBankRows.map((b) => ({ slug: b.slug, senderMatch: b.senderMatch })),
    webhookUrl,
    cfAccessClientId: row.cfAccessClientId || undefined,
    cfAccessClientSecret: row.cfAccessClientSecret || undefined,
    retryTriggerBssid: row.retryTriggerBssid,
    projectName: row.taskerProjectName || 'Ashkeeper',
    screenDmetric: dmetricOverride || row.taskerScreenDmetric || undefined,
  });

  // Item 5 — an explicit taskerExportFilename wins; otherwise fall back to a
  // computed default derived from the project name, not the old hardcoded
  // constant. taskerExportFilename is validated at settings-save time to
  // reject path separators, but taskerProjectName is not validated at all
  // (it wasn't a header sink before this change) — so both control chars and
  // quotes are stripped/escaped here, at the sink, rather than adding a
  // second input validator for taskerProjectName.
  const filename = (row.taskerExportFilename || `${row.taskerProjectName || 'Ashkeeper'}.prj.xml`)
    .replace(/[\x00-\x1f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');

  return new Response(xml, {
    status: 200,
    headers: {
      // charset=utf-8 made explicit (RFC 3023 leaves unlabeled application/xml
      // encoding fallback implementation-defined) — cheap defense-in-depth,
      // not confirmed as a cause of anything: the file we generate is already
      // valid UTF-8 with no BOM either way.
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
};
