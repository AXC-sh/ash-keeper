import { useState, useEffect } from 'preact/hooks';

// HDD-TODO #160 — backs the Category/Tags fields in the Edit-extracted-
// fields popup (ReviewTable/HistoryTable). Silently-empty-on-failure: an empty
// list just means the AutoComplete/Select shows no suggestions yet, the
// field itself (allowCustom-equivalent) still works for typing a new value.
//
// #268 — the offered list is Firefly's fetched values UNION the values saved in
// this page session (`remembered`), so a category/tag typed in one popup shows up
// in the next without a reload. rememberFireflyCategoryAndTags() adds to it and
// pings every mounted hook, which also refetches Firefly's list (the union keeps
// the remembered values, so nothing flashes empty meanwhile). Matching is
// case-sensitive (Set), same as the selects' own dedupe.
const CHANGED_EVENT = 'ashkeeper:firefly-categories-tags-changed';
const remembered = { '/api/firefly-categories': new Set<string>(), '/api/firefly-tags': new Set<string>() };

export function rememberFireflyCategoryAndTags(category: string | null | undefined, tags: string[] | null | undefined): void {
  const c = category?.trim();
  if (c) remembered['/api/firefly-categories'].add(c);
  for (const t of tags ?? []) if (t.trim()) remembered['/api/firefly-tags'].add(t.trim());
  if (c || tags?.length) window.dispatchEvent(new Event(CHANGED_EVENT));
}

function useFireflyStringList(endpoint: keyof typeof remembered): string[] {
  const [fetched, setFetched] = useState<string[]>([]);
  const [, bump] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = () => fetch(endpoint)
      .then(async (res) => {
        if (cancelled || !res.ok) return;
        const values = await res.json() as string[];
        if (!cancelled) setFetched(values);
      })
      .catch(() => { /* Firefly unreachable — list keeps what it has */ });
    const onChanged = () => { bump((n) => n + 1); void load(); };
    void load();
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => { cancelled = true; window.removeEventListener(CHANGED_EVENT, onChanged); };
  }, [endpoint]);

  return [...new Set([...fetched, ...remembered[endpoint]])];
}

export function useFireflyCategories(): string[] {
  return useFireflyStringList('/api/firefly-categories');
}

export function useFireflyTags(): string[] {
  return useFireflyStringList('/api/firefly-tags');
}
