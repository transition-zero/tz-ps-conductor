import { useEffect, useState } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

// The JSON form writes a change as one key that names the operation.
const OPERATIONS = [
	{ key: "$set", label: "Set" },
	{ key: "$add", label: "Add" },
	{ key: "$scale", label: "Scale" },
] as const;

const IN_USE = "Another row already changes this attribute.";

export type ChangeKey = (typeof OPERATIONS)[number]["key"];

export type Change = Partial<Record<ChangeKey, unknown>>;

export const NEW_CHANGE: Change = { $set: null };

// A row keeps its own identity, so a rename does not remount it and lose the focus.
interface AttributeRowState {
	id: string;
	name: string;
	change: Change;
}

export function readChange(value: unknown): Change {
	const held = value as Change | null;
	const found = OPERATIONS.find(({ key }) => held?.[key] !== undefined);
	return found === undefined ? NEW_CHANGE : { [found.key]: held?.[found.key] };
}

export function ChangeField({
	id,
	label,
	value,
	onChange,
	// A Set of an attribute takes text as well as a number; every other operand is a number.
	takesText = false,
}: {
	id: string;
	label: string;
	value: unknown;
	onChange: (value: Change) => void;
	takesText?: boolean;
}) {
	const held = readChange(value);
	const [key, operand] = Object.entries(held)[0] ?? ["$set", null];
	const isText = takesText && key === "$set";
	return (
		<div className="flex gap-2">
			<Select
				value={key}
				onValueChange={(next) =>
					next !== null && onChange(buildChange(next, operand))
				}
			>
				<SelectTrigger aria-label={`${label}, change`} size="sm" id={id}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{OPERATIONS.map((operation) => (
						<SelectItem key={operation.key} value={operation.key}>
							{operation.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Input
				type={isText ? "text" : "number"}
				aria-label={`${label}, ${isText ? "value" : "number"}`}
				value={readOperand(operand, isText)}
				onChange={(event) =>
					onChange({
						[key]: isText ? event.target.value : readNumber(event.target.value),
					} as Change)
				}
			/>
		</div>
	);
}

export function AttributeChangesField({
	label,
	value,
	onChange,
}: {
	label: string;
	value: unknown;
	onChange: (value: Record<string, Change>) => void;
}) {
	const [rows, setRows] = useState<AttributeRowState[]>(() => readRows(value));
	// A change from outside, such as an Undo, writes each change into its row; the rows
	// stand while they hold the value, and while a duplicate name keeps them out of it.
	useEffect(() => {
		setRows((held) =>
			holdsDuplicate(held) || holdsAll(held, value)
				? held
				: readRows(value, held),
		);
	}, [value]);
	const change = (next: AttributeRowState[]) => {
		setRows(next);
		if (!holdsDuplicate(next)) {
			onChange(buildChanges(next));
		}
	};
	return (
		<fieldset aria-label={label} className="flex flex-col gap-2">
			{rows.map((row, index) => (
				<AttributeRow
					key={row.id}
					row={row}
					isTaken={isTaken(rows, index)}
					onRow={(next) =>
						change(rows.map((held, at) => (at === index ? next : held)))
					}
					onRemove={() => change(rows.filter((_held, at) => at !== index))}
				/>
			))}
			<Button
				variant="outline"
				size="sm"
				className="self-start"
				onClick={() => change([...rows, buildRow(rows)])}
			>
				Add an attribute
			</Button>
		</fieldset>
	);
}

function AttributeRow({
	row,
	isTaken,
	onRow,
	onRemove,
}: {
	row: AttributeRowState;
	isTaken: boolean;
	onRow: (row: AttributeRowState) => void;
	onRemove: () => void;
}) {
	const label = row.name === "" ? "A new attribute" : row.name;
	return (
		<fieldset aria-label={label} className="flex items-end gap-2">
			<div className="flex flex-col gap-1">
				<Label className="text-xs">Attribute</Label>
				<FieldControl error={isTaken ? IN_USE : undefined}>
					<Input
						aria-label="Attribute"
						value={row.name}
						onChange={(event) => onRow({ ...row, name: event.target.value })}
					/>
				</FieldControl>
			</div>
			<ChangeField
				id={`change-${row.id}`}
				label={label}
				value={row.change}
				onChange={(change) => onRow({ ...row, change })}
				takesText
			/>
			<Button variant="ghost" size="sm" onClick={onRemove}>
				Remove
			</Button>
		</fieldset>
	);
}

function readRows(
	value: unknown,
	held: readonly AttributeRowState[] = [],
): AttributeRowState[] {
	if (typeof value !== "object" || value === null) {
		return [];
	}
	return Object.entries(value).map(([name, change], at) => ({
		id: held[at]?.id ?? `row-${at}`,
		name,
		change: readChange(change),
	}));
}

function holdsAll(rows: readonly AttributeRowState[], value: unknown): boolean {
	return (
		JSON.stringify(buildChanges(rows)) ===
		JSON.stringify(buildChanges(readRows(value)))
	);
}

function buildRow(rows: readonly AttributeRowState[]): AttributeRowState {
	const taken = new Set(rows.map((row) => row.id));
	for (let count = rows.length; ; count += 1) {
		const id = `row-${count}`;
		if (!taken.has(id)) {
			return { id, name: "", change: NEW_CHANGE };
		}
	}
}

function buildChanges(
	rows: readonly AttributeRowState[],
): Record<string, Change> {
	return Object.fromEntries(rows.map((row) => [row.name, row.change]));
}

function isTaken(rows: readonly AttributeRowState[], index: number): boolean {
	const held = rows[index];
	if (held === undefined) {
		return false;
	}
	return rows.some((row, at) => at !== index && row.name === held.name);
}

function holdsDuplicate(rows: readonly AttributeRowState[]): boolean {
	return new Set(rows.map((row) => row.name)).size !== rows.length;
}

function buildChange(key: string, operand: unknown): Change {
	// Add and Scale take a number alone, so a text operand goes when the operation changes.
	const keeps = key === "$set" || typeof operand === "number";
	return { [key]: keeps ? operand : null } as Change;
}

function readOperand(operand: unknown, isText: boolean): string | number {
	if (isText) {
		return typeof operand === "string" || typeof operand === "number"
			? String(operand)
			: "";
	}
	return typeof operand === "number" ? operand : "";
}

function readNumber(text: string): number | null {
	return text === "" ? null : Number(text);
}
