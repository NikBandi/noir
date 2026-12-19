/**
 * Quit guards: checks that run when the user quits Noir (tray Quit or closing the window), after the
 * strict-focus refusal in FocusContext. A guard returns true to allow quitting. A guard that needs to ask
 * the user must call quitDefer() first, since Rust otherwise quits after 2 s without an answer.
 */
type QuitGuard = () => Promise<boolean>;

const guards = new Set<QuitGuard>();

export function registerQuitGuard(g: QuitGuard): () => void {
  guards.add(g);
  return () => { guards.delete(g); };
}

export async function runQuitGuards(): Promise<boolean> {
  for (const g of guards) {
    try {
      if (!(await g())) return false;
    } catch (e) {
      console.error("[quit] guard failed", e);
    }
  }
  return true;
}
