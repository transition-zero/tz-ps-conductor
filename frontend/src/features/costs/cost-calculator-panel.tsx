import { CalculatorIcon } from "@phosphor-icons/react";
import type { FieldDescription } from "@tz-ps-composer/sdk/generated/model/fieldDescription";
import { cn } from "cn";
import { type ReactNode, useId, useMemo, useState } from "react";
import { withoutGrouping } from "#/features/components/grid/values";
import { FieldControl } from "#/features/forms/field-message";
import { axisStep, stepWords } from "#/features/networks/timesteps";
import { formatNumber } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	InputGroup,
	InputGroupAddon,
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
	type CostInputs,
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

interface SharedProps {
	framework: string;
	type: string;
	field: FieldDescription;
	timesteps: readonly string[];
}

export interface CostCalculatorProps extends SharedProps {
	current: string;
	overnightCostSet: boolean;
	// Present when the type has a length field; `km` is its value, typed or default.
	length?: { label: string; km: number };
	onUse: (value: number) => void;
}

// A row the calculator may write; `skip` is why it may not.
export interface BulkRow {
	key: string;
	lengthKm: number;
	lengthSet: boolean;
	overnightCostSet: boolean;
	skip?: string;
}

export interface BulkWrite {
	key: string;
	value: number;
}

// `lengthLabel` is present when the type has a length field.
export interface BulkCostCalculatorProps extends SharedProps {
	rows: readonly BulkRow[];
	lengthLabel?: string;
	onApply: (writes: readonly BulkWrite[]) => void;
}

type Target =
	| { kind: "one"; props: Omit<CostCalculatorProps, keyof SharedProps> }
	| { kind: "many"; props: Omit<BulkCostCalculatorProps, keyof SharedProps> };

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
	const trimmed = text.trim();
	if (trimmed === "") {
		return undefined;
	}
	if (infinite && /^(inf|infinity|∞)$/i.test(trimmed)) {
		return Number.POSITIVE_INFINITY;
	}
	const digits = withoutGrouping(trimmed);
	return digits !== undefined &&
		/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(digits)
		? Number(digits)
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
	const span = axisStep(timesteps);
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
	label,
	className,
	"aria-describedby": describedBy,
	onChange,
}: {
	id: string;
	value: string;
	unit: string;
	invalid: boolean;
	label?: string;
	className?: string;
	"aria-invalid"?: boolean | "true" | "false";
	"aria-describedby"?: string;
	onChange: (value: string) => void;
}) {
	return (
		<InputGroup className={cn("h-7", className)}>
			<InputGroupInput
				id={id}
				value={value}
				inputMode="decimal"
				aria-invalid={invalid}
				aria-describedby={describedBy}
				aria-label={label}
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
	timesteps,
	...props
}: CostCalculatorProps) {
	return (
		<Calculator
			shared={{ framework, type, field, timesteps }}
			target={{ kind: "one", props }}
		/>
	);
}

export function BulkCostCalculatorPanel({
	framework,
	type,
	field,
	timesteps,
	...props
}: BulkCostCalculatorProps) {
	return (
		<Calculator
			shared={{ framework, type, field, timesteps }}
			target={{ kind: "many", props }}
		/>
	);
}

