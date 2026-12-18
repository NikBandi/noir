import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { focusCounts, listTodos, onTodosChanged, type Todo } from "./repo";

/**
 * Run `load` now, again after every todo mutation and whenever the window regains focus
 * (focus sessions finished elsewhere change the counts). `deps` re-run it too.
 * The Today screen uses it as: `useTodosQuery(() => listTodosDueOn(todayKey()), [])`.
 */
export function useTodosQuery<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | undefined>(undefined);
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

  return { data, error, loading: data === undefined && !error, reload, setData: setData as Dispatch<SetStateAction<T | undefined>> };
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
