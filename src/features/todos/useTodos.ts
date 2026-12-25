import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { focusCounts, listTodos, onTodosChanged, type Todo } from "./repo";

/**
 * Run `load` now, again after every todo mutation and whenever the window regains focus
 * (focus sessions finished elsewhere change the counts). `deps` re-run it too.
 * The Today screen uses it as: `useTodosQuery(() => listTodosDueOn(todayKey()), [])`.
 *
 * With `cacheKey`, the last result is kept in memory and a remount starts from it while the fresh load runs
 * (stale-while-revalidate). A screen then opens at its real size instead of empty and growing a frame later.
 */
const lastResult = new Map<string, unknown>();

export function useTodosQuery<T>(load: () => Promise<T>, deps: unknown[] = [], cacheKey?: string) {
  const [data, setDataState] = useState<T | undefined>(() => (cacheKey ? (lastResult.get(cacheKey) as T | undefined) : undefined));
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;
  // Every write, optimistic ones included, also refreshes the cache so a remount never shows an older state.
  const setData = useMemo<Dispatch<SetStateAction<T | undefined>>>(() => (next) => {
    setDataState((prev) => {
      const v = typeof next === "function" ? (next as (p: T | undefined) => T | undefined)(prev) : next;
      if (keyRef.current) { if (v === undefined) lastResult.delete(keyRef.current); else lastResult.set(keyRef.current, v); }
      return v;
    });
  }, []);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const v = await loadRef.current();
      if (mine === seq.current) { setData(v); setError(null); }
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    const off = onTodosChanged(() => void reload());
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => { off(); window.removeEventListener("focus", onFocus); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, ...deps]);

  return { data, error, loading: data === undefined && !error, reload, setData };
}

/** Every live todo plus its completed focus-session count. `setTodos` is for optimistic updates. */
export function useTodos() {
  const q = useTodosQuery(async () => {
    const [todos, counts] = await Promise.all([listTodos(), focusCounts().catch(() => ({}) as Record<string, number>)]);
    return { todos, counts };
  });
  const setTodos = useCallback((fn: (prev: Todo[]) => Todo[]) => {
    q.setData((d) => (d ? { ...d, todos: fn(d.todos) } : d));
  }, [q.setData]);
  return {
    todos: q.data?.todos ?? [],
    focusCounts: q.data?.counts ?? {},
    loading: q.loading,
    error: q.error,
    reload: q.reload,
    setTodos,
  };
}
