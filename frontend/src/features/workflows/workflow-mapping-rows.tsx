import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useId, useState } from "react";
import { readScalar } from "@/features/workflows/values";
import { Button } from "@/ui/button";
import { PlusIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";

// `key` is the text in the name box and `name` the key it writes; only a name that was
// typed is trimmed. `value` is what the row holds; only text typed into it is read again,
// and stays text when the entry held text other than "".
// A row added or whose name was typed empty is unnamed; an entry's empty key is a name.
type Row = {
	id: number;
	key: string;
	name: string;
	isUnnamed: boolean;
	isText: boolean;
	text: string;
	value: WorkflowValue;
};

let rowIds = 0;

const rowOf = (key: string, value: WorkflowValue, isUnnamed = false): Row => {
	rowIds += 1;
	return {
		id: rowIds,
		key,
		name: key,
		isUnnamed,
		isText: typeof value === "string" && value !== "",
		text: value === null ? "" : String(value),
		value,
	};
};

const rowsOf = (entries: Record<string, WorkflowValue>): Row[] =>
	Object.entries(entries).map(([key, value]) => rowOf(key, value));

// A row with no name is held here until it has one.
const entriesOf = (rows: readonly Row[]): Record<string, WorkflowValue> =>
	Object.fromEntries(
		rows.filter((row) => !row.isUnnamed).map((row) => [row.name, row.value]),
	);

// The later of two rows with one name, as its index; Object.fromEntries would drop one.
const isRepeated = (rows: readonly Row[], index: number) =>
	rows[index]?.isUnnamed === false &&
	rows.findIndex((row) => !row.isUnnamed && row.name === rows[index]?.name) !==
		index;

export function WorkflowMappingRows({
	label,
	entries,
	describedBy,
	onChange,
}: {
	label: string;
	describedBy?: string;
	entries: Record<string, WorkflowValue>;
	onChange: (entries: Record<string, WorkflowValue>) => void;
}) {
	const { t, i18n } = useLingui();
	const problemId = useId();
	const [rows, setRows] = useState(() => rowsOf(entries));
	const written = JSON.stringify(entries);
	const [seen, setSeen] = useState(written);
	if (seen !== written) {
		setSeen(written);
		if (
			rows.some((_, index) => isRepeated(rows, index)) ||
			JSON.stringify(entriesOf(rows)) !== written
		)
			setRows(rowsOf(entries));
	}
	const change = (next: Row[]) => {
		setRows(next);
		const entries = entriesOf(next);
		if (
			!next.some((_, index) => isRepeated(next, index)) &&
			JSON.stringify(entries) !== written
		)
			onChange(entries);
	};
	return (
		<div className="grid gap-1.5">
			{rows.map((row, index) => {
				const number = i18n.number(index + 1);
				return (
					<div key={row.id} className="grid gap-1">
						<div className="flex items-center gap-1.5">
							<Input
								aria-label={t`${label}, name ${number}`}
								aria-invalid={
									isRepeated(rows, index) ||
									describedBy !== undefined ||
									undefined
								}
								aria-describedby={
									[
										isRepeated(rows, index)
											? `${problemId}-${row.id}`
											: undefined,
										describedBy,
									]
										.filter((each) => each !== undefined)
										.join(" ") || undefined
								}
								value={row.key}
								spellCheck={false}
								className="font-mono"
								onChange={(event) =>
									change(
										rows.map((held, at) =>
											at === index
												? {
														...held,
														key: event.target.value,
														name: event.target.value.trim(),
														isUnnamed: event.target.value.trim() === "",
													}
												: held,
										),
									)
								}
							/>
							<Input
								aria-label={t`${label}, value ${number}`}
								aria-invalid={describedBy !== undefined || undefined}
								aria-describedby={describedBy}
								value={row.text}
								spellCheck={false}
								onChange={(event) => {
									const text = event.target.value;
									change(
										rows.map((held, at) =>
											at === index
												? {
														...held,
														text,
														value: held.isText ? text : readScalar(text),
													}
												: held,
										),
									);
								}}
							/>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={t`Remove row ${number} of ${label}`}
								onClick={() => change(rows.filter((_, at) => at !== index))}
							>
								<XIcon />
							</Button>
						</div>
						{isRepeated(rows, index) && (
							<p
								id={`${problemId}-${row.id}`}
								className="text-xs text-destructive"
							>
								{t`Another row is named ${row.name}.`}
							</p>
						)}
					</div>
				);
			})}
			<Button
				variant="ghost"
				size="sm"
				className="w-fit"
				onClick={() => setRows([...rows, rowOf("", "", true)])}
			>
				<PlusIcon />
				{t`Add a row`}
			</Button>
		</div>
	);
}
