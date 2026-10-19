import { describe, it, expect } from 'vitest';
import { isFirefly401, withFireflyAuthAction } from './firefly-auth.js';
import { maskAmountsInText, AMOUNT_MASK } from './obfuscate.js';

const res = (v: string | null) => ({ headers: { get: () => v } });

describe('firefly 401 helper', () => {
  it('only the literal 401 header counts', () => {
    expect(isFirefly401(res('401'))).toBe(true);
    for (const v of ['0', '403', '422', null]) expect(isFirefly401(res(v))).toBe(false);
  });
  it('adds the action and keeps the base onClick', () => {
    const onClick = () => {};
    const o = withFireflyAuthAction(res('401'), { onClick });
    expect(o.onClick).toBe(onClick);
    expect(o.action?.label).toBe('Open Settings');
    expect(withFireflyAuthAction(res('500'), { onClick }).action).toBeUndefined();
  });
});

describe('maskAmountsInText on a Firefly-message error', () => {
  it('masks amounts inside the longer text, leaves the rest', () => {
    expect(maskAmountsInText('Firefly POST failed (422): The amount 12.500 is invalid.')).toBe(
      `Firefly POST failed (422): The amount ${AMOUNT_MASK} is invalid.`,
    );
  });
});
