import { XIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import {
	type ClipboardEvent,
	type ComponentProps,
	type KeyboardEvent,
	useEffect,
	useId,
} from "react";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import { Button } from "#/ui/components/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "#/ui/components/input-group";
import { SheetRow } from "./sheet-field";

export const MOST_NAMES = 100;
export const NAME_INPUT_ID = "add-component-name";

export interface NameEntry {
	id: number;
	text: string;
}

// A comma is a thousands separator in a number, so it never splits names.
function pastedNames(event: ClipboardEvent<HTMLInputElement>) {
	const text = event.clipboardData.getData("text");
	if (!/[\r\n\t]/.test(text)) {
		return undefined;
	}
	event.preventDefault();
	return {
		text,
		lines: text
			.split(/[\r\n\t]+/)
			.map((line) => line.trim())
			.filter((line) => line !== ""),
	};
}

export function NamesField({
	names,
	errors,
	several,
	focus,
	onFocused,
	onChange,
	onAdd,
	onRemove,
	onPaste,
}: {
	names: readonly NameEntry[];
	errors: readonly (string | undefined)[];
	several: boolean;
	focus: number | undefined;
	onFocused: () => void;
	onChange: (index: number, text: string) => void;
	onAdd: (after: number) => void;
	onRemove: (index: number) => void;
	onPaste: (index: number, lines: readonly string[], text: string) => void;
}) {
	const prefix = useId();
	const single = names.length === 1;
	const inputId = (entry: NameEntry) =>
		single ? NAME_INPUT_ID : `${prefix}-${entry.id}`;

	useEffect(() => {
		if (focus === undefined) {
			return;
		}
		const entry = names.find((name) => name.id === focus);
		if (entry !== undefined) {
			document.getElementById(inputId(entry))?.focus();
		}
		onFocused();
	});

	const paste =
		(index: number) => (event: ClipboardEvent<HTMLInputElement>) => {
			const pasted = several ? pastedNames(event) : undefined;
			if (pasted !== undefined && pasted.lines.length > 0) {
				onPaste(index, pasted.lines, pasted.text);
			}
		};

	const after = several ? (
		names.length < MOST_NAMES ? (
			<Button
				type="button"
				variant="link"
				className="h-auto self-start p-0"
				onClick={() => onAdd(names.length - 1)}
			>
				Add another name
			</Button>
		) : (
			<p className="text-muted-foreground text-sm">
				The sheet adds up to {MOST_NAMES} names. Import a file for more.
			</p>
		)
	) : undefined;

	const first = names[0];
	if (single && first !== undefined) {
		const error = errors[0];
		return (
			<SheetRow
				label="Name"
				htmlFor={inputId(first)}
				required
				invalid={error !== undefined}
				after={after}
			>
				<MessageInput
					id={inputId(first)}
					error={error}
					value={first.text}
					onChange={(event) => onChange(0, event.target.value)}
					onPaste={paste(0)}
					aria-required
					className="h-7"
				/>
			</SheetRow>
		);
	}

	return (
		<SheetRow
			label="Names"
			htmlFor={first === undefined ? "" : inputId(first)}
			required
			// An invalid row reddens every name; each name marks only itself.
			invalid={false}
			after={after}
		>
			{names.map((entry, index) => {
				const error = errors[index];
				const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
					if (event.key !== "Enter") {
						return;
					}
					event.preventDefault();
					if (names.length < MOST_NAMES) {
						onAdd(index);
					}
				};
				return (
					<FieldControl key={entry.id} error={error} value={entry.text}>
						<RemovableInput
							id={inputId(entry)}
							aria-label={`Name ${index + 1}`}
							aria-required
							value={entry.text}
							onChange={(event) => onChange(index, event.target.value)}
							onKeyDown={onKeyDown}
							onPaste={paste(index)}
							removeLabel={`Remove name ${index + 1}`}
							onRemove={() => onRemove(index)}
						/>
					</FieldControl>
				);
			})}
		</SheetRow>
	);
}

// The group takes the class, so a warning colours its border; the input takes the
// aria props, so the message describes what has focus.
function RemovableInput({
	className,
	removeLabel,
	onRemove,
	...props
}: ComponentProps<"input"> & { removeLabel: string; onRemove: () => void }) {
	return (
		<InputGroup className={cn("h-7", className)}>
			<InputGroupInput {...props} className="h-full" />
			<InputGroupAddon align="inline-end">
				<InputGroupButton
					size="icon-xs"
					aria-label={removeLabel}
					onClick={onRemove}
				>
					<XIcon />
				</InputGroupButton>
			</InputGroupAddon>
		</InputGroup>
	);
}
