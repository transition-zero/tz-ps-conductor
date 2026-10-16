import { CalculatorIcon } from "@phosphor-icons/react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { spanOf, stepWords } from "#/features/networks/timesteps";
import { formatNumber } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
	InputGroupText,
} from "#/ui/components/input-group";
import { Label } from "#/ui/components/label";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "#/ui/components/popover";
import { ToggleGroup, ToggleGroupItem } from "#/ui/components/toggle-group";
import {
	calculateCost,
	significant,
	snapshotCount,
	unitChoices,
} from "./cost-calculation";
import {
	type FomKind,
	readRemembered,
	remember,
	SCALE_FACTORS,
	SCALES,
	type Scale,
} from "./remembered-inputs";

export interface CostCalculatorProps {
	framework: string;
	type: string;
	field: FieldDescription;
	current: string;
	overnightCostSet: boolean;
	// Present when the type has a length field; `km` is its value, typed or default.
	length?: { label: string; km: number };
	timesteps: readonly string[];
	onUse: (value: number) => void;
}

const SCALE_LABELS: Record<Scale, string> = {
	units: "Units",
	thousands: "Thousands",
	millions: "Millions",
};

const SCALE_WORDS: Record<Scale, string> = {
	units: "",
	thousands: "thousand ",
	millions: "million ",
};

// Empty is undefined; text that is not a number is NaN.
function readNumber(text: string, infinite = false): number | undefined {
	const trimmed = text.trim().replaceAll(",", "");
	if (trimmed === "") {
		return undefined;
	}
	if (infinite && /^(inf|infinity|∞)$/i.test(trimmed)) {
		return Number.POSITIVE_INFINITY;
	}
	return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)
		? Number(trimmed)
		: Number.NaN;
}

const shown = (value: number) => formatNumber(significant(value));

function withUnit(text: string, unit: string): string {
	return unit === "" ? text : `${text} ${unit}`;
}

function stepNote(timesteps: readonly string[]): string | undefined {
	if (timesteps.length < 2) {
		return undefined;
	}
	const span = spanOf(timesteps);
	if (span?.every === "1" && span.unit === "hours") {
		return undefined;
	}
	const axis =
		span === undefined
			? "The axis is irregular"
			: `The axis steps ${stepWords(span.every, span.unit)}`;
	return `${axis}, but PyPSA counts each timestep as one hour, so the horizon is ${formatNumber(timesteps.length)} / 8,760.`;
}

function Row({
	label,
	htmlFor,
	children,
}: {
	label: string;
	htmlFor?: string;
	children: ReactNode;
}) {
	return (
		<div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-2">
			{htmlFor === undefined ? (
				<span className="text-muted-foreground text-xs">{label}</span>
			) : (
				<Label htmlFor={htmlFor} className="font-normal text-xs">
					{label}
				</Label>
			)}
			{children}
		</div>
	);
}

function NumberInput({
	id,
	value,
	unit,
	invalid,
	onChange,
}: {
	id: string;
	value: string;
	unit: string;
	invalid: boolean;
	onChange: (value: string) => void;
}) {
	return (
		<InputGroup className="h-7">
			<InputGroupInput
				id={id}
				value={value}
				inputMode="decimal"
				aria-invalid={invalid}
				className="h-full text-end tabular-nums"
				onChange={(event) => onChange(event.target.value)}
			/>
			{unit !== "" && (
				<InputGroupAddon align="inline-end">
					<InputGroupText>{unit}</InputGroupText>
				</InputGroupAddon>
			)}
		</InputGroup>
	);
}

function Choice<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: T;
	options: readonly { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<ToggleGroup
			aria-label={label}
			className="h-7 gap-0 bg-muted p-[3px] text-muted-foreground"
			value={[value]}
			onValueChange={(next) => {
				const picked = options.find((option) => option.value === next[0]);
				if (picked !== undefined) {
					onChange(picked.value);
				}
			}}
		>
			{options.map((option) => (
				<ToggleGroupItem
					key={option.value}
					value={option.value}
					className="h-full rounded-md border border-transparent px-2 text-foreground/60 text-xs hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:text-muted-foreground dark:aria-pressed:border-input dark:aria-pressed:bg-input/30 dark:aria-pressed:text-foreground"
				>
					{option.label}
				</ToggleGroupItem>
			))}
		</ToggleGroup>
	);
}

