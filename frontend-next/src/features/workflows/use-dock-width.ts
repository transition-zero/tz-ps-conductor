import { create } from "zustand";

const STORAGE_KEY = "conductor.workflow-dock-width";

export const DOCK_MIN_WIDTH = 280;

function readStored(): number | undefined {
	try {
		const width = Number(localStorage.getItem(STORAGE_KEY));
		return Number.isFinite(width) && width >= DOCK_MIN_WIDTH
			? width
			: undefined;
	} catch {
		return undefined;
	}
}

function writeStored(width: number | undefined) {
	try {
		if (width === undefined) localStorage.removeItem(STORAGE_KEY);
		else localStorage.setItem(STORAGE_KEY, String(width));
	} catch {
		// A browser that will not store keeps the width for this page only.
	}
}

interface DockWidthState {
	// Undefined is the design's own width, which follows the window.
	width: number | undefined;
	setWidth: (width: number | undefined) => void;
}

export const useDockWidth = create<DockWidthState>()((set) => ({
	width: readStored(),
	setWidth: (width) => {
		const held =
			width === undefined
				? undefined
				: Math.round(Math.max(DOCK_MIN_WIDTH, width));
		writeStored(held);
		set({ width: held });
	},
}));
