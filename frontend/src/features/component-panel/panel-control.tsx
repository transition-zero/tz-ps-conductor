import { useLingui } from "@lingui/react/macro";
import type {
	FieldDescription,
	SolveOptionChoice,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useContext, useRef } from "react";
import { PopupContainer } from "@/components/popup-container";
import { BOXED } from "@/features/component-panel/constants";
import type { ReferenceNames } from "@/features/component-panel/use-reference-names";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import {
	choiceLabel,
	hasNoValue,
	resetLabel,
	shownDefault,
} from "@/features/components/utils";
import { cssColour } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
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
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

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
	// The plain size, for a control among several in one outline.
	compact?: boolean;
	multiline?: boolean;
	autoFocus?: boolean;
	// Drawn inside the control's box at its end, such as an action on the field, a little
	// below centre to clear the floating label's strip.
	end?: ReactNode;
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
	describedBy: rowDescribed,
	label,
	onText,
	listed,
	colour,
	series = false,
	curve,
	compact = false,
	multiline = false,
	autoFocus = false,
	end,
}: PanelControlProps) {
	// A control the row's label names takes the field's display name, which the label
	// holds only in its tooltip, as its description.
	const describedBy =
		[label === undefined ? `${id}-display` : undefined, rowDescribed]
			.filter(Boolean)
			.join(" ") || undefined;
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	const dot = field.name === "color" ? cssColour(text) : colour;
	const measure = { numeric: numericOf(field), unit: field.unit };
	const toggle = useRef<HTMLDivElement>(null);
	if (series)
		return (
			<div className={cn("flex items-center rounded-lg border px-3", BOXED)}>
				<Badge variant="secondary">{t`Time series`}</Badge>
			</div>
		);
	if (field.allowed_values != null && !readOnly)
		return (
			<ChoiceControl
				id={id}
				field={field}
				allowed={field.allowed_values}
				text={text}
				invalid={invalid}
				describedBy={describedBy}
				label={label}
				onText={onText}
				compact={compact}
				disabled={disabled}
				autoFocus={autoFocus}
				end={end}
			/>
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
				compact={compact}
			/>
		);
	if (field.value_type === "bool") {
		const reset = resetLabel(i18n, field);
		const required = field.required === true;
		const unset = !readOnly && required && text === "";
		return (
			<div
				ref={toggle}
				className={cn(
					"flex items-center gap-3",
					!compact && cn("rounded-lg border px-3", BOXED),
				)}
			>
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
				{end !== undefined && (
					<span className="ms-auto flex translate-y-1">{end}</span>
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
	const defaultText = !readOnly
		? shownDefault(i18n, field)
		: hasNoValue(field, field.default)
			? undefined
			: shown(field.default, measure);
	const fallback =
		defaultText !== undefined
			? t`default ${defaultText}`
			: readOnly
				? t`none`
				: undefined;
	if (multiline)
		return (
			<Textarea
				id={id}
				autoFocus={autoFocus}
				readOnly={readOnly}
				value={text}
				placeholder={fallback}
				aria-label={label}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				onChange={(event) => onText?.(event.target.value)}
				className={cn(
					"placeholder:text-foreground-faint/70 placeholder:italic",
					compact ? "min-h-8" : "min-h-11.5 rounded-lg px-3 py-3",
				)}
			/>
		);
	return (
		<InputGroup className={compact ? undefined : BOXED}>
			{dot !== undefined && <ColourDot colour={dot} />}
			<InputGroupInput
				id={id}
				autoFocus={autoFocus}
				readOnly={readOnly}
				value={curve === undefined ? text : shown(curve, measure)}
				placeholder={fallback}
				aria-label={label}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
				onChange={(event) => onText?.(event.target.value)}
				className={cn(
					"placeholder:text-foreground-faint/70 placeholder:italic",
					!compact && "px-3",
				)}
			/>
			{end !== undefined && (
				<InputGroupAddon align="inline-end" className="translate-y-1">
					{end}
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}

type EditableProps = Pick<
	PanelControlProps,
	| "id"
	| "field"
	| "text"
	| "invalid"
	| "describedBy"
	| "label"
	| "onText"
	| "compact"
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
	compact = false,
}: EditableProps & { listed: ReferenceNames; colour?: string | null }) {
	const { t, i18n } = useLingui();
	const container = useContext(PopupContainer);
	const { kinds, sorted } = listed;
	const defaultText = shownDefault(i18n, field);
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
				placeholder={
					defaultText === undefined
						? t`Choose a ${kinds}`
						: t`default ${defaultText}`
				}
				className={cn(
					"w-full",
					defaultText !== undefined &&
						"*:data-[slot=input-group-control]:placeholder:text-foreground-faint/70 *:data-[slot=input-group-control]:placeholder:italic",
					!compact && cn(BOXED, "*:data-[slot=input-group-control]:px-3"),
				)}
			>
				{colour !== undefined && <ColourDot colour={colour} />}
			</ComboboxInput>
			<ComboboxContent container={container}>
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

function ChoiceControl({
	id,
	field,
	allowed,
	text,
	invalid,
	describedBy,
	label,
	onText,
	compact = false,
	disabled,
	autoFocus,
	end,
}: EditableProps &
	Pick<PanelControlProps, "disabled" | "autoFocus" | "end"> & {
		allowed: readonly SolveOptionChoice[];
	}) {
	const { t, i18n } = useLingui();
	const defaultText = shownDefault(i18n, field);
	const items = allowed.map((each) => ({
		value: each.value,
		label: choiceLabel(each),
	}));
	return (
		<div className="relative">
			<Select<string>
				items={items}
				value={text === "" ? null : text}
				disabled={disabled}
				onValueChange={(picked) => onText?.(picked ?? "")}
			>
				<SelectTrigger
					id={id}
					autoFocus={autoFocus}
					aria-label={label}
					aria-invalid={invalid}
					aria-required={field.required === true || undefined}
					aria-describedby={describedBy}
					className={cn(
						"w-full",
						!compact && cn(BOXED, "rounded-lg px-3"),
						end !== undefined && "pe-14",
					)}
				>
					<SelectValue
						placeholder={
							defaultText === undefined ? undefined : t`default ${defaultText}`
						}
						className="data-placeholder:text-foreground-faint/70 data-placeholder:italic"
					/>
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
					{field.required !== true && text !== "" && (
						<SelectItem value={null}>{resetLabel(i18n, field)}</SelectItem>
					)}
				</SelectContent>
			</Select>
			{end !== undefined && (
				// Beside the trigger, not in it: an action is a button, and a button cannot
				// hold another.
				<span className="absolute inset-y-0 end-8 flex translate-y-1 items-center">
					{end}
				</span>
			)}
		</div>
	);
}
