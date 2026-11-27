import { useLingui } from "@lingui/react/macro";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { use, useState } from "react";
import type { DataGridEditorProps } from "@/components/data-grid";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { SeriesValueEditingContext } from "@/features/series/use-series-value-editing";

export interface SeriesValueRow {
	id: string;
	label: string;
	value: ExtendedFloat | undefined;
	// What an editor opens with: the typed text of an edited cell.
	text: string;
	state: "held" | "edited" | "invalid";
}

// Takes any text: one that is not a number is kept, shown red, and keeps Save off.
export function SeriesValueEditor({
	row,
	close,
	cell,
	range,
	typed,
}: DataGridEditorProps<SeriesValueRow>) {
	const { t } = useLingui();
	// The writes of the version and axis shown when the edit began, so a newer version
	// shown before it lands does not take it by position.
	const [editing] = useState(use(SeriesValueEditingContext));
	if (editing === undefined) return null;
	const { attribute, write, set, retry } = editing;
	const label = row.label;
	return (
		<TextCellEditor
			label={t`${attribute} at ${label}`}
			initial={row.text}
			typed={typed}
			numeric
			cell={cell}
			check={(text) => ({ value: text })}
			onCommit={(text) => {
				write({ [row.id]: text });
				return undefined;
			}}
			onCommitRange={
				range === undefined ? undefined : (text) => set(range, text)
			}
			onKeep={retry}
			close={(move) => close(move)}
		/>
	);
}
