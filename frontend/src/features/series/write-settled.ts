import type { SeriesAddress } from "@/features/drafts/series-draft";
import type { WriteOutcome } from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { withSeriesAs } from "./add-series";

/**
 * Resolves with how the draft write `run` starts settled; `run` answers the edit's
 * operation. A refused write is dropped by its operation, whatever was edited after it,
 * and the steps after it stay without it, so only a retry stays queued.
 */
export function writeSettled(
	project: string,
	network: string,
	// Names the series a refused write must leave out of later Undo steps; none where it
	// wrote components too, which clears them instead.
	address: SeriesAddress | readonly SeriesAddress[] | undefined,
	run: (settle: (outcome: WriteOutcome) => void) => number | undefined,
	// Keeps Undo where the write empties the draft, so the work it removed can come back.
	keepEmptied = false,
): Promise<WriteOutcome> {
	return new Promise((resolve) => {
		let operation: number | undefined;
		let outcome: WriteOutcome | undefined;
		const rollback = () => {
			if (outcome === "refused")
				useDraftUndo
					.getState()
					.dropStep(
						project,
						network,
						operation,
						address === undefined
							? undefined
							: (laters, before, now) =>
									(Array.isArray(address) ? address : [address]).reduce<
										ReturnType<typeof withSeriesAs>
									>(
										(mended, at) =>
											mended && withSeriesAs(mended, before, now, at),
										[...laters],
									),
					);
		};
		useDraftUndo.getState().undoable(
			project,
			network,
			() => {
				operation = run((settled) => {
					outcome = settled;
					resolve(settled);
					rollback();
				});
				return operation;
			},
			keepEmptied,
		);
		rollback();
	});
}
