export const STORAGE_KEY = 'obt-agreement-v1';
export const AGREEMENT_EVENT = 'obt-agreement-change';

// In-memory session fallback so strict/private browsers that block storage
// still show the notice once and allow dismissing it for the current session.
let dismissedInMemory = false;

export function resetAgreementMemoryForTest() {
  dismissedInMemory = false;
}

function defaultStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readAgreementVisible(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage()
): boolean {
  if (dismissedInMemory) return false;
  if (!storage) return true;
  try {
    return !storage.getItem(STORAGE_KEY);
  } catch {
    // Storage access blocked -> still display the notice and allow session dismissal
    return true;
  }
}

export function dismissAgreement(
  storage: Pick<Storage, 'setItem'> | null = defaultStorage()
) {
  dismissedInMemory = true;
  try {
    storage?.setItem(STORAGE_KEY, '1');
  } catch {
    // Storage writes blocked -> session-only dismissal remains in memory
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AGREEMENT_EVENT));
  }
}
