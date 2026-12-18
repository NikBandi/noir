import { createContext, useContext, useState, type ReactNode } from "react";

export type Route = "today" | "todos" | "calendar" | "notes" | "focus" | "alarms" | "settings";

interface NavApi { route: Route; go: (r: Route) => void }
const NavContext = createContext<NavApi | null>(null);

export function NavProvider({ children }: { children: ReactNode }) {
  const [route, go] = useState<Route>("today");
  return <NavContext.Provider value={{ route, go }}>{children}</NavContext.Provider>;
}

export function useNav(): NavApi {
  const ctx = useContext(NavContext);
  if (!ctx) throw new Error("useNav outside NavProvider");
  return ctx;
}
