import { NavProvider, useNav } from "./app/nav";
import { ThemeProvider } from "./app/theme";
import { Sidebar } from "./shell/Sidebar";
import { FocusProvider } from "./features/focus/FocusContext";
import { AlarmHost } from "./features/alarms/AlarmHost";
import { TodayPage } from "./features/today/TodayPage";
import { TodosPage } from "./features/todos/TodosPage";
import { CalendarPage } from "./features/calendar/CalendarPage";
import { NotesPage } from "./features/notes/NotesPage";
import { FocusPage } from "./features/focus/FocusPage";
import { AlarmsPage } from "./features/alarms/AlarmsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { ContextMenuProvider } from "./app/contextMenu";
import { installAppLockdown } from "./app/appLockdown";

installAppLockdown();

function Screen() {
  const { route } = useNav();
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

export default function App() {
  return (
    <ThemeProvider>
      <NavProvider>
        <FocusProvider>
          <ContextMenuProvider>
            <div style={{ display: "flex", height: "100%" }}>
              <Sidebar />
              <main style={{ flex: 1, minWidth: 0, height: "100%" }}><Screen /></main>
            </div>
            <AlarmHost />
          </ContextMenuProvider>
        </FocusProvider>
      </NavProvider>
    </ThemeProvider>
  );
}
