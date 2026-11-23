import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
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
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";

export interface PanelControlProps {
	id: string;
	field: FieldDescription;
	text: string;
	readOnly: boolean;
	invalid?: boolean;
	describedBy?: string;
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
	invalid,
	describedBy,
	onText,
	listed,
	colour,
	series = false,
	curve,
}: PanelControlProps) {
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	const measure = { numeric: numericOf(field), unit: field.unit };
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
				onText={onText}
				listed={listed}
				colour={colour}
			/>
		);
	// A switch cannot show a required field that is not set, which a list can.
	if (field.value_type === "bool" && field.required === true && !readOnly)
		return (
			<RequiredBool
				id={id}
				field={field}
				text={text}
				invalid={invalid}
				describedBy={describedBy}
				onText={onText}
			/>
		);
	if (field.value_type === "bool") {
		const reset = resetLabel(i18n, field);
		return (
			<div className="flex items-center gap-3">
				<Switch
					id={id}
					aria-labelledby={`${id}-label`}
					aria-describedby={describedBy}
					aria-invalid={invalid}
					readOnly={readOnly}
					checked={text === "" ? Boolean(field.default) : text === "true"}
					onCheckedChange={(checked) => onText?.(String(checked))}
				/>
				{!readOnly && field.required !== true && text !== "" && (
					<Button
						type="button"
						variant="link"
						size="xs"
						className="h-auto p-0"
						onClick={() => onText?.("")}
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
	"id" | "field" | "text" | "invalid" | "describedBy" | "onText"
>;

const DEFAULT = "default";

function RequiredBool({
	id,
	text,
	invalid,
	describedBy,
	onText,
}: EditableProps) {
	const { t } = useLingui();
	const items = [
		{ value: "true", label: t`True` },
		{ value: "false", label: t`False` },
	];
	return (
		<Select
			value={text === "" ? DEFAULT : text}
			items={items}
			onValueChange={(value) =>
				onText?.(value === null || value === DEFAULT ? "" : value)
			}
		>
			<SelectTrigger
				id={id}
				aria-invalid={invalid}
				aria-required
				aria-describedby={describedBy}
				className="w-full"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{items.map((item) => (
					<SelectItem key={item.value} value={item.value}>
						{item.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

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
			onValueChange={(picked) => {
				if (picked !== null) onText?.(picked);
			}}
		>
			<ComboboxInput
				id={id}
				aria-invalid={invalid}
				aria-required={field.required === true || undefined}
				aria-describedby={describedBy}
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
