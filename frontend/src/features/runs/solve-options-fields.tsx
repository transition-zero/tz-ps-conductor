import {
	CaretRightIcon,
	PlusIcon,
	QuestionIcon,
	XIcon,
} from "@phosphor-icons/react";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model/solveOption";
import { cn } from "cn";
import { type ReactNode, useId, useState } from "react";
import { withFieldGroup } from "#/features/forms/app-form";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	Field,
	FieldContent,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import {
	blockedBy,
	type ChoiceValue,
	controlOf,
	isMainOption,
	optionLabel,
	problemOf,
	type RawRow,
	type SolveChoice,
	selectItems,
	shownValue,
} from "./solve-options";

interface OptionProps {
	option: SolveOption;
	value: ChoiceValue;
	touched: boolean;
	blocked: string | undefined;
	refusal: string | undefined;
	disabled: boolean;
	onChange: (value: ChoiceValue) => void;
}

export const SolveOptionsFields = withFieldGroup({
	defaultValues: {} as SolveChoice,
	props: {
		options: undefined as readonly SolveOption[] | undefined,
		failed: false,
		refusals: {} as Partial<Record<string, string>>,
		advanced: false,
		disabled: false,
		onAdvancedChange: (_open: boolean) => {},
		onEdit: (_name: string) => {},
	},
	render: function SolveOptionsFieldsRender({
		group,
		options,
		failed,
		refusals,
		advanced,
		disabled,
		onAdvancedChange,
		onEdit,
	}) {
		const advancedId = useId();
		if (options === undefined) {
			return (
				<p className="text-muted-foreground text-sm">
					{failed
						? "Could not read the solve options. Run solves with the defaults."
						: "Reading the solve options…"}
				</p>
			);
		}
		const main = options.filter((option) => isMainOption(option, options));
		const rest = options.filter((option) => !isMainOption(option, options));
		return (
			<group.Subscribe selector={(state) => state.values}>
				{(choice) => {
					const control = (option: SolveOption) => (
						<OptionField
							key={option.name}
							option={option}
							value={shownValue(option, choice)}
							touched={choice[option.name] !== undefined}
							blocked={blockedBy(option, options, choice)}
							refusal={refusals[option.name]}
							disabled={disabled}
							onChange={(value) => {
								onEdit(option.name);
								group.setFieldValue(option.name, value);
							}}
						/>
					);
					return (
						<div className="flex flex-col gap-2">
							<div className="grid grid-cols-2 gap-x-4 gap-y-2">
								{main.map(control)}
							</div>
							{rest.length > 0 && (
								<>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										className="self-start"
										aria-expanded={advanced}
										aria-controls={advancedId}
										onClick={() => onAdvancedChange(!advanced)}
									>
										<CaretRightIcon
											className={cn(
												"transition-transform",
												advanced && "rotate-90",
											)}
										/>
										Advanced
									</Button>
									{advanced && (
										<div
											id={advancedId}
											className="grid max-h-[45vh] grid-cols-2 gap-x-4 gap-y-3 overflow-y-auto pe-1"
										>
											{rest.map(control)}
										</div>
									)}
								</>
							)}
						</div>
					);
				}}
			</group.Subscribe>
		);
	},
});

/** A field's description behind a button beside its label, rather than a line under it. */
export function useHelp(label: string, description: string | undefined) {
	const id = useId();
	const [open, setOpen] = useState(false);
	if (description === undefined) {
		return { button: null, note: null };
	}
	return {
		button: (
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				aria-label={`About ${label}`}
				aria-expanded={open}
				aria-controls={id}
				onClick={() => setOpen(!open)}
			>
				<QuestionIcon />
			</Button>
		),
		note: open ? (
			<div
				id={id}
				role="note"
				className="rounded-md border bg-muted/50 px-2.5 py-2 text-muted-foreground text-sm"
			>
				{description}
			</div>
		) : null,
	};
}

