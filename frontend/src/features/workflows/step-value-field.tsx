import { InfoIcon } from "@phosphor-icons/react";
import type { WorkflowStepValueType } from "@tz-ps-composer/sdk/generated/model/workflowStepValueType";
import { useId } from "react";
import { FieldControl } from "#/features/forms/field-message";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import { FieldError } from "#/ui/components/field";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "#/ui/components/hover-card";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { AttributeChangesField, ChangeField } from "./step-change-fields";
import { ExpressionField } from "./step-expression-field";
import { JsonField } from "./step-json-field";

// The className and the aria-* props FieldControl gives its one child. They belong on the
// element that takes focus, which is the trigger of a select and the box of an input.
interface FieldMarks {
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}

const NO_CONTROL =
	"This server describes the parameter with a type the editor cannot build a control for.";
const READS_A_NETWORK =
	"A step reads its network from the step before it, or from a network variable.";

export interface StepValueFieldProps {
	name: string;
	label: string;
	type: WorkflowStepValueType;
	value: unknown;
	onChange: (value: unknown) => void;
	// The names of the variables a reference may name. Without them a reference kind
	// shows a note alone, because a workflow with no variable has nothing to point at.
	references?: readonly string[];
	// Why the check refused this field, shown on its control.
	refusal?: string;
	// The framework an expression completes from, which a network variable names.
	framework?: string;
	// What the field means, shown on an information icon beside the label.
	hint?: string;
}

export function StepValueField(props: StepValueFieldProps) {
	const id = useId();
	const note = noteFor(props);
	if (note !== undefined) {
		return (
			<FieldRow
				id={id}
				label={props.label}
				hint={props.hint}
				isLabelled={false}
			>
				<p className="text-muted-foreground text-sm">{note}</p>
				{props.refusal !== undefined && (
					<FieldError>{props.refusal}</FieldError>
				)}
				<StuckReference {...props} />
			</FieldRow>
		);
	}
	return (
		<FieldRow
			id={id}
			label={props.label}
			hint={props.hint}
			isLabelled={isLabelled(props.type)}
		>
			<FieldControl error={props.refusal}>
				<StepValueControl {...props} id={id} />
			</FieldControl>
		</FieldRow>
	);
}

function StepValueControl({
	id,
	label,
	type,
	value,
	onChange,
	references,
	framework,
	refusal,
	...marks
}: StepValueFieldProps & { id: string }) {
	// FieldControl gives its one child the className and the aria-* props, and they belong
	// on the element that takes focus, or a refusal marks and describes nothing.
	void refusal;
	switch (type.kind) {
		case "boolean":
			return (
				<Checkbox
					{...marks}
					id={id}
					checked={value === true}
					onCheckedChange={(checked) => onChange(checked === true)}
				/>
			);
		case "integer":
		case "number":
			return (
				<Input
					{...marks}
					id={id}
					type="number"
					step={type.kind === "integer" ? 1 : "any"}
					value={typeof value === "number" ? value : ""}
					onChange={(event) =>
						onChange(readNumber(event.target.value, type.kind))
					}
				/>
			);
		case "enum":
			return (
				<EnumControl
					{...marks}
					id={id}
					label={label}
					values={type.allowed_values ?? []}
					value={value}
					onChange={onChange}
				/>
			);
		case "network_ref":
			return (
				<ReferenceControl
					{...marks}
					id={id}
					label={label}
					names={references ?? []}
					isOptional={type.is_optional}
					value={value}
					onChange={onChange}
				/>
			);
		case "expression":
			return (
				<ExpressionField
					id={id}
					framework={framework}
					value={value}
					onChange={onChange}
				/>
			);
		case "mapping":
		case "tuple":
		case "list":
			return <JsonField id={id} value={value} onChange={onChange} />;
		case "model":
			return (
				<ModelControl
					label={label}
					fields={type.fields ?? []}
					value={value}
					onChange={onChange}
				/>
			);
		case "bound_change":
			return (
				<ChangeField id={id} label={label} value={value} onChange={onChange} />
			);
		case "attribute_changes":
			return (
				<AttributeChangesField
					label={label}
					value={value}
					onChange={onChange}
				/>
			);
		default:
			return (
				<Input
					id={id}
					value={typeof value === "string" ? value : ""}
					onChange={(event) => onChange(event.target.value)}
				/>
			);
	}
}

function FieldRow({
	id,
	label,
	hint,
	isLabelled,
	children,
}: {
	id: string;
	label: string;
	hint?: string;
	// A group of controls is named by its own `aria-label`, so a `for` would name the wrong one.
	isLabelled: boolean;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center gap-1">
				{isLabelled ? (
					<Label htmlFor={id}>{label}</Label>
				) : (
					<p className="font-medium text-sm">{label}</p>
				)}
				<FieldHint label={label} hint={hint} />
			</div>
			{children}
		</div>
	);
}

