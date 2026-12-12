import { useLingui } from "@lingui/react/macro";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useEffect, useState } from "react";
import { formatValue, readScalar } from "@/features/workflows/values";
import { Button } from "@/ui/button";
import { PlusIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";

type Row = { id: number; key: string; value: string };

let rowIds = 0;

const rowOf = (key: string, value: string): Row => {
	rowIds += 1;
	return { id: rowIds, key, value };
};

const rowsOf = (entries: Record<string, WorkflowValue>): Row[] =>
	Object.entries(entries).map(([key, value]) => rowOf(key, formatValue(value)));

// A row with no name is held here until it has one.
const entriesOf = (rows: readonly Row[]): Record<string, WorkflowValue> =>
	Object.fromEntries(
		rows
			.filter((row) => row.key.trim() !== "")
			.map((row) => [row.key.trim(), readScalar(row.value)]),
	);

/** A mapping of plain values as rows of a name and a value. */
export function WorkflowMappingRows({
	label,
	entries,
	onChange,
}: {
	label: string;
	entries: Record<string, WorkflowValue>;
	onChange: (entries: Record<string, WorkflowValue>) => void;
}) {
	const { t } = useLingui();
	const [rows, setRows] = useState(() => rowsOf(entries));
	useEffect(() => {
		setRows((held) =>
			JSON.stringify(entriesOf(held)) === JSON.stringify(entries)
				? held
				: rowsOf(entries),
		);
	}, [entries]);
	const change = (next: Row[]) => {
		setRows(next);
		onChange(entriesOf(next));
	};
	return (
		<div className="grid gap-1.5">
			{rows.map((row, index) => (
				<div key={row.id} className="flex items-center gap-1.5">
					<Input
						aria-label={t`${label}, name ${index + 1}`}
						value={row.key}
						spellCheck={false}
						className="font-mono"
						onChange={(event) =>
							change(
								rows.map((held, at) =>
									at === index ? { ...held, key: event.target.value } : held,
								),
							)
						}
					/>
					<Input
						aria-label={t`${label}, value ${index + 1}`}
						value={row.value}
						spellCheck={false}
						onChange={(event) =>
							change(
								rows.map((held, at) =>
									at === index ? { ...held, value: event.target.value } : held,
								),
							)
						}
					/>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Remove row ${index + 1} of ${label}`}
						onClick={() => change(rows.filter((_, at) => at !== index))}
					>
						<XIcon />
					</Button>
				</div>
			))}
			<Button
				variant="ghost"
				size="sm"
				className="w-fit"
				onClick={() => setRows([...rows, rowOf("", "")])}
			>
				<PlusIcon />
				{t`Add a row`}
			</Button>
		</div>
	);
}