function CheckboxField({
	id,
	label,
	help,
	message,
	checked,
	disabled,
	onChange,
	className,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: {
	id: string;
	label: string;
	help: ReactNode;
	message: ReactNode;
	checked: boolean;
	disabled: boolean;
	onChange: (checked: boolean) => void;
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	return (
		<Field
			orientation="horizontal"
			data-invalid={invalid === true}
			className={className}
		>
			<Checkbox
				id={id}
				aria-labelledby={`${id}-label`}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				checked={checked}
				disabled={disabled}
				onCheckedChange={(next) => onChange(next === true)}
			/>
			<FieldContent>
				<div className="flex items-center gap-1">
					<FieldLabel id={`${id}-label`} htmlFor={id}>
						{label}
					</FieldLabel>
					{help}
				</div>
				{message}
			</FieldContent>
		</Field>
	);
}

function OptionField(props: OptionProps) {
	const { option, value, touched, blocked, refusal, disabled } = props;
	const id = useId();
	const label = optionLabel([option], option.name);
	const error =
		refusal ??
		(touched && blocked === undefined ? problemOf(option, value) : undefined);
	const help = useHelp(label, option.description);
	const message = (
		<>
			{help.note}
			<FieldMessage description={blocked} />
		</>
	);
	const kind = controlOf(option);
	const off = disabled || blocked !== undefined;

	if (kind === "rows") {
		return (
			<div className="col-span-2">
				<FieldControl error={error} place="top-end">
					<RowsField
						{...props}
						disabled={off}
						label={label}
						help={help.button}
						message={message}
					/>
				</FieldControl>
			</div>
		);
	}
	if (kind === "checkbox") {
		return (
			<div className="col-span-2">
				<FieldControl error={error}>
					<CheckboxField
						id={id}
						label={label}
						help={help.button}
						message={message}
						checked={value === true}
						disabled={off}
						onChange={props.onChange}
					/>
				</FieldControl>
			</div>
		);
	}
	return (
		<Field data-invalid={error !== undefined} className="gap-1.5">
			<div className="flex items-center gap-1">
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				{help.button}
			</div>
			{kind === "select" ? (
				<Select
					value={String(value)}
					disabled={off}
					onValueChange={(next) => props.onChange(String(next ?? ""))}
					items={selectItems(option)}
				>
					<FieldControl error={error}>
						<SelectTrigger id={id} className="w-full">
							<SelectValue />
						</SelectTrigger>
					</FieldControl>
					<SelectContent>
						{selectItems(option).map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			) : (
				<FieldControl error={error}>
					<Input
						id={id}
						type={kind === "number" ? "number" : "text"}
						step={option.value_type === "integer" ? 1 : "any"}
						placeholder="Default"
						value={String(value)}
						disabled={off}
						onChange={(event) => props.onChange(event.target.value)}
					/>
				</FieldControl>
			)}
			{message}
		</Field>
	);
}

function RowsField({
	option,
	value,
	disabled,
	onChange,
	label,
	help,
	message,
	className,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: OptionProps & {
	label: string;
	help: ReactNode;
	message: ReactNode;
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	const rows = Array.isArray(value) ? value : [];
	const keysId = useId();
	const edit = (index: number, row: RawRow) =>
		onChange(rows.map((each, at) => (at === index ? row : each)));
	return (
		<FieldSet className={cn("gap-1.5", className)}>
			<FieldLegend variant="label" className="mb-0 flex items-center gap-1">
				{label}
				{help}
			</FieldLegend>
			{rows.map((row, index) => {
				const number = index + 1;
				return (
					// biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
					<div key={index} className="flex items-center gap-2">
						<Input
							aria-label={`Option name ${number}`}
							placeholder="Name"
							className="font-mono"
							aria-invalid={invalid}
							aria-describedby={describedBy}
							list={keysId}
							value={row.key}
							disabled={disabled}
							onChange={(event) =>
								edit(index, { ...row, key: event.target.value })
							}
						/>
						<Input
							aria-label={`Option value ${number}`}
							placeholder="Value"
							className="font-mono"
							aria-invalid={invalid}
							aria-describedby={describedBy}
							value={row.value}
							disabled={disabled}
							onChange={(event) =>
								edit(index, { ...row, value: event.target.value })
							}
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label={`Remove option ${number}`}
							disabled={disabled}
							onClick={() => onChange(rows.filter((_, at) => at !== index))}
						>
							<XIcon />
						</Button>
					</div>
				);
			})}
			<datalist id={keysId}>
				{(option.allowed_keys ?? []).map((key) => (
					<option key={key} value={key} />
				))}
			</datalist>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="self-start"
				disabled={disabled}
				onClick={() => onChange([...rows, { key: "", value: "" }])}
			>
				<PlusIcon />
				Add option
			</Button>
			{message}
		</FieldSet>
	);
}