function FieldHint({ label, hint }: { label: string; hint?: string }) {
	if (hint === undefined) {
		return null;
	}
	return (
		<HoverCard>
			<HoverCardTrigger
				render={
					<button
						type="button"
						aria-label={`What ${label} means`}
						className="text-muted-foreground hover:text-foreground"
					>
						<InfoIcon aria-hidden="true" className="size-4" />
					</button>
				}
			/>
			<HoverCardContent align="start">{hint}</HoverCardContent>
		</HoverCard>
	);
}

function EnumControl({
	id,
	label,
	values,
	value,
	onChange,
	...marks
}: FieldMarks & {
	id: string;
	label: string;
	values: readonly string[];
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	return (
		<Select
			value={typeof value === "string" ? value : null}
			onValueChange={(next) => next !== null && onChange(next)}
		>
			<SelectTrigger {...marks} aria-label={label} id={id}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{values.map((held) => (
					<SelectItem key={held} value={held}>
						{held}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function ModelControl({
	label,
	fields,
	value,
	onChange,
}: {
	label: string;
	fields: readonly { name: string; type: WorkflowStepValueType }[];
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	const held = (
		typeof value === "object" && value !== null ? value : {}
	) as Record<string, unknown>;
	return (
		<fieldset aria-label={label} className="flex flex-col gap-2">
			{fields.map((field) => (
				<StepValueField
					key={field.name}
					name={field.name}
					label={field.name}
					type={field.type}
					value={held[field.name] ?? null}
					onChange={(next) => onChange({ ...held, [field.name]: next })}
				/>
			))}
		</fieldset>
	);
}

// A reference the workflow no longer has a variable for keeps its control, or the step
// holds a name the modeller cannot see and cannot clear.
function noteFor({
	type,
	value,
	references,
}: StepValueFieldProps): string | undefined {
	// A variable holds a NetworkRef, and a `network` parameter takes the network itself,
	// so only a step before it can fill one.
	if (type.kind === "network") {
		return READS_A_NETWORK;
	}
	if (type.kind === "network_ref") {
		return (references ?? []).length === 0 && readReferenceName(value) === null
			? READS_A_NETWORK
			: undefined;
	}
	return type.kind === "unknown" ? NO_CONTROL : undefined;
}

/** A value the field draws no control for, which the modeller would otherwise be unable
 * to remove. A `network` parameter that names a variable is the case that happens. */
function StuckReference({ type, value, onChange }: StepValueFieldProps) {
	const held = readReferenceName(value);
	if (type.kind !== "network" || held === null) {
		return null;
	}
	return (
		<>
			<p className="text-muted-foreground text-sm">
				{`This field names the variable ${held}, which holds a reference and not a network.`}
			</p>
			<Button
				variant="outline"
				size="sm"
				className="self-start"
				onClick={() => onChange(null)}
			>
				Clear
			</Button>
		</>
	);
}

function readReferenceName(value: unknown): string | null {
	return (value as { $var?: string } | null)?.$var ?? null;
}

// A step such as `save` takes exactly one of two references, so an optional one must be
// clearable or both stay set.
const NO_REFERENCE = "\u0000none";

function ReferenceControl({
	id,
	label,
	names,
	isOptional,
	value,
	onChange,
	...marks
}: FieldMarks & {
	id: string;
	label: string;
	names: readonly string[];
	isOptional: boolean;
	value: unknown;
	onChange: (value: unknown) => void;
}) {
	const held = readReferenceName(value);
	const shown =
		held !== null && !names.includes(held) ? [...names, held] : names;
	return (
		<Select
			value={held}
			onValueChange={(next) => next !== null && onChange(readReference(next))}
		>
			<SelectTrigger {...marks} aria-label={label} id={id}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{isOptional && <SelectItem value={NO_REFERENCE}>None</SelectItem>}
				{shown.map((name) => (
					<SelectItem key={name} value={name}>
						{name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function readReference(name: string): unknown {
	return name === NO_REFERENCE ? null : { $var: name };
}

// Only a single control takes the label through `for`; a group names itself.
function isLabelled(type: WorkflowStepValueType): boolean {
	return !["model", "attribute_changes"].includes(type.kind);
}

function readNumber(text: string, kind: string): number | null {
	if (text === "") {
		return null;
	}
	const held = Number(text);
	return kind === "integer" ? Math.trunc(held) : held;
}
