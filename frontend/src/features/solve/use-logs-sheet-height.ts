import { create } from "zustand";
import { persist } from "zustand/middleware";

// null is half the window, whatever its size.
type LogsSheetHeight = { height: number | null };

export const useLogsSheetHeight = create<LogsSheetHeight>()(
	persist((): LogsSheetHeight => ({ height: null }), {
		name: "conductor:logs-sheet-height",
	}),
);
