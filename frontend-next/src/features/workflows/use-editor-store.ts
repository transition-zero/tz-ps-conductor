import { create } from "zustand";
import type { IdNode, Place } from "@/features/workflows/form";

export type DockTab = "output" | "step" | "code" | "runs";

export interface RunRequest {
	upTo?: string;
	fromStepKey?: string;
	fromRunId?: string;
	askValues?: boolean;
}

interface EditorState {
	key: string | undefined;
	selectedId: string | undefined;
	// A node that takes the focus once it draws, after an add or a delete.
	focusId: string | undefined;
	dockTab: DockTab;
	// The run the canvas shows; none follows the newest.
	shownRunId: string | undefined;
	// The pass each loop shows, by its step key; none follows the newest.
	passes: Record<string, number>;
	// Each node's output under it, by id: true open, false closed, absent the default.
	outputs: Record<string, boolean>;
	// Where the step browser adds, by the key of the + it opened from.
	browser: { at: string; place: Place } | undefined;
	runRequest: RunRequest | undefined;
	// Whether a save met a newer version than the draft was built on.
	conflict: boolean;
	// The step ⌘C or ⌘X took, which ⌘V puts after the selected step.
	clipboard: IdNode | undefined;
	// The node being dragged to a new place.
	dragId: string | undefined;
	// A function just made, whose name the canvas asks for.
	namingFunction: string | undefined;
	// The step key of the node selected, which tells apart two open calls of a function.
	selectedKey: string | undefined;
	// An earlier saved version the canvas shows read only, in place of the draft.
	viewing: { versionId: string; number: number } | undefined;
	enter: (key: string) => void;
	select: (id: string | undefined, tab?: DockTab, key?: string) => void;
	choosePass: (loopKey: string, pass: number) => void;
	showRun: (runId: string | undefined) => void;
}

export const useEditorStore = create<EditorState>()((set) => ({
	key: undefined,
	selectedId: undefined,
	focusId: undefined,
	dockTab: "output",
	shownRunId: undefined,
	passes: {},
	outputs: {},
	browser: undefined,
	runRequest: undefined,
	conflict: false,
	clipboard: undefined,
	dragId: undefined,
	viewing: undefined,
	namingFunction: undefined,
	selectedKey: undefined,
	enter: (key) =>
		set((state) =>
			state.key === key
				? state
				: {
						key,
						selectedId: undefined,
						focusId: undefined,
						dockTab: "output",
						shownRunId: undefined,
						passes: {},
						outputs: {},
						browser: undefined,
						runRequest: undefined,
						conflict: false,
						viewing: undefined,
					},
		),
	select: (id, tab, key) =>
		set((state) => ({
			selectedId: id,
			selectedKey: key,
			dockTab: tab ?? state.dockTab,
		})),
	choosePass: (loopKey, pass) =>
		set((state) => ({ passes: { ...state.passes, [loopKey]: pass } })),
	showRun: (runId) => set({ shownRunId: runId, passes: {} }),
}));
