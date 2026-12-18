import { format } from "date-fns";

/** Local calendar date as 'YYYY-MM-DD' (the format of todos.due_date). */
export const toDateKey = (d: Date = new Date()) => format(d, "yyyy-MM-dd");
export const todayKey = () => toDateKey(new Date());
/** Start of local day in epoch ms. */
export const startOfDayMs = (d: Date = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
