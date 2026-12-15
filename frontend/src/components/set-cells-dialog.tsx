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
 * The control a selected column's type needs. `label` is the column's own name, and a
 * column with none is named here; `defaultText` and `kinds` are the parts of a
 * placeholder, which this file writes.
 */
export type SetCellsColumn =
	| { kind: "bool"; label?: string; initial: boolean }
	| { kind: "number"; label?: string; defaultText?: string; check?: Check }
	| {
			kind: "choices";
			label?: string;
			defaultText?: string;
			// One of the types the names come from, for a sentence.
			kinds?: string;
			// Undefined while the names are read.
			choices?: readonly string[];
			// A column of allowed values. Keyed by choice; a choice not in it shows as itself.
			labels?: ReadonlyMap<string, string>;
			// Whether the value must be one of the names, so Set waits for them.
			isNameRequired?: boolean;
			check?: Check;
	  }
	| {
			kind: "text";
			label?: string;
			defaultText?: string;
			// Refuses a paste the one-line input would change, such as text over several
			// lines, which it would join.
			pasteCheck?: Check;
	  };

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
	const label = column.label ?? t`Value`;
	const defaultText = column.kind === "bool" ? undefined : column.defaultText;
	const kinds = column.kind === "choices" ? column.kinds : undefined;
	const placeholder =
		defaultText !== undefined
			? t`default ${defaultText}`
			: kinds !== undefined
				? t`Choose a ${kinds}`
				: undefined;
	const counted = plural(cells, {
		one: "One value for the # selected cell.",
		other: "One value for the # selected cells.",
	});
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
				<DialogDescription>{counted}</DialogDescription>
			</DialogHeader>
			<form.Field name="text">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor={id}>{label}</Label>
						<SetCellsControl
							id={id}
							column={column}
							label={label}
							placeholder={placeholder}
							onEscape={onCancel}
							text={field.state.value}
							invalid={refusal !== undefined}
							describedBy={refusal === undefined ? undefined : `${id}-error`}
							onText={(text) => {
								setRefusal(undefined);
								field.handleChange(text);
							}}
							onRefuse={setRefusal}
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

const checkOf = (column: SetCellsColumn) =>
	column.kind === "number" || column.kind === "choices"
		? column.check
		: undefined;

// A value bound to the names cannot be judged before they arrive.
const namesUnread = (column: SetCellsColumn) =>
	column.kind === "choices" &&
	column.isNameRequired === true &&
	column.choices === undefined;

interface ControlProps {
	id: string;
	column: SetCellsColumn;
	label: string;
	placeholder: string | undefined;
	text: string;
	invalid: boolean;
	describedBy: string | undefined;
	onText: (text: string) => void;
	onRefuse: (why: string) => void;
	onEscape: () => void;
}

function SetCellsControl({
	column,
	onEscape,
	onRefuse,
	...props
}: ControlProps) {
	if (column.kind === "bool") return <BoolControl {...props} />;
	if (column.kind === "choices")
		return (
			<ChoicesControl
				{...props}
				onEscape={onEscape}
				choices={column.choices}
				labels={column.labels}
			/>
		);
	return (
		<TextControl
			{...props}
			numeric={column.kind === "number"}
			pasteCheck={column.kind === "text" ? column.pasteCheck : undefined}
			onRefuse={onRefuse}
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
}: Omit<ControlProps, "column" | "onEscape" | "onRefuse" | "placeholder">) {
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
	pasteCheck,
	onRefuse,
}: Omit<ControlProps, "column" | "onEscape"> & {
	numeric: boolean;
	pasteCheck: Check | undefined;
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
			onPaste={(event) => {
				const why = pasteCheck?.(event.clipboardData.getData("text/plain"));
				if (why === undefined) return;
				event.preventDefault();
				onRefuse(why);
			}}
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
	labels,
	placeholder,
}: Omit<ControlProps, "column" | "onRefuse"> & {
	choices: readonly string[] | undefined;
	labels?: ReadonlyMap<string, string>;
}) {
	const { t } = useLingui();
	const items = choices ?? [];
	const shown = (value: string) => labels?.get(value) ?? value;
	const byLabel = new Map(
		[...(labels ?? [])].map(([value, label]) => [label, value]),
	);
	// Base UI handles Escape itself: the open menu takes it to close, and the closed
	// input takes it to clear the pick. Neither reaches the dialog, so the dialog is
	// closed here instead, by the Escape the menu does not need.
	const isOpen = useRef(false);
	// What is typed stays as typed: shown as a label, a value that is also the start of
	// a label would turn into that label at the first keystroke.
	const [query, setQuery] = useState<string>();
	return (
		<Combobox<string>
			items={items}
			value={items.includes(text) ? text : null}
			inputValue={query ?? shown(text)}
			itemToStringLabel={shown}
			onOpenChange={(open) => {
				isOpen.current = open;
			}}
			onInputValueChange={(typed, { reason }) => {
				if (!TYPED.has(reason)) return;
				setQuery(typed);
				onText(byLabel.get(typed) ?? typed);
			}}
			onValueChange={(picked, { reason }) => {
				if (reason === "escape-key" || picked === null) return;
				setQuery(undefined);
				onText(picked);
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
					{choices === undefined
						? t`Loading…`
						: labels === undefined
							? t`No name matches.`
							: t`No value matches.`}
				</ComboboxEmpty>
				<ComboboxList>
					{(each: string) => (
						<ComboboxItem key={each} value={each}>
							{shown(each)}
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