function Calculator({
	shared: { framework, type, field, timesteps },
	target,
}: {
	shared: SharedProps;
	target: Target;
}) {
	const id = useId();
	const one = target.kind === "one" ? target.props : undefined;
	const many = target.kind === "many" ? target.props : undefined;
	const length = one?.length;
	const lengthLabel = one?.length?.label ?? many?.lengthLabel;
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
	const inputs: CostInputs | undefined =
		firstInvalid === undefined &&
		values.overnight !== undefined &&
		values.rate !== undefined &&
		values.lifetime !== undefined
			? {
					overnight: values.overnight,
					unitFactor,
					rate: values.rate,
					lifetime: values.lifetime,
					fom:
						fomKind === "percent"
							? { percent: values.fom }
							: { amount: values.fom },
					...(perKm && length !== undefined ? { lengthKm: length.km } : {}),
					...(horizonOn ? { timesteps: count } : {}),
				}
			: undefined;
	const result = inputs === undefined ? undefined : calculateCost(inputs);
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

	const plan =
		many === undefined
			? undefined
			: planBulk(many.rows, usable === undefined ? undefined : inputs, {
					perKm: perKm && lengthLabel !== undefined,
					value: usable?.value,
					lengthLabel: lengthLabel ?? "",
				});
	const overnightSetCount =
		many?.rows.filter((row) => row.overnightCostSet).length ?? 0;
	const canUse =
		many === undefined
			? usable !== undefined
			: plan !== undefined && plan.writes.length > 0;

	const use = () => {
		if (!canUse) {
			return;
		}
		remember(framework, type, { scale, per, rate, lifetime, fomKind, fom });
		if (one !== undefined && usable !== undefined) {
			one.onUse(usable.value);
		} else if (many !== undefined && plan !== undefined) {
			many.onApply(plan.writes);
		}
	};

	const current = one?.current ?? "";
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
				<FieldControl
					warning={
						values.rate !== undefined && values.rate > 1
							? `${formatNumber(values.rate)} is ${formatNumber(values.rate * 100)} %. For 5 %, enter 0.05.`
							: undefined
					}
				>
					<NumberInput
						id={`${id}-rate`}
						value={rate}
						unit="per unit"
						label="Discount rate (per unit)"
						invalid={invalid.rate}
						onChange={setRate}
					/>
				</FieldControl>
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
			{lengthLabel !== undefined && (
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
						label={`Annuity, ${formatNumber(values.rate ?? 0)} over ${lifetimeWords}`}
					>
						× {shown(usable.annuity)}
					</Line>
					{values.fom !== 0 && (
						<Line label="FOM">
							{fomKind === "percent"
								? `${formatNumber(values.fom)} % a year`
								: `${withUnit(formatNumber(values.fom), enteredUnit)} a year`}
						</Line>
					)}
					<Line label="Annual cost">
						{withUnit(shown(usable.annual), field.unit ?? "")}
					</Line>
					{perKm && length !== undefined && (
						<Line label="Length">× {formatNumber(length.km)} km</Line>
					)}
					{perKm && many !== undefined && lengthLabel !== undefined && (
						<Line label={lengthLabel}>× each row's, in km</Line>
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
					<Line
						label={
							perKm && many !== undefined
								? `${field.display_name} per km`
								: field.display_name
						}
						strong
					>
						{shown(usable.value)}
					</Line>
				</ul>
			)}
			<div className="flex flex-col gap-1 text-xs">
				{problem !== undefined && <p className="text-destructive">{problem}</p>}
				{one?.overnightCostSet === true && (
					<p className="text-warning">
						Overnight Cost is set on this component, so PyPSA ignores the
						capital cost written here.
					</p>
				)}
				{many !== undefined && overnightSetCount > 0 && (
					<p className="text-warning">
						Overnight Cost is set on {overnightSetCount} of the{" "}
						{many.rows.length} selected, so PyPSA ignores the capital cost
						written to {overnightSetCount === 1 ? "it" : "them"}.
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
					Rate and lifetime aren't saved with the network, and the component's
					Lifetime is left as it is.
				</p>
			</div>
			{plan !== undefined && plan.skipped.length > 0 && (
				<div className="flex flex-col gap-1 border-t pt-2 text-xs">
					<p className="text-muted-foreground">
						Not written ({plan.skipped.length})
					</p>
					<ul aria-label="Not written" className="flex flex-col gap-0.5">
						{plan.skipped.map(({ key, reason }) => (
							<li key={key} className="flex justify-between gap-2">
								<span className="truncate font-mono">{key}</span>
								<span className="text-end text-muted-foreground">{reason}</span>
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="flex items-center justify-end gap-2 border-t pt-2">
				{replaces !== undefined && (
					<span className="me-auto text-muted-foreground text-xs">
						Replaces {replaces}
					</span>
				)}
				<Button type="button" size="sm" disabled={!canUse} onClick={use}>
					{many === undefined ? "Use" : `Apply to ${many.rows.length} selected`}
				</Button>
			</div>
		</div>
	);
}

function planBulk(
	rows: readonly BulkRow[],
	inputs: CostInputs | undefined,
	{
		perKm,
		value,
		lengthLabel,
	}: { perKm: boolean; value: number | undefined; lengthLabel: string },
) {
	const writes: BulkWrite[] = [];
	const skipped: { key: string; reason: string }[] = [];
	for (const row of rows) {
		if (row.skip !== undefined) {
			skipped.push({ key: row.key, reason: row.skip });
		} else if (!perKm) {
			if (value !== undefined) {
				writes.push({ key: row.key, value });
			}
		} else if (!(row.lengthKm > 0)) {
			skipped.push({
				key: row.key,
				reason: row.lengthSet
					? `${lengthLabel} is ${formatNumber(row.lengthKm)} km`
					: `${lengthLabel} is not set`,
			});
		} else if (inputs !== undefined) {
			const cost = calculateCost({ ...inputs, lengthKm: row.lengthKm });
			if ("error" in cost) {
				skipped.push({ key: row.key, reason: cost.error });
			} else {
				writes.push({ key: row.key, value: cost.value });
			}
		}
	}
	return { writes, skipped };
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

export function BulkCostCalculatorButton(
	props: BulkCostCalculatorProps & { disabled: boolean },
) {
	const { disabled, ...panel } = props;
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={<Button variant="outline" size="sm" disabled={disabled} />}
			>
				<CalculatorIcon data-icon="inline-start" />
				Cost calculator
			</PopoverTrigger>
			<PopoverContent align="end" className="w-84">
				<PopoverTitle>Cost calculator</PopoverTitle>
				<BulkCostCalculatorPanel
					{...panel}
					onApply={(writes) => {
						panel.onApply(writes);
						setOpen(false);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}
