import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useId, useRef, useState } from "react";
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

// The message that refuses the text, which holds the dialog open.
type Check = (text: string) => string | undefined;

/**
 * The control a selected column's type needs. `label` is the column's own name; a
 * column with none is named here.
 */
export type SetCellsColumn =
	| { kind: "bool"; label?: string; initial: boolean }
	| { kind: "number"; label?: string; placeholder?: string; check?: Check }
	| {
			kind: "choices";
			label?: string;
			placeholder?: string;
			// Undefined while the choices are read. Set waits for them while a check
			// needs them.
			choices?: readonly string[];
			check?: Check;
	  }
	| { kind: "text"; label?: string; placeholder?: string }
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
	const form = useForm({
		defaultValues: {
			text: column.kind === "bool" ? String(column.initial) : "",
		},
		onSubmit: ({ value }) => {
			const refused = checkOf(column)?.(value.text);
			if (refused === undefined) onSet(value.text);
			else setRefusal(refused);
		},
	});
	const label =
		(column.kind === "mixed" ? undefined : column.label) ?? t`Value`;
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
							onEscape={onCancel}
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
				<Button type="submit" size="lg" disabled={choicesUnread(column)}>
					{t`Set`}
				</Button>
			</DialogFooter>
		</form>
	);
}

const checkOf = (column: SetCellsColumn) =>
	column.kind === "number" || column.kind === "choices"
		? column.check
		: undefined;

// A check of a name needs the names, so Set waits for them.
const choicesUnread = (column: SetCellsColumn) =>
	column.kind === "choices" &&
	column.choices === undefined &&
	column.check !== undefined;

interface ControlProps {
	id: string;
	column: SetCellsColumn;
	label: string;
	text: string;
	invalid: boolean;
	describedBy: string | undefined;
	onText: (text: string) => void;
	onEscape: () => void;
}

function SetCellsControl({ column, onEscape, ...props }: ControlProps) {
	if (column.kind === "bool") return <BoolControl {...props} />;
	if (column.kind === "choices")
		return (
			<ChoicesControl
				{...props}
				onEscape={onEscape}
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
}: Omit<ControlProps, "column" | "onEscape">) {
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
}: Omit<ControlProps, "column" | "onEscape"> & {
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

// A name the menu does not hold is kept as it is typed, unless the column's own check
// refuses it.
function ChoicesControl({
	id,
	label,
	text,
	invalid,
	describedBy,
	onText,
	onEscape,
	choices,
	placeholder,
}: Omit<ControlProps, "column"> & {
	choices: readonly string[] | undefined;
	placeholder: string | undefined;
}) {
	const { t } = useLingui();
	const items = choices ?? [];
	// Base UI handles Escape itself: the open menu takes it to close, and the closed
	// input takes it to clear the pick. Neither reaches the dialog, so the dialog is
	// closed here instead, by the Escape the menu does not need.
	const isOpen = useRef(false);
	return (
		<Combobox<string>
			items={items}
			value={items.includes(text) ? text : null}
			inputValue={text}
			onOpenChange={(open) => {
				isOpen.current = open;
			}}
			onInputValueChange={(typed, { reason }) => {
				if (TYPED.has(reason)) onText(typed);
			}}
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
				onKeyDownCapture={(event) => {
					if (event.key === "Escape" && !isOpen.current) onEscape();
				}}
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
