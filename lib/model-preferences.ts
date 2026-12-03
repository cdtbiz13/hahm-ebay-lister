"use client";

const SORT_KEY     = "listing-writer:sort-model";
// v2 (Dec 3, 2026): default moved to Sonnet 5.5 — a new key drops old saved
// Opus picks so every device starts on the new default.
const ANALYSIS_KEY = "listing-writer:analysis-model:v2";

export function getSortModel(): string | null {
  try {
    return window.localStorage.getItem(SORT_KEY);
  } catch {
    return null;
  }
}

export function saveSortModel(model: string): void {
  try {
    window.localStorage.setItem(SORT_KEY, model);
  } catch {
    /* private browsing — pref won't persist */
  }
}

export function getAnalysisModel(): string | null {
  try {
    return window.localStorage.getItem(ANALYSIS_KEY);
  } catch {
    return null;
  }
}

export function saveAnalysisModel(model: string): void {
  try {
    window.localStorage.setItem(ANALYSIS_KEY, model);
  } catch {
    /* private browsing — pref won't persist */
  }
}
