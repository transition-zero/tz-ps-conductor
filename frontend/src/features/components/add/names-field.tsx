import { XIcon } from "@phosphor-icons/react";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	useEffect,
	useId,
} from "react";
import { FieldMessage } from "#/features/forms/field-message";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "#/ui/components/input-group";
import { SheetRow } from "./sheet-field";

export const MOST_NAMES = 100;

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
	return text
		.split(/[\r\n\t]+/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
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
	onPaste: (index: number, lines: readonly string[]) => void;
}) {
	const prefix = useId();
	const single = names.length === 1;
	const inputId = (entry: NameEntry) =>
		single ? "add-component-name" : `${prefix}-${entry.id}`;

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
			const lines = several ? pastedNames(event) : undefined;
			if (lines !== undefined && lines.length > 0) {
				onPaste(index, lines);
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
				hint="required"
				invalid={error !== undefined}
				message={{ error, value: first.text }}
				after={after}
			>
				{(describedBy) => (
					<Input
						id={inputId(first)}
						value={first.text}
						onChange={(event) => onChange(0, event.target.value)}
						onPaste={paste(0)}
						aria-invalid={error !== undefined}
						aria-describedby={describedBy}
						className="h-7"
					/>
				)}
			</SheetRow>
		);
	}

	return (
		<SheetRow
			label="Names"
			htmlFor={first === undefined ? "" : inputId(first)}
			hint="required"
			// An invalid row reddens every name; each name marks only itself.
			invalid={false}
			message={{}}
			after={after}
		>
			{() =>
				names.map((entry, index) => {
					const error = errors[index];
					const messageId = `${inputId(entry)}-message`;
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
						<div key={entry.id} className="flex flex-col gap-1">
							<InputGroup className="h-7">
								<InputGroupInput
									id={inputId(entry)}
									aria-label={`Name ${index + 1}`}
									value={entry.text}
									onChange={(event) => onChange(index, event.target.value)}
									onKeyDown={onKeyDown}
									onPaste={paste(index)}
									aria-invalid={error !== undefined}
									aria-describedby={messageId}
									className="h-full"
								/>
								<InputGroupAddon align="inline-end">
									<InputGroupButton
										size="icon-xs"
										aria-label={`Remove name ${index + 1}`}
										onClick={() => onRemove(index)}
									>
										<XIcon />
									</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							<div id={messageId} className="empty:hidden">
								<FieldMessage error={error} value={entry.text} compact />
							</div>
						</div>
					);
				})
			}
		</SheetRow>
	);
}
