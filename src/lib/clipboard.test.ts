import { describe, it, expect, vi, afterEach } from 'vitest';
import { copyToClipboard } from './clipboard.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('copyToClipboard', () => {
  it('uses navigator.clipboard.writeText when available and succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const ok = await copyToClipboard('hello');

    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello');
  });

  it('falls back to document.execCommand when navigator.clipboard is undefined (HDD-TODO #129 — insecure/HTTP context)', async () => {
    // Mirrors a real plain-HTTP origin: the Clipboard API is only exposed
    // in secure contexts, so navigator.clipboard itself is undefined there
    // — not present with a rejecting writeText.
    vi.stubGlobal('navigator', {});

    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const execCommand = vi.fn().mockReturnValue(true);
    const fakeTextarea = { style: {}, focus: vi.fn(), select: vi.fn(), value: '' };
    const createElement = vi.fn().mockReturnValue(fakeTextarea);
    vi.stubGlobal('document', { createElement, body: { appendChild, removeChild }, execCommand });

    const ok = await copyToClipboard('fallback-value');

    expect(ok).toBe(true);
    expect(fakeTextarea.value).toBe('fallback-value');
    expect(appendChild).toHaveBeenCalledWith(fakeTextarea);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(removeChild).toHaveBeenCalledWith(fakeTextarea);
  });

  it('falls back to execCommand when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const execCommand = vi.fn().mockReturnValue(true);
    const fakeTextarea = { style: {}, focus: vi.fn(), select: vi.fn(), value: '' };
    const createElement = vi.fn().mockReturnValue(fakeTextarea);
    vi.stubGlobal('document', {
      createElement,
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand,
    });

    const ok = await copyToClipboard('value');

    expect(ok).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
  });

  it('returns false — not a silent throw — when both the modern API and the fallback are unavailable', async () => {
    // This is the exact failure mode the original #129 bug report
    // described: nothing available to copy with, and (before this fix) no
    // signal to the caller that anything went wrong.
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('document', {});

    const ok = await copyToClipboard('value');

    expect(ok).toBe(false);
  });

  it('returns false when execCommand itself reports failure', async () => {
    vi.stubGlobal('navigator', {});
    const execCommand = vi.fn().mockReturnValue(false);
    const fakeTextarea = { style: {}, focus: vi.fn(), select: vi.fn(), value: '' };
    vi.stubGlobal('document', {
      createElement: vi.fn().mockReturnValue(fakeTextarea),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
      execCommand,
    });

    const ok = await copyToClipboard('value');

    expect(ok).toBe(false);
  });
});
