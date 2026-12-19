// #277 — POST /api/manual-message validates the optional `ts` (the dialog's
// Date field) at the trust boundary. ingest() is mocked: nothing is written.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ingest = vi.fn(async () => ({ outcome: 'pending_triage', messageId: 1 }));
vi.mock('../../lib/pipeline.js', () => ({ ingest, BankNotFoundError: class extends Error {} }));
const { POST } = await import('./manual-message.js');

const call = (body: unknown) => POST({
  request: new Request('http://localhost/api/manual-message', { method: 'POST', body: JSON.stringify(body) }),
} as any) as Promise<Response>;
const base = { bank: 'example-bank', sms: 'Paid JOD 5' };

beforeEach(() => ingest.mockClear());

describe('POST /api/manual-message ts', () => {
  it('absent or empty: passes the "not filled" sentinel', async () => {
    for (const body of [base, { ...base, ts: '' }]) {
      expect((await call(body)).status).toBe(200);
      expect(ingest).toHaveBeenLastCalledWith({ ...base, ts: '' }, undefined, { isManual: true });
    }
  });

  it('a valid ts passes through unchanged', async () => {
    const ts = '2031-02-28T23:59:00+03:00';
    expect((await call({ ...base, ts })).status).toBe(200);
    expect(ingest).toHaveBeenLastCalledWith({ ...base, ts }, undefined, { isManual: true });
  });

  it.each([
    ['not a string', 12345],
    ['date only', '2031-02-01'],
    ['Z instead of an offset', '2031-02-01T10:00:00Z'],
    ['milliseconds', '2031-02-01T10:00:00.000+03:00'],
    ['no seconds', '2031-02-01T10:00+03:00'],
    ['Feb 30', '2031-02-30T10:00:00+03:00'],
    ['hour 24', '2031-02-01T24:00:00+03:00'],
    ['month 13', '2031-13-01T10:00:00+03:00'],
    ['trailing text', '2031-02-01T10:00:00+03:00x'],
  ])('rejects %s with 400 and never ingests', async (_label, ts) => {
    expect((await call({ ...base, ts })).status).toBe(400);
    expect(ingest).not.toHaveBeenCalled();
  });
});
