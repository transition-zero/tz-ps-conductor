import { create } from "zustand";

const STORAGE_KEY = "conductor.dismissed-runs";

// Undefined where storage cannot be read, so memory stands in.
function readStored(): string[] | undefined {
	try {
		const parsed: unknown = JSON.parse(
			localStorage.getItem(STORAGE_KEY) ?? "[]",
		);
		return Array.isArray(parsed)
			? parsed.filter((id) => typeof id === "string")
			: [];
	} catch {
		return undefined;
	}
}

// Set while the last write failed, so the stored list is behind this tab's memory.
let storedIsStale = false;

// Each change starts from the stored list, so a tab does not write back one it has
// not yet heard another tab change.
const latest = (ids: string[]) =>
	(storedIsStale ? undefined : readStored()) ?? ids;

type DismissedRuns = {
	ids: string[];
	dismiss: (ids: string[]) => void;
	/** Drops every id that is not among the finished runs the server still lists. */
	sweep: (finished: string[]) => void;
};

export const useDismissedRuns = create<DismissedRuns>((set) => ({
	ids: readStored() ?? [],
	dismiss: (ids) =>
		set((state) => ({ ids: [...new Set([...latest(state.ids), ...ids])] })),
	sweep: (finished) =>
		set((state) => {
			const held = latest(state.ids);
			const kept = held.filter((id) => finished.includes(id));
			return kept.length === held.length &&
				kept.length === state.ids.length &&
				kept.every((id) => state.ids.includes(id))
				? state
				: { ids: kept };
		}),
}));

useDismissedRuns.subscribe((state, previous) => {
	if (state.ids === previous.ids) return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state.ids));
		storedIsStale = false;
	} catch {
		storedIsStale = true;
	}
});

if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key !== STORAGE_KEY && event.key !== null) return;
		const stored = storedIsStale ? undefined : readStored();
		if (stored !== undefined) useDismissedRuns.setState({ ids: stored });
	});
