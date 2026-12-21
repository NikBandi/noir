import { NavProvider, useNav } from "./app/nav";
import { RepeatHost } from "./features/todos/RepeatHost";
import { LockInHost } from "./features/focus/FocusPage";
import { ThemeProvider } from "./app/theme";
import { Sidebar } from "./shell/Sidebar";
import { FocusProvider } from "./features/focus/FocusContext";
import { AlarmHost } from "./features/alarms/AlarmHost";
import { UpdateBanner } from "./features/updates/UpdateBanner";
import { TodayPage } from "./features/today/TodayPage";
import { TodosPage } from "./features/todos/TodosPage";
import { CalendarPage } from "./features/calendar/CalendarPage";
import { NotesPage } from "./features/notes/NotesPage";
import { FocusPage } from "./features/focus/FocusPage";
import { AlarmsPage } from "./features/alarms/AlarmsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { ContextMenuProvider } from "./app/contextMenu";
import { ShortcutsHost } from "./app/ShortcutsHost";
import { installAppLockdown } from "./app/appLockdown";
import { purgeOldTrash } from "./features/notes/repo";
import { MotionLevelProvider } from "./app/motionLevel";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { dur, ease, spring } from "./lib/motion";

installAppLockdown();
// Notes trash keeps 30 days.
purgeOldTrash().catch(console.error);

function ScreenFor({ route }: { route: ReturnType<typeof useNav>["route"] }) {
  switch (route) {
    case "today": return <TodayPage />;
    case "todos": return <TodosPage />;
    case "calendar": return <CalendarPage />;
    case "notes": return <NotesPage />;
    case "focus": return <FocusPage />;
    case "alarms": return <AlarmsPage />;
    case "settings": return <SettingsPage />;
  }
}

/**
 * Screen swap: the new screen rises in (opacity + 4px, no scale: scaling makes text/layout shimmer) while the old one fades out on top of
 * nothing — both absolutely stacked, so rapid nav clicks never queue (sync AnimatePresence, interruptible).
 */
function Screen() {
  const { route } = useNav();
  return (
    <AnimatePresence initial={false}>
      <ScreenLayer key={route} route={route} />
    </AnimatePresence>
  );
}

/** One stacked screen. While exiting it is inert + aria-hidden: focus leaves it and its elements get no clicks/keys during the fade. */
function ScreenLayer({ route }: { route: ReturnType<typeof useNav>["route"] }) {
  const present = useIsPresent();
  return (
    <motion.div
      inert={!present}
      aria-hidden={!present || undefined}
      data-screen-exiting={!present || undefined}
      style={{ position: "absolute", inset: 0, transformOrigin: "50% 0" }}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0, transition: { ...spring.default, opacity: { duration: dur.base, ease: ease.out } } }}
      exit={{ opacity: 0, transition: { duration: dur.quick * 0.8, ease: ease.out } }}
    >
      <ScreenFor route={route} />
    </motion.div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <MotionLevelProvider>
      <NavProvider>
        <FocusProvider>
          <ContextMenuProvider>
            <div style={{ display: "flex", height: "100%" }}>
              <Sidebar />
              <main style={{ flex: 1, minWidth: 0, height: "100%", position: "relative", overflow: "hidden" }}><Screen /></main>
            </div>
            <AlarmHost />
            <RepeatHost />
            <LockInHost />
            <UpdateBanner />
            <ShortcutsHost />
          </ContextMenuProvider>
        </FocusProvider>
      </NavProvider>
      </MotionLevelProvider>
    </ThemeProvider>
  );
}
