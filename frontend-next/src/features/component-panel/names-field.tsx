import { useLingui } from "@lingui/react/macro";
import {
	type ClipboardEvent,
	type KeyboardEvent,
	useEffect,
	useId,
	useRef,
} from "react";
import { MOST_NAMES } from "@/features/component-panel/constants";
import { PanelRow } from "@/features/component-panel/panel-row";
import { Button } from "@/ui/button";
import { FieldError } from "@/ui/field";
import { XIcon } from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@/ui/input-group";

export interface NameEntry {
	id: number;
	text: string;
}

// A comma is a thousands separator in a number, so it never splits names.
function pastedLines(event: ClipboardEvent<HTMLInputElement>) {
	const text = event.clipboardData.getData("text");
	if (!/[\r\n\t]/.test(text)) return undefined;
	const lines = text
		.split(/[\r\n\t]+/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	if (lines.length === 0) return undefined;
	event.preventDefault();
	return lines;
}

export function NamesField({
	names,
	errors,
	focus,
	onFocused,
	onChange,
	onAdd,
	onRemove,
	onPaste,
}: {
	names: readonly NameEntry[];
	// Each name's error, as it should show now.
	errors: readonly (string | undefined)[];
	// The id of the name to focus after this render.
	focus: number | undefined;
	onFocused: () => void;
	onChange: (index: number, text: string) => void;
	onAdd: (after: number) => void;
	onRemove: (index: number) => void;
	onPaste: (index: number, lines: readonly string[]) => void;
}) {
	const { t, i18n } = useLingui();
	const prefix = useId();
	const selected = useRef(false);
	const inputId = (entry: NameEntry) => `${prefix}-${entry.id}`;
	const full = names.length >= MOST_NAMES;

	useEffect(() => {
		if (focus === undefined) return;
		const entry = names.find((name) => name.id === focus);
		if (entry !== undefined) document.getElementById(inputId(entry))?.focus();
		onFocused();
	});

	const inputProps = (entry: NameEntry, index: number, error?: string) => ({
		id: inputId(entry),
		value: entry.text,
		"aria-required": true,
		"aria-invalid": error !== undefined,
		"aria-describedby":
			error === undefined ? undefined : `${inputId(entry)}-error`,
		onChange: (event: { target: { value: string } }) =>
			onChange(index, event.target.value),
		onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
			if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
			event.preventDefault();
			if (!full) onAdd(index);
		},
		onPaste: (event: ClipboardEvent<HTMLInputElement>) => {
			const lines = pastedLines(event);
			if (lines !== undefined) onPaste(index, lines);
		},
	});

	const most = i18n.number(MOST_NAMES);
	const after = full ? (
		<p className="text-muted-foreground text-xs">
			{t`The panel adds up to ${most} names at a time. Split them into lists of ${most} or fewer.`}
		</p>
	) : (
		<Button
			type="button"
			variant="link"
			size="xs"
			className="h-auto self-start p-0"
			onClick={() => onAdd(names.length - 1)}
		>
			{t`Add another name`}
		</Button>
	);

	const [first] = names;
	if (first === undefined) return null;
	if (names.length === 1) {
		const [error] = errors;
		return (
			<div className="flex flex-col gap-1.5">
				<PanelRow id={inputId(first)} label={t`Name`} required error={error}>
					<InputGroup className="h-11.5 rounded-lg">
						<InputGroupInput
							{...inputProps(first, 0, error)}
							className="px-3"
							autoFocus
							onFocus={(event) => {
								if (selected.current) return;
								selected.current = true;
								event.currentTarget.select();
							}}
						/>
					</InputGroup>
				</PanelRow>
				{after}
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-1.5">
			<PanelRow id={inputId(first)} label={t`Names`} required group>
				{names.map((entry, index) => {
					const error = errors[index];
					const number = i18n.number(index + 1);
					return (
						<div key={entry.id} className="flex flex-col gap-1">
							<InputGroup variant="filled">
								<InputGroupInput
									{...inputProps(entry, index, error)}
									aria-label={t`Name ${number}`}
								/>
								<InputGroupAddon align="inline-end">
									<InputGroupButton
										size="icon-xs"
										aria-label={t`Remove name ${number}`}
										onClick={() => onRemove(index)}
									>
										<XIcon />
									</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							{error !== undefined && (
								<FieldError id={`${inputId(entry)}-error`} className="text-xs">
									{error}
								</FieldError>
							)}
						</div>
					);
				})}
				{after}
			</PanelRow>
		</div>
	);
}
