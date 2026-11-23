import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import type { ReferenceNames } from "@/features/component-panel/use-reference-names";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import { Badge } from "@/ui/badge";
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

export function PanelControl({
	id,
	field,
	text,
	readOnly,
	invalid,
	describedBy,
	onText,
	colour,
	series = false,
	curve,
}: PanelControlProps) {
	const { t } = useLingui();
	const shown = useShownValue();
	const measure = { numeric: numericOf(field), unit: field.unit };
	if (series)
		return (
			<Badge variant="secondary" className="self-start">
				{t`Time series`}
			</Badge>
		);
	if (field.value_type === "bool")
		return (
			<Switch
				id={id}
				aria-labelledby={`${id}-label`}
				aria-describedby={describedBy}
				aria-invalid={invalid}
				readOnly={readOnly}
				checked={text === "" ? Boolean(field.default) : text === "true"}
				onCheckedChange={(checked) => onText?.(String(checked))}
			/>
		);
	const fallback =
		field.default === null || field.default === undefined
			? t`none`
			: shown(field.default, measure);
	return (
		<InputGroup>
			{colour !== undefined && (
				<InputGroupAddon align="inline-start">
					<span
						className="size-2.5 rounded-full bg-muted-foreground"
						style={colour === null ? undefined : { backgroundColor: colour }}
					/>
				</InputGroupAddon>
			)}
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
