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

export type ChangeKey = (typeof OPERATIONS)[number]["key"];

export type Change = Partial<Record<ChangeKey, unknown>>;

export const NEW_CHANGE: Change = { $set: null };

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
}: {
	id: string;
	label: string;
	value: unknown;
	onChange: (value: Change) => void;
}) {
	const held = readChange(value);
	const [key, operand] = Object.entries(held)[0] ?? ["$set", null];
	return (
		<div className="flex gap-2">
			<Select
				value={key}
				onValueChange={(next) =>
					next !== null && onChange({ [next]: operand } as Change)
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
				type="number"
				aria-label={`${label}, number`}
				value={typeof operand === "number" ? operand : ""}
				onChange={(event) =>
					onChange({
						[key]: readNumber(event.target.value),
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
	const held = readChanges(value);
	return (
		<fieldset aria-label={label} className="flex flex-col gap-2">
			{Object.entries(held).map(([attribute, change]) => (
				<AttributeRow
					key={attribute}
					attribute={attribute}
					change={change}
					onRename={(next) => onChange(withRenamed(held, attribute, next))}
					onChange={(next) => onChange({ ...held, [attribute]: next })}
					onRemove={() => onChange(without(held, attribute))}
				/>
			))}
			<Button
				variant="outline"
				size="sm"
				className="self-start"
				onClick={() => onChange({ ...held, "": NEW_CHANGE })}
			>
				Add an attribute
			</Button>
		</fieldset>
	);
}

function AttributeRow({
	attribute,
	change,
	onRename,
	onChange,
	onRemove,
}: {
	attribute: string;
	change: Change;
	onRename: (name: string) => void;
	onChange: (change: Change) => void;
	onRemove: () => void;
}) {
	return (
		<fieldset
			aria-label={attribute === "" ? "A new attribute" : attribute}
			className="flex items-end gap-2"
		>
			<div className="flex flex-col gap-1">
				<Label className="text-xs">Attribute</Label>
				<Input
					aria-label="Attribute"
					value={attribute}
					onChange={(event) => onRename(event.target.value)}
				/>
			</div>
			<ChangeField
				id={`change-${attribute}`}
				label={attribute === "" ? "A new attribute" : attribute}
				value={change}
				onChange={onChange}
			/>
			<Button variant="ghost" size="sm" onClick={onRemove}>
				Remove
			</Button>
		</fieldset>
	);
}

function readChanges(value: unknown): Record<string, Change> {
	if (typeof value !== "object" || value === null) {
		return {};
	}
	return Object.fromEntries(
		Object.entries(value).map(([name, held]) => [name, readChange(held)]),
	);
}

// A rename keeps the order of the rows, so the one being renamed does not jump.
function withRenamed(
	held: Record<string, Change>,
	attribute: string,
	name: string,
): Record<string, Change> {
	return Object.fromEntries(
		Object.entries(held).map(([key, change]) =>
			key === attribute ? [name, change] : [key, change],
		),
	);
}

function without(
	held: Record<string, Change>,
	attribute: string,
): Record<string, Change> {
	const { [attribute]: _removed, ...rest } = held;
	return rest;
}

function readNumber(text: string): number | null {
	return text === "" ? null : Number(text);
}
