import { create } from "zustand";
import type { PickedPasses } from "@/features/workflows/run-keys";

interface WorkflowPasses {
	runId: string | undefined;
	picked: PickedPasses;
	/** Each step's card as Output last left it, shown or not. */
	openOutputs: Readonly<Record<string, boolean>>;
	openTable: { id: string; table: string } | undefined;
	/** Shows `pass` of the loop `loopKey`; picking the newest follows the newest again. */
	pick(runId: string, loopKey: string, pass: number, newest: number): void;
	/** Drops the picked passes and the open table when another run is shown. */
	showRun(runId: string | undefined): void;
	showOutput(id: string, isShown: boolean): void;
	openTableOf(id: string, table: string): void;
}

/** What the editor shows of its run's outputs: each loop's pass, and the open cards and table. */
export const useWorkflowPasses = create<WorkflowPasses>()((set) => ({
	runId: undefined,
	picked: {},
	openOutputs: {},
	openTable: undefined,
	pick: (runId, loopKey, pass, newest) =>
		set((state) => {
			const { [loopKey]: _, ...others } =
				state.runId === runId ? state.picked : {};
			return {
				runId,
				picked: pass === newest ? others : { ...others, [loopKey]: pass },
			};
		}),
	showRun: (runId) =>
		set((state) =>
			state.runId === runId
				? state
				: { runId, picked: {}, openTable: undefined },
		),
	showOutput: (id, isShown) =>
		set((state) => ({ openOutputs: { ...state.openOutputs, [id]: isShown } })),
	openTableOf: (id, table) => set({ openTable: { id, table } }),
}));
