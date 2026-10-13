import { useState, useEffect } from 'preact/hooks';

// HDD-TODO #229 — backs the Category/Tags fields in the Edit-extracted-
// fields popup (ReviewTable/HistoryTable). Same fetch-once-on-mount,
// silently-empty-on-failure shape as useFireflyAccountLookup.ts — an empty
// list just means the AutoComplete/Select shows no suggestions yet, the
// field itself (allowCustom-equivalent) still works for typing a new value.
function useFireflyStringList(endpoint: string): string[] {
  const [list, setList] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then(async (res) => {
        if (cancelled || !res.ok) return;
        const values = await res.json() as string[];
        if (cancelled) return;
        setList(values);
      })
      .catch(() => { /* Firefly unreachable — list just stays empty */ });
    return () => { cancelled = true; };
  }, [endpoint]);

  return list;
}

export function useFireflyCategories(): string[] {
  return useFireflyStringList('/api/firefly-categories');
}

export function useFireflyTags(): string[] {
  return useFireflyStringList('/api/firefly-tags');
}
