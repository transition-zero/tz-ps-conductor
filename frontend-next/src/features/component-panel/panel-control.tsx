import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { useRef } from "react";
import type { ReferenceNames } from "@/features/component-panel/use-reference-names";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import { resetLabel, shownDefault } from "@/features/components/utils";
import { Badge } from "@/ui/badge";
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
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@/ui/input-group";
import { Switch } from "@/ui/switch";

export interface PanelControlProps {
	id: string;
	field: FieldDescription;
	text: string;
	readOnly: boolean;
	disabled?: boolean;
	invalid?: boolean;
	describedBy?: string;
	// Names the control itself, in place of its row's label.
	label?: string;
	onText?: (text: string) => void;
	listed?: ReferenceNames;
	// A carrier's colour, null for a carrier with none; undefined for any other field.
	colour?: string | null;
	series?: boolean;
	curve?: unknown;
}

const numericOf = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

function ColourDot({ colour }: { colour: string | null }) {
	return (
		<InputGroupAddon align="inline-start">
			<span
				className="size-2.5 rounded-full bg-muted-foreground"
				style={colour === null ? undefined : { backgroundColor: colour }}
			/>
		</InputGroupAddon>
	);
}

export function PanelControl({
	id,
	field,
	text,
	readOnly,
	disabled,
	invalid,
	describedBy,
	label,
	onText,
	listed,
	colour,
	series = false,
	curve,
}: PanelControlProps) {
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	const measure = { numeric: numericOf(field), unit: field.unit };
	const toggle = useRef<HTMLDivElement>(null);
	if (series)
		return (
			<Badge variant="secondary" className="self-start">
				{t`Time series`}
			</Badge>
		);
	if (listed !== undefined && !readOnly)
		return (
			<ReferenceControl
				id={id}
				field={field}
				text={text}
				invalid={invalid}
				describedBy={describedBy}
				label={label}
				onText={onText}
				listed={listed}
				colour={colour}
			/>
		);
	if (field.value_type === "bool") {
		const reset = resetLabel(i18n, field);
		const required = field.required === true;
		const unset = !readOnly && required && text === "";
		return (
			<div ref={toggle} className="flex items-center gap-3">
				<Switch
					id={id}
					aria-labelledby={label === undefined ? `${id}-label` : undefined}
					aria-label={label}
					aria-describedby={
						[describedBy, unset ? `${id}-unset` : undefined]
							.filter(Boolean)
							.join(" ") || undefined
					}
					disabled={disabled}
					aria-invalid={invalid}
					aria-required={required || undefined}
					readOnly={readOnly}
					checked={text === "" ? Boolean(field.default) : text === "true"}
					onCheckedChange={(checked) => onText?.(String(checked))}
				/>
				{unset && (
					<span
						id={`${id}-unset`}
						className="text-muted-foreground text-sm"
					>{t`Not set`}</span>
				)}
				{!readOnly && !required && text !== "" && (
					<Button
						type="button"
						variant="link"
						size="xs"
						className="h-auto p-0"
						onClick={() => {
							onText?.("");
							toggle.current
								?.querySelector<HTMLElement>('[role="switch"]')
								?.focus();
						}}
					>
						{reset}
					</Button>
				)}
			</div>
		);
	}
	// An editable input says nothing of a missing default, which "none" would read as
	// a value already typed.
	const fallback = !readOnly
		? shownDefault(i18n, field)
		: field.default === null || field.default === undefined
			? t`none`
			: shown(field.default, measure);
	return (
		<InputGroup>
			{colour !== undefined && <ColourDot colour={colour} />}
			<InputGroupInput
				id={id}
				readOnly={readOnly}
				value={curve === undefined ? text : shown(curve, measure)}
				placeholder={fallback}
				aria-label={label}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				onChange={(event) => onText?.(event.target.value)}
			/>
			{field.unit && (
				<InputGroupAddon align="inline-end">
					<InputGroupText>{field.unit}</InputGroupText>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}

type EditableProps = Pick<
	PanelControlProps,
	"id" | "field" | "text" | "invalid" | "describedBy" | "label" | "onText"
>;

const TYPED = new Set<string>([
	"input-change",
	"input-paste",
	"item-press",
	"clear-press",
]);

function ReferenceControl({
	id,
	field,
	text,
	invalid,
	describedBy,
	label,
	onText,
	listed,
	colour,
}: EditableProps & { listed: ReferenceNames; colour?: string | null }) {
	const { t } = useLingui();
	const { kinds, sorted } = listed;
	return (
		<Combobox<string>
			items={sorted}
			value={sorted.includes(text) ? text : null}
			inputValue={text}
			// The text is the value: a name the list lacks stays when the list closes.
			onInputValueChange={(typed, { reason }) => {
				if (TYPED.has(reason)) onText?.(typed);
			}}
			onValueChange={(picked, { reason, allowPropagation }) => {
				if (reason === "escape-key") allowPropagation();
				else if (picked !== null) onText?.(picked);
			}}
		>
			<ComboboxInput
				id={id}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				aria-label={label}
				placeholder={t`Choose a ${kinds}`}
				className="w-full"
			>
				{colour !== undefined && <ColourDot colour={colour} />}
			</ComboboxInput>
			<ComboboxContent>
				<ComboboxEmpty>{t`No name matches.`}</ComboboxEmpty>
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
