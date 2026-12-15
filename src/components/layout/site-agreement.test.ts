import { describe, it, expect, beforeEach } from 'vitest';
import {
  STORAGE_KEY,
  readAgreementVisible,
  dismissAgreement,
  resetAgreementMemoryForTest
} from './site-agreement-storage';

describe('site-agreement storage fallback', () => {
  beforeEach(() => {
    resetAgreementMemoryForTest();
  });

  it('shows notice on first visit and hides after acceptance', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v)
    };

    expect(readAgreementVisible(storage)).toBe(true);
    dismissAgreement(storage);
    expect(map.get(STORAGE_KEY)).toBe('1');
    expect(readAgreementVisible(storage)).toBe(false);
  });

  it('keeps notice visible when storage reads throw and allows session dismissal when writes throw', () => {
    const blockedStorage = {
      getItem: () => {
        throw new Error('SecurityError: storage disabled');
      },
      setItem: () => {
        throw new Error('QuotaExceededError: storage disabled');
      }
    };

    // Blocked storage must still show the content notice instead of suppressing it
    expect(readAgreementVisible(blockedStorage)).toBe(true);

    // Dismissing falls back cleanly to session-only memory state without throwing
    expect(() => dismissAgreement(blockedStorage)).not.toThrow();
    expect(readAgreementVisible(blockedStorage)).toBe(false);
  });
});
