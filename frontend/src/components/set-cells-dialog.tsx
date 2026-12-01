import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/combobox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Switch } from "@/ui/switch";

/** The control a selected column's type needs, and the name shown beside it. */
export type SetCellsColumn =
	| { kind: "bool"; label: string; initial: boolean }
	| {
			kind: "number";
			label: string;
			placeholder?: string;
			// The message that refuses the text, which holds the dialog open.
			check?: (text: string) => string | undefined;
	  }
	| {
			kind: "choices";
			label: string;
			placeholder?: string;
			// Undefined while the choices are read.
			choices?: readonly string[];
			// Whether the value must be one of the choices. Set then refuses any other
			// name, and waits while the choices are read.
			isNameRequired?: boolean;
	  }
	| { kind: "text"; label: string; placeholder?: string }
	// Columns of more than one type, which no single control fits.
	| { kind: "mixed" };

export interface SetCellsTarget {
	cells: number;
	column: SetCellsColumn;
}

export function SetCellsDialog({
	target,
	onClose,
	onSet,
}: {
	// What it sets; undefined while it is closed. The caller holds it in state, so the
	// dialog keeps one opening while it closes.
	target: SetCellsTarget | undefined;
	onClose: () => void;
	onSet: (text: string) => void;
}) {
	// The opening it was given, kept while it closes.
	const [shown, setShown] = useState(target);
	if (target !== undefined && target !== shown) setShown(target);
	return (
		<Dialog
			open={target !== undefined}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			onOpenChangeComplete={(open) => {
				if (!open) setShown(undefined);
			}}
		>
			<DialogContent>
				{shown !== undefined && (
					<SetCellsForm
						target={shown}
						onSet={(text) => {
							onSet(text);
							onClose();
						}}
						onCancel={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SetCellsForm({
	target: { cells, column },
	onSet,
	onCancel,
}: {
	target: SetCellsTarget;
	onSet: (text: string) => void;
	onCancel: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const [refusal, setRefusal] = useState<string>();
	const unnamed = t`No name matches.`;
	const refusalOf = (text: string) => {
		if (column.kind === "number") return column.check?.(text);
		if (column.kind !== "choices" || column.isNameRequired !== true)
			return undefined;
		const trimmed = text.trim();
		return trimmed === "" || column.choices?.includes(trimmed) !== false
			? undefined
			: unnamed;
	};
	const form = useForm({
		defaultValues: {
			text: column.kind === "bool" ? String(column.initial) : "",
		},
		onSubmit: ({ value }) => {
			const refused = refusalOf(value.text);
			if (refused === undefined) onSet(value.text);
			else setRefusal(refused);
		},
	});
	const label = column.kind === "mixed" ? t`Value` : column.label;
	const counted = plural(cells, {
		one: "One value for the # selected cell.",
		other: "One value for the # selected cells.",
	});
	const mixed = t`The selected columns are of more than one type, so the value is read as text.`;
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`Set selected cells`}</DialogTitle>
				<DialogDescription>
					{column.kind === "mixed" ? `${counted} ${mixed}` : counted}
				</DialogDescription>
			</DialogHeader>
			<form.Field name="text">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor={id}>{label}</Label>
						<SetCellsControl
							id={id}
							column={column}
							label={label}
							text={field.state.value}
							invalid={refusal !== undefined}
							describedBy={refusal === undefined ? undefined : `${id}-error`}
							onText={(text) => {
								setRefusal(undefined);
								field.handleChange(text);
							}}
						/>
						{refusal !== undefined && (
							<p
								id={`${id}-error`}
								role="alert"
								className="text-xs text-destructive"
							>
								{refusal}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<DialogFooter>
				<Button type="button" variant="ghost" size="lg" onClick={onCancel}>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={namesUnread(column)}>
					{t`Set`}
				</Button>
			</DialogFooter>
		</form>
	);
}

const namesUnread = (column: SetCellsColumn) =>
	column.kind === "choices" &&
	column.isNameRequired === true &&
	column.choices === undefined;

interface ControlProps {
	id: string;
	column: SetCellsColumn;
	label: string;
	text: string;
	invalid: boolean;
	describedBy: string | undefined;
	onText: (text: string) => void;
}

function SetCellsControl({ column, ...props }: ControlProps) {
	if (column.kind === "bool") return <BoolControl {...props} />;
	if (column.kind === "choices")
		return (
			<ChoicesControl
				{...props}
				choices={column.choices}
				placeholder={column.placeholder}
			/>
		);
	return (
		<TextControl
			{...props}
			numeric={column.kind === "number"}
			placeholder={column.kind === "mixed" ? undefined : column.placeholder}
		/>
	);
}

function BoolControl({
	id,
	label,
	text,
	invalid,
	describedBy,
	onText,
}: Omit<ControlProps, "column">) {
	return (
		<Switch
			id={id}
			aria-label={label}
			aria-invalid={invalid}
			aria-describedby={describedBy}
			checked={text === "true"}
			onCheckedChange={(checked) => onText(String(checked))}
		/>
	);
}

function TextControl({
	id,
	label,
	text,
	invalid,
	describedBy,
	onText,
	numeric,
	placeholder,
}: Omit<ControlProps, "column"> & {
	numeric: boolean;
	placeholder: string | undefined;
}) {
	return (
		<Input
			id={id}
			autoFocus
			aria-label={label}
			aria-invalid={invalid}
			aria-describedby={describedBy}
			value={text}
			placeholder={placeholder}
			className={cn("tabular-nums", numeric && "text-end")}
			onChange={(event) => onText(event.target.value)}
		/>
	);
}

// The names it offers are a suggestion: a name the list lacks is kept as it is typed,
// as the single-cell editor keeps it.
function ChoicesControl({
	id,
	label,
	text,
	invalid,
	describedBy,
	onText,
	choices,
	placeholder,
}: Omit<ControlProps, "column"> & {
	choices: readonly string[] | undefined;
	placeholder: string | undefined;
}) {
	const { t } = useLingui();
	const items = choices ?? [];
	return (
		<Combobox<string>
			items={items}
			value={items.includes(text) ? text : null}
			inputValue={text}
			onInputValueChange={(typed, { reason }) => {
				if (TYPED.has(reason)) onText(typed);
			}}
			// Escape stops at the menu, so it closes the menu and leaves the dialog open.
			onValueChange={(picked, { reason }) => {
				if (reason !== "escape-key" && picked !== null) onText(picked);
			}}
		>
			<ComboboxInput
				id={id}
				autoFocus
				aria-label={label}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				placeholder={placeholder}
				className="w-full"
			/>
			<ComboboxContent>
				<ComboboxEmpty>
					{choices === undefined ? t`Loading…` : t`No name matches.`}
				</ComboboxEmpty>
				<ComboboxList>
					{(each: string) => (
						<ComboboxItem key={each} value={each}>
							{each}
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

const TYPED = new Set<string>([
	"input-change",
	"input-paste",
	"item-press",
	"clear-press",
]);