export function CostCalculatorPanel({
	framework,
	type,
	field,
	current,
	overnightCostSet,
	length,
	timesteps,
	onUse,
}: CostCalculatorProps) {
	const id = useId();
	const choices = unitChoices(field.unit);
	const fieldPer = field.unit?.slice(field.unit.lastIndexOf("/") + 1) ?? "";
	const currency =
		field.unit?.includes("/") === true
			? field.unit.slice(0, field.unit.lastIndexOf("/"))
			: "";
	const [remembered] = useState(() => readRemembered(framework, type));
	const [overnight, setOvernight] = useState("");
	const [scale, setScale] = useState<Scale>(remembered?.scale ?? "units");
	const [per, setPer] = useState(
		() =>
			choices.find((choice) => choice.label === remembered?.per)?.label ??
			choices[0]?.label ??
			"",
	);
	const [rate, setRate] = useState(remembered?.rate ?? "");
	const [lifetime, setLifetime] = useState(remembered?.lifetime ?? "");
	const [fomKind, setFomKind] = useState<FomKind>(
		remembered?.fomKind ?? "percent",
	);
	const [fom, setFom] = useState(remembered?.fom ?? "");
	const [perKm, setPerKm] = useState(false);
	const [horizonOn, setHorizonOn] = useState(true);
	const note = useMemo(() => stepNote(timesteps), [timesteps]);

	const perFactor = choices.find((choice) => choice.label === per)?.factor ?? 1;
	const unitFactor = SCALE_FACTORS[scale] * perFactor;
	const enteredUnit =
		per === "" ? "" : `${SCALE_WORDS[scale]}${currency}/${per}`;
	const count = snapshotCount(timesteps);

	const values = {
		overnight: readNumber(overnight),
		rate: readNumber(rate),
		lifetime: readNumber(lifetime, true),
		fom: readNumber(fom) ?? 0,
	};
	const invalid = {
		overnight: Number.isNaN(values.overnight),
		rate: Number.isNaN(values.rate),
		lifetime: Number.isNaN(values.lifetime),
		fom: Number.isNaN(values.fom),
	};
	const firstInvalid = (
		[
			["overnight", "the overnight cost"],
			["rate", "the discount rate"],
			["lifetime", "the lifetime"],
			["fom", "FOM"],
		] as const
	).find(([key]) => invalid[key]);
	const result =
		firstInvalid === undefined &&
		values.overnight !== undefined &&
		values.rate !== undefined &&
		values.lifetime !== undefined
			? calculateCost({
					overnight: values.overnight,
					unitFactor,
					ratePercent: values.rate,
					lifetime: values.lifetime,
					fom:
						fomKind === "percent"
							? { percent: values.fom }
							: { amount: values.fom },
					...(perKm && length !== undefined ? { lengthKm: length.km } : {}),
					...(horizonOn ? { timesteps: count } : {}),
				})
			: undefined;
	const problem =
		firstInvalid !== undefined
			? `Enter a number for ${firstInvalid[1]}.`
			: result !== undefined && "error" in result
				? result.error
				: perKm && length !== undefined && !(length.km > 0)
					? `Set ${length.label} to use a cost per km; it is ${formatNumber(length.km)} km.`
					: undefined;
	const usable =
		result !== undefined && !("error" in result) && problem === undefined
			? result
			: undefined;

	const use = () => {
		if (usable === undefined) {
			return;
		}
		remember(framework, type, { scale, per, rate, lifetime, fomKind, fom });
		onUse(usable.value);
	};

	const currentValue = readNumber(current);
	const replaces =
		current.trim() === ""
			? undefined
			: currentValue === undefined || Number.isNaN(currentValue)
				? current
				: formatNumber(currentValue);
	const lifetimeWords =
		values.lifetime === Number.POSITIVE_INFINITY
			? "an infinite lifetime"
			: `${formatNumber(values.lifetime ?? 0)} years`;
	const unitLine = [
		...(scale === "units" ? [] : [SCALE_LABELS[scale]]),
		...(perFactor === 1 ? [] : [`${per} to ${fieldPer}`]),
	].join(", ");

	return (
		<div className="flex flex-col gap-2 text-sm">
			<Row label="Overnight cost" htmlFor={`${id}-overnight`}>
				<NumberInput
					id={`${id}-overnight`}
					value={overnight}
					unit={per === "" ? "" : `${currency}/${per}`}
					invalid={invalid.overnight}
					onChange={setOvernight}
				/>
			</Row>
			<Row label="Amount in">
				<Choice
					label="Amount in"
					value={scale}
					options={SCALES.map((value) => ({
						value,
						label: SCALE_LABELS[value],
					}))}
					onChange={setScale}
				/>
			</Row>
			{choices.length > 1 && (
				<Row label="Per">
					<Choice
						label="Per"
						value={per}
						options={choices.map((choice) => ({
							value: choice.label,
							label: choice.label,
						}))}
						onChange={setPer}
					/>
				</Row>
			)}
			<Row label="Discount rate" htmlFor={`${id}-rate`}>
				<NumberInput
					id={`${id}-rate`}
					value={rate}
					unit="%"
					invalid={invalid.rate}
					onChange={setRate}
				/>
			</Row>
			<Row label="Lifetime" htmlFor={`${id}-lifetime`}>
				<NumberInput
					id={`${id}-lifetime`}
					value={lifetime}
					unit="years"
					invalid={invalid.lifetime}
					onChange={setLifetime}
				/>
			</Row>
			<Row label="FOM" htmlFor={`${id}-fom`}>
				<div className="flex min-w-0 flex-col gap-1">
					<NumberInput
						id={`${id}-fom`}
						value={fom}
						unit={fomKind === "percent" ? "% a year" : `${enteredUnit} a year`}
						invalid={invalid.fom}
						onChange={setFom}
					/>
					<Choice
						label="FOM as"
						value={fomKind}
						options={[
							{ value: "percent", label: "% of overnight" },
							{ value: "amount", label: "Amount" },
						]}
						onChange={setFomKind}
					/>
				</div>
			</Row>
			{length !== undefined && (
				<div className="flex items-center gap-2">
					<Checkbox
						id={`${id}-per-km`}
						checked={perKm}
						onCheckedChange={(checked) => setPerKm(checked === true)}
					/>
					<Label htmlFor={`${id}-per-km`} className="font-normal text-xs">
						Per km
					</Label>
				</div>
			)}
			{usable !== undefined && values.overnight !== undefined && (
				<ul
					aria-label="Breakdown"
					className="flex flex-col gap-0.5 border-t pt-2 text-xs tabular-nums"
				>
					<Line label="Overnight cost">
						{withUnit(formatNumber(values.overnight), enteredUnit)}
					</Line>
					{unitFactor !== 1 && (
						<Line label={unitLine}>× {formatNumber(unitFactor)}</Line>
					)}
					<Line
						label={`Annuity, ${formatNumber(values.rate ?? 0)} % over ${lifetimeWords}`}
					>
						× {shown(usable.annuity)}
					</Line>
					{values.fom !== 0 && (
						<Line
							label={
								fomKind === "percent"
									? `FOM, ${formatNumber(values.fom)} % a year`
									: `FOM, ${withUnit(formatNumber(values.fom), enteredUnit)} a year`
							}
						>
							{withUnit(`+ ${shown(usable.fom)}`, field.unit ?? "")}
						</Line>
					)}
					<Line label="Annual cost">
						{withUnit(shown(usable.annual), field.unit ?? "")}
					</Line>
					{perKm && length !== undefined && (
						<Line label="Length">× {formatNumber(length.km)} km</Line>
					)}
					<li className="flex items-center justify-between gap-2">
						<span className="flex items-center gap-2">
							<Checkbox
								id={`${id}-horizon`}
								checked={horizonOn}
								onCheckedChange={(checked) => setHorizonOn(checked === true)}
							/>
							<Label htmlFor={`${id}-horizon`} className="font-normal text-xs">
								Model horizon
							</Label>
						</span>
						<span>
							{horizonOn ? `× ${formatNumber(count)} / 8,760` : "Annual"}
						</span>
					</li>
					<Line label={field.display_name} strong>
						{shown(usable.value)}
					</Line>
				</ul>
			)}
			<div className="flex flex-col gap-1 text-xs">
				{problem !== undefined && <p className="text-destructive">{problem}</p>}
				{overnightCostSet && (
					<p className="text-warning">
						Overnight Cost is set on this component, so PyPSA ignores the
						capital cost written here.
					</p>
				)}
				{timesteps.length === 0 && (
					<p className="text-warning">
						The network has no time axis, so PyPSA solves one snapshot and the
						horizon is 1 / 8,760.
					</p>
				)}
				{horizonOn && note !== undefined && (
					<p className="text-muted-foreground">{note}</p>
				)}
				<p className="text-muted-foreground">
					The rate and lifetime are used for this calculation only. They are not
					written, and the component's Lifetime is left as it is.
				</p>
			</div>
			<div className="flex items-center justify-end gap-2 border-t pt-2">
				{replaces !== undefined && (
					<span className="me-auto text-muted-foreground text-xs">
						Replaces {replaces}
					</span>
				)}
				<Button
					type="button"
					size="sm"
					disabled={usable === undefined}
					onClick={use}
				>
					Use
				</Button>
			</div>
		</div>
	);
}

function Line({
	label,
	strong = false,
	children,
}: {
	label: string;
	strong?: boolean;
	children: ReactNode;
}) {
	return (
		<li
			className={
				strong
					? "flex justify-between gap-2 border-t pt-1 font-medium"
					: "flex justify-between gap-2"
			}
		>
			<span className="text-muted-foreground">{label}</span>
			<span className="text-end">{children}</span>
		</li>
	);
}

export function CostCalculatorButton(props: CostCalculatorProps) {
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<InputGroupButton
						size="icon-xs"
						aria-label={`Calculate ${props.field.display_name}`}
					/>
				}
			>
				<CalculatorIcon />
			</PopoverTrigger>
			{/* React bubbles a click in the portal up to the trigger's parents, and an
			    InputGroupAddon there would move focus to its input. */}
			<PopoverContent
				align="end"
				className="w-84"
				onClick={(event) => event.stopPropagation()}
			>
				<PopoverTitle>Cost calculator</PopoverTitle>
				<CostCalculatorPanel
					{...props}
					onUse={(value) => {
						props.onUse(value);
						setOpen(false);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}
