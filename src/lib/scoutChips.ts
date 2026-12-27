// src/lib/scoutChips.ts
// Editable scout chip lists (SQL 247): one list of choices per chip section,
// shared by the whole program. A section with no saved list uses the app's
// original choices. Loaded once and shared by every chip section on screen;
// a change re-renders them all.

import { useEffect, useState } from "react";
import { supabase } from "./supabase";

type Lists = Record<string, string[]>;

let cache: Lists | null = null;
let loading: Promise<Lists> | null = null;
const listeners = new Set<(l: Lists) => void>();
const emit = () => { const c = cache ?? {}; listeners.forEach(f => f(c)); };

function load(): Promise<Lists> {
  if (cache) return Promise.resolve(cache);
  if (!loading) {
    loading = (async () => {
      const { data, error } = await supabase.from("scout_chip_lists").select("list_key, options");
      // Before SQL 247 (or offline): the original lists.
      cache = error ? {} : Object.fromEntries(((data ?? []) as { list_key: string; options: string[] }[]).map(r => [r.list_key, r.options ?? []]));
      loading = null;
      emit();
      return cache;
    })();
  }
  return loading;
}

/** The saved lists (null until loaded). */
export function useChipLists(): Lists | null {
  const [lists, setLists] = useState<Lists | null>(cache);
  useEffect(() => {
    listeners.add(setLists);
    load();
    return () => { listeners.delete(setLists); };
  }, []);
  return lists;
}

/** Save a section's whole list for the program. */
export async function saveChipList(listKey: string, options: string[]): Promise<string | null> {
  const clean = [...new Set(options.map(o => o.trim()).filter(Boolean))];
  const prev = cache?.[listKey];
  cache = { ...(cache ?? {}), [listKey]: clean };
  emit();
  const { data: { user } } = await supabase.auth.getUser();
  const { error } = await supabase.from("scout_chip_lists")
    .upsert({ list_key: listKey, options: clean, updated_by: user?.id ?? null, updated_at: new Date().toISOString() }, { onConflict: "program_id,list_key" });
  if (error) {
    // Put it back so the screen matches what's saved.
    const next = { ...(cache ?? {}) };
    if (prev) next[listKey] = prev; else delete next[listKey];
    cache = next; emit();
    return /scout_chip_lists/.test(error.message) ? "Run SQL 247 in Supabase first, then try again." : error.message;
  }
  return null;
}

/** "Reset to original": forget the saved list, back to the app's choices. */
export async function resetChipList(listKey: string): Promise<string | null> {
  const prev = cache?.[listKey];
  const next = { ...(cache ?? {}) };
  delete next[listKey];
  cache = next; emit();
  const { error } = await supabase.from("scout_chip_lists").delete().eq("list_key", listKey);
  if (error) {
    if (prev) { cache = { ...(cache ?? {}), [listKey]: prev }; emit(); }
    return error.message;
  }
  return null;
}
