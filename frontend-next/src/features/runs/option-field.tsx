import { useLingui } from "@lingui/react/macro";
import type { AnyFieldApi } from "@tanstack/react-form";
import type {
	SolveOption,
	SolveOptionCondition,
} from "@tz-ps-composer/sdk/generated/model";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/ui/field";
import { InfoIcon, PlusIcon, XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { optionLabel, useBlockedNote, useValueWords } from "./option-words";
import { controlOf, type RawRow, UNCHOSEN } from "./solve-options";

export function Help({
	label,
	help,
}: {
	label: string;
	help: string | null | undefined;
}) {
	const { t } = useLingui();
	if (!help) return null;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={t`About ${label}`}
						className="flex text-muted-foreground hover:text-foreground"
					/>
				}
			>
				<InfoIcon className="size-3.5" />
			</TooltipTrigger>
			<TooltipContent className="max-w-xs">{help}</TooltipContent>
		</Tooltip>
	);
}

export function Choice({
	value,
	items,
	placeholder,
	disabled,
	className,
	onChange,
	...trigger
}: {
	value: string;
	items: { value: string; label: string }[];
	placeholder?: string;
	disabled?: boolean;
	onChange: (value: string) => void;
} & Omit<ComponentProps<typeof SelectTrigger>, "onChange">) {
	const empty = placeholder !== undefined && value === UNCHOSEN;
	return (
		<Select
			// Base UI shows the placeholder only for null.
			value={empty ? null : value}
			items={items}
			disabled={disabled}
			onValueChange={(next) => onChange(String(next ?? UNCHOSEN))}
		>
			<SelectTrigger
				className={cn(className, empty && "text-foreground-faint")}
				{...trigger}
			>
				<SelectValue placeholder={placeholder} />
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

function useItems(option: SolveOption) {
	const { t } = useLingui();
	const valueWords = useValueWords();
	const allowed =
		option.value_type === "boolean"
			? [
					{ value: "true", label: t`On` },
					{ value: "false", label: t`Off` },
				]
			: (option.allowed_values ?? []).map((each) => ({
					value: each,
					label: valueWords(each),
				}));
	return option.default == null
		? [{ value: UNCHOSEN, label: t`Default` }, ...allowed]
		: allowed;
}

export function OptionField({
	field,
	option,
	blocked,
	top = false,
}: {
	field: AnyFieldApi;
	option: SolveOption;
	blocked: SolveOptionCondition | undefined;
	top?: boolean;
}) {
	const { t } = useLingui();
	const blockedNote = useBlockedNote();
	const items = useItems(option);
	const label = optionLabel(option.name);
	const kind = controlOf(option);
	const off = blocked !== undefined;
	const invalid = !field.state.meta.isValid;
	const aria = {
		"aria-invalid": invalid,
		"aria-describedby":
			[off && `${field.name}-note`, invalid && `${field.name}-error`]
				.filter(Boolean)
				.join(" ") || undefined,
	};
	const notes = (
		<>
			{off && (
				<FieldDescription id={`${field.name}-note`}>
					{blockedNote(blocked)}
				</FieldDescription>
			)}
			{invalid && (
				<FieldError
					id={`${field.name}-error`}
					errors={field.state.meta.errors}
				/>
			)}
		</>
	);

	if (kind === "rows") {
		const rows: RawRow[] = field.state.value;
		const keys = option.allowed_keys ?? [];
		const edit = (index: number, row: RawRow) =>
			field.handleChange(rows.map((each, at) => (at === index ? row : each)));
		return (
			<FieldSet
				aria-labelledby={`${field.name}-label`}
				aria-describedby={aria["aria-describedby"]}
				className="gap-2"
			>
				<FieldLegend variant="label" className="flex items-center gap-1.5">
					<span id={`${field.name}-label`}>{label}</span>
					<Help label={label} help={option.description} />
				</FieldLegend>
				{rows.map((row, index) => {
					const number = index + 1;
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place
						<div key={index} className="flex items-center gap-1">
							{keys.length > 0 ? (
								<Choice
									aria-label={t`Option name ${number}`}
									value={row.key}
									items={keys.map((key) => ({ value: key, label: key }))}
									placeholder={t`Name`}
									disabled={off}
									className="min-w-0 flex-1"
									onChange={(key) => edit(index, { ...row, key })}
								/>
							) : (
								<Input
									aria-label={t`Option name ${number}`}
									placeholder={t`Name`}
									className="min-w-0 flex-1"
									value={row.key}
									disabled={off}
									onChange={(event) =>
										edit(index, { ...row, key: event.target.value })
									}
								/>
							)}
							<Input
								aria-label={t`Option value ${number}`}
								placeholder={t`Value`}
								className="w-25 shrink-0"
								value={row.value}
								disabled={off}
								onChange={(event) =>
									edit(index, { ...row, value: event.target.value })
								}
							/>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								aria-label={t`Remove option ${number}`}
								disabled={off}
								onClick={() =>
									field.handleChange(rows.filter((_, at) => at !== index))
								}
							>
								<XIcon />
							</Button>
						</div>
					);
				})}
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={off}
					className="self-start"
					onClick={() => field.handleChange([...rows, { key: "", value: "" }])}
				>
					<PlusIcon />
					{t`Add option`}
				</Button>
				{notes}
			</FieldSet>
		);
	}

	const control =
		kind === "switch" ? (
			<Switch
				id={field.name}
				checked={field.state.value}
				disabled={off}
				onCheckedChange={field.handleChange}
				{...aria}
			/>
		) : kind === "select" ? (
			<Choice
				id={field.name}
				value={field.state.value}
				items={items}
				disabled={off}
				className={top ? "w-full" : "w-30"}
				onChange={field.handleChange}
				{...aria}
			/>
		) : (
			<Input
				id={field.name}
				inputMode={kind === "number" ? "decimal" : "text"}
				placeholder={t`Default`}
				value={field.state.value}
				disabled={off}
				className="w-30"
				onBlur={field.handleBlur}
				onChange={(event) => field.handleChange(event.target.value)}
				{...aria}
			/>
		);
	const head = (
		<div className="flex items-center gap-1.5">
			<FieldLabel htmlFor={field.name}>{label}</FieldLabel>
			<Help label={label} help={option.description} />
		</div>
	);
	return top ? (
		<Field data-invalid={invalid} data-disabled={off}>
			{head}
			{control}
			{notes}
		</Field>
	) : (
		<Field orientation="horizontal" data-invalid={invalid} data-disabled={off}>
			<FieldContent>
				{head}
				{notes}
			</FieldContent>
			{control}
		</Field>
	);
}
