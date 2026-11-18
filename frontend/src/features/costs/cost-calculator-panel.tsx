import { CalculatorIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { cn } from "cn";
import {
	Fragment,
	type ReactNode,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { withoutGrouping } from "#/features/components/grid/values";
import { FieldControl } from "#/features/forms/field-message";
import { axisHours, axisStep, stepWords } from "#/features/networks/timesteps";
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
	horizonHours,
	LIFETIME_NOT_POSITIVE,
	significant,
	type UnitChoice,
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
	// One per timestep; undefined until read, or for a framework that declares none.
	objective?: readonly number[];
}

// The bulk calculator may not write until the read it scales by has answered.
export type WeightingsRead = "loading" | "failed";

export interface CostCalculatorProps extends SharedProps {
	current: string;
	overnightCostSet: boolean;
	// Present when the type has a length field; `km` is its value, typed or default.
	length?: { label: string; km: number };
	// Present when the type has a Max Hours field; `hours` is its value, typed or default.
	maxHours?: { label: string; hours: number };
	onUse: (value: number) => void;
}

// A row the calculator may write; `skip` is why it may not.
export interface BulkRow {
	key: string;
	lengthKm: number;
	lengthSet: boolean;
	maxHours: number;
	maxHoursSet: boolean;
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
	maxHoursLabel?: string;
	onApply: (writes: readonly BulkWrite[]) => void;
	weightingsRead?: WeightingsRead;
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

function stepNote(
	timesteps: readonly string[],
	hours: number,
): string | undefined {
	if (timesteps.length < 2) {
		return undefined;
	}
	const span = axisStep(timesteps);
	const axisLength = axisHours(timesteps);
	if (axisLength !== undefined && Math.abs(axisLength - hours) < 1e-6) {
		return undefined;
	}
	const axis =
		span === undefined
			? "The axis is irregular"
			: `The axis steps ${stepWords(span.every, span.unit)}`;
	return `${axis}, but the objective weightings add up to ${formatNumber(hours)} hours, so the horizon is ${formatNumber(hours)} / 8,760.`;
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
	label,
	className,
	"aria-invalid": ariaInvalid,
	"aria-describedby": describedBy,
	onChange,
}: {
	id: string;
	value: string;
	unit: string;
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
				aria-invalid={ariaInvalid}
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
	wrap = false,
	onChange,
}: {
	label: string;
	wrap?: boolean;
	value: T;
	options: readonly { value: T; label: string }[];
	onChange: (value: T) => void;
}) {
	return (
		<ToggleGroup
			aria-label={label}
			className={cn(
				"h-7 gap-0 bg-muted p-[3px] text-muted-foreground",
				wrap && "h-auto flex-wrap",
			)}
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
					className="h-full min-h-[22px] rounded-md border border-transparent px-2 text-foreground/60 text-xs hover:bg-transparent hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:text-muted-foreground dark:aria-pressed:border-input dark:aria-pressed:bg-input/30 dark:aria-pressed:text-foreground"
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
	objective,
	...props
}: CostCalculatorProps) {
	return (
		<Calculator
			shared={{ framework, type, field, timesteps, objective }}
			target={{ kind: "one", props }}
		/>
	);
}

export function BulkCostCalculatorPanel({
	framework,
	type,
	field,
	timesteps,
	objective,
	...props
}: BulkCostCalculatorProps) {
	return (
		<Calculator
			shared={{ framework, type, field, timesteps, objective }}
			target={{ kind: "many", props }}
		/>
	);
}

const NOT_A_NUMBER = "Enter a number.";

function lifetimeError(lifetime: number | undefined): string | undefined {
	if (Number.isNaN(lifetime)) {
		return NOT_A_NUMBER;
	}
	return lifetime !== undefined && !(lifetime > 0)
		? LIFETIME_NOT_POSITIVE
		: undefined;
}

interface PartState {
	key: number;
	overnight: string;
	scale: Scale;
	per: string;
	lifetime: string;
	fomKind: FomKind;
	fom: string;
}

function PartFields({
	id,
	part,
	choices,
	currency,
	title,
	onChange,
	onRemove,
}: {
	id: string;
	part: PartState;
	choices: readonly UnitChoice[];
	currency: string;
	title?: string;
	onChange: (change: Partial<PartState>) => void;
	onRemove?: () => void;
}) {
	const choice = choices.find((option) => option.label === part.per);
	const enteredUnit =
		choice === undefined
			? ""
			: `${SCALE_WORDS[part.scale]}${currency}/${choice.unit}`;
	const invalid = {
		overnight: Number.isNaN(readNumber(part.overnight)),
		lifetime: lifetimeError(readNumber(part.lifetime, true)),
		fom: Number.isNaN(readNumber(part.fom)),
	};
	const fields = (
		<>
			<Row label="Overnight cost" htmlFor={`${id}-overnight`}>
				<FieldControl error={invalid.overnight ? NOT_A_NUMBER : undefined}>
					<NumberInput
						id={`${id}-overnight`}
						value={part.overnight}
						unit={choice === undefined ? "" : `${currency}/${choice.unit}`}
						onChange={(overnight) => onChange({ overnight })}
					/>
				</FieldControl>
			</Row>
			<Row label="Amount in">
				<Choice
					label="Amount in"
					value={part.scale}
					options={SCALES.map((value) => ({
						value,
						label: SCALE_LABELS[value],
					}))}
					onChange={(scale) => onChange({ scale })}
				/>
			</Row>
			{choices.length > 1 && (
				<Row label="Per">
					<Choice
						label="Per"
						wrap={choices.length > 2}
						value={part.per}
						options={choices.map((option) => ({
							value: option.label,
							label: option.label,
						}))}
						onChange={(per) => onChange({ per })}
					/>
				</Row>
			)}
			<Row label="Lifetime" htmlFor={`${id}-lifetime`}>
				<FieldControl error={invalid.lifetime}>
					<NumberInput
						id={`${id}-lifetime`}
						value={part.lifetime}
						unit="years"
						onChange={(lifetime) => onChange({ lifetime })}
					/>
				</FieldControl>
			</Row>
			<Row label="FOM" htmlFor={`${id}-fom`}>
				<div className="flex min-w-0 flex-col gap-1">
					<FieldControl error={invalid.fom ? NOT_A_NUMBER : undefined}>
						<NumberInput
							id={`${id}-fom`}
							value={part.fom}
							unit={
								part.fomKind === "percent"
									? "% a year"
									: `${enteredUnit} a year`
							}
							onChange={(fom) => onChange({ fom })}
						/>
					</FieldControl>
					<Choice
						label="FOM as"
						value={part.fomKind}
						options={[
							{ value: "percent", label: "% of overnight" },
							{ value: "amount", label: "Amount" },
						]}
						onChange={(fomKind) => onChange({ fomKind })}
					/>
				</div>
			</Row>
		</>
	);
	if (title === undefined) {
		return fields;
	}
	return (
		<fieldset
			aria-label={title}
			className="flex min-w-0 flex-col gap-2 rounded-md border p-2"
		>
			<div className="flex items-center justify-between gap-2">
				<span className="font-medium text-xs">{title}</span>
				{onRemove !== undefined && (
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={`Remove ${title.toLowerCase()}`}
						onClick={onRemove}
					>
						<XIcon />
					</Button>
				)}
			</div>
			{fields}
		</fieldset>
	);
}

function Calculator({
	shared: { framework, type, field, timesteps, objective },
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
	const maxHoursLabel = one?.maxHours?.label ?? many?.maxHoursLabel;
	const choices = unitChoices(field.unit, {
		maxHours: maxHoursLabel !== undefined,
	});
	const fieldPer = field.unit?.slice(field.unit.lastIndexOf("/") + 1) ?? "";
	const currency =
		field.unit?.includes("/") === true
			? field.unit.slice(0, field.unit.lastIndexOf("/"))
			: "";
	const [remembered] = useState(() => readRemembered(framework, type));
	const nextKey = useRef(1);
	const [parts, setParts] = useState<PartState[]>(() => [
		{
			key: 0,
			overnight: "",
			scale: remembered?.scale ?? "units",
			per:
				choices.find((choice) => choice.label === remembered?.per)?.label ??
				choices[0]?.label ??
				"",
			lifetime: remembered?.lifetime ?? "",
			fomKind: remembered?.fomKind ?? "percent",
			fom: remembered?.fom ?? "",
		},
	]);
	const [rate, setRate] = useState(remembered?.rate ?? "");
	const [perKm, setPerKm] = useState(false);
	const [horizonOn, setHorizonOn] = useState(true);
	const hours = horizonHours(timesteps, objective);
	const note = useMemo(() => stepNote(timesteps, hours), [timesteps, hours]);
	const multi = parts.length > 1;

	const addPart = () => {
		setParts((previous) => [
			...previous,
			{
				key: nextKey.current++,
				overnight: "",
				scale: "units",
				per: choices[0]?.label ?? "",
				lifetime: "",
				fomKind: "percent",
				fom: "",
			},
		]);
	};
	const changePart = (key: number, change: Partial<PartState>) => {
		setParts((previous) =>
			previous.map((part) =>
				part.key === key ? { ...part, ...change } : part,
			),
		);
	};
	const removePart = (key: number) => {
		setParts((previous) => previous.filter((part) => part.key !== key));
	};

	const rateValue = readNumber(rate);
	const read = parts.map((part) => {
		const choice = choices.find((option) => option.label === part.per);
		return {
			part,
			choice,
			overnight: readNumber(part.overnight),
			lifetime: readNumber(part.lifetime, true),
			fom: readNumber(part.fom) ?? 0,
			unitFactor: SCALE_FACTORS[part.scale] * (choice?.factor ?? 1),
			enteredUnit:
				choice === undefined
					? ""
					: `${SCALE_WORDS[part.scale]}${currency}/${choice.unit}`,
		};
	});
	const anyInvalid =
		Number.isNaN(rateValue) ||
		read.some(
			(entry) =>
				Number.isNaN(entry.overnight) ||
				lifetimeError(entry.lifetime) !== undefined ||
				Number.isNaN(entry.fom),
		);
	const usesMaxHours = read.some((entry) => entry.choice?.byMaxHours === true);
	const rowDependent = (perKm && lengthLabel !== undefined) || usesMaxHours;
	const inputs: CostInputs | undefined =
		!anyInvalid &&
		rateValue !== undefined &&
		read.every(
			(entry) => entry.overnight !== undefined && entry.lifetime !== undefined,
		)
			? {
					rate: rateValue,
					parts: read.map((entry) => ({
						overnight: entry.overnight ?? 0,
						unitFactor: entry.unitFactor,
						...(entry.choice?.byMaxHours === true ? { byMaxHours: true } : {}),
						lifetime: entry.lifetime ?? 0,
						fom:
							entry.part.fomKind === "percent"
								? { percent: entry.fom }
								: { amount: entry.fom },
					})),
					...(perKm && length !== undefined ? { lengthKm: length.km } : {}),
					...(one?.maxHours !== undefined
						? { maxHours: one.maxHours.hours }
						: many !== undefined
							? { maxHours: 1 }
							: {}),
					...(horizonOn ? { hours } : {}),
				}
			: undefined;
	const result = inputs === undefined ? undefined : calculateCost(inputs);
	const problem = anyInvalid
		? undefined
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
					maxHours: usesMaxHours,
					value: usable?.value,
					lengthLabel: lengthLabel ?? "",
					maxHoursLabel: maxHoursLabel ?? "",
				});
	const overnightSetCount =
		many?.rows.filter((row) => row.overnightCostSet).length ?? 0;
	const canUse =
		many === undefined
			? usable !== undefined
			: plan !== undefined &&
				plan.writes.length > 0 &&
				many.weightingsRead === undefined;

	const use = () => {
		if (!canUse) {
			return;
		}
		const first = parts[0];
		if (first !== undefined) {
			remember(framework, type, {
				scale: first.scale,
				per: first.per,
				rate,
				lifetime: first.lifetime,
				fomKind: first.fomKind,
				fom: first.fom,
			});
		}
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

	return (
		<div className="flex max-h-[calc(var(--available-height,100dvh)-4.5rem)] min-h-0 flex-col gap-2 text-sm">
			<div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
				<Row label="Discount rate" htmlFor={`${id}-rate`}>
					<FieldControl
						error={Number.isNaN(rateValue) ? NOT_A_NUMBER : undefined}
						warning={
							rateValue !== undefined && rateValue > 1
								? `${formatNumber(rateValue)} is ${formatNumber(rateValue * 100)} %. For 5 %, enter 0.05.`
								: undefined
						}
					>
						<NumberInput
							id={`${id}-rate`}
							value={rate}
							unit="per unit"
							label="Discount rate (per unit)"
							onChange={setRate}
						/>
					</FieldControl>
				</Row>
				{parts.map((part, index) => (
					<PartFields
						key={part.key}
						id={`${id}-${part.key}`}
						part={part}
						choices={choices}
						currency={currency}
						{...(multi
							? {
									title: `Part ${index + 1}`,
									onRemove: () => removePart(part.key),
								}
							: {})}
						onChange={(change) => changePart(part.key, change)}
					/>
				))}
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="self-start"
					onClick={addPart}
				>
					<PlusIcon data-icon="inline-start" />
					Add a part
				</Button>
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
				{usable !== undefined && (
					<ul
						aria-label="Breakdown"
						className="flex flex-col gap-0.5 border-t pt-2 text-xs tabular-nums"
					>
						{read.map((entry, index) => {
							const partResult = usable.parts[index];
							if (partResult === undefined) {
								return null;
							}
							const prefix = multi ? `Part ${index + 1}: ` : "";
							const lifetimeWords =
								entry.lifetime === Number.POSITIVE_INFINITY
									? "an infinite lifetime"
									: `${formatNumber(entry.lifetime ?? 0)} years`;
							const unitLine = [
								...(entry.part.scale === "units"
									? []
									: [SCALE_LABELS[entry.part.scale]]),
								...(entry.unitFactor === 1 && entry.choice?.byMaxHours !== true
									? []
									: [`${entry.part.per} to ${fieldPer}`]),
							].join(", ");
							const shownFactor =
								entry.unitFactor *
								(entry.choice?.byMaxHours === true &&
								one?.maxHours !== undefined
									? one.maxHours.hours
									: 1);
							return (
								<Fragment key={entry.part.key}>
									<Line label={`${prefix}Overnight cost`}>
										{withUnit(
											formatNumber(entry.overnight ?? 0),
											entry.enteredUnit,
										)}
									</Line>
									{shownFactor !== 1 && (
										<Line label={`${prefix}${unitLine}`}>
											× {formatNumber(shownFactor)}
										</Line>
									)}
									{entry.choice?.byMaxHours === true &&
										many !== undefined &&
										maxHoursLabel !== undefined && (
											<Line label={`${prefix}${maxHoursLabel}`}>
												× each row's
											</Line>
										)}
									<Line
										label={`${prefix}Annuity, ${formatNumber(rateValue ?? 0)} over ${lifetimeWords}`}
									>
										× {shown(partResult.annuity)}
									</Line>
									{entry.fom !== 0 && (
										<Line label={`${prefix}FOM`}>
											{entry.part.fomKind === "percent"
												? `${formatNumber(entry.fom)} % a year`
												: `${withUnit(formatNumber(entry.fom), entry.enteredUnit)} a year`}
										</Line>
									)}
									<Line label={`${prefix}Annual cost`}>
										{withUnit(shown(partResult.annual), field.unit ?? "")}
									</Line>
								</Fragment>
							);
						})}
						{multi && (
							<Line label="Annual cost">
								{withUnit(shown(usable.annual), field.unit ?? "")}
							</Line>
						)}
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
								<Label
									htmlFor={`${id}-horizon`}
									className="font-normal text-xs"
								>
									Model horizon
								</Label>
							</span>
							<span>
								{horizonOn ? `× ${formatNumber(hours)} / 8,760` : "Annual"}
							</span>
						</li>
						<Line
							label={
								many !== undefined && rowDependent
									? `${field.display_name}${perKm && lengthLabel !== undefined ? " per km" : ""}${usesMaxHours ? ` at ${maxHoursLabel ?? "Max Hours"} 1` : ""}`
									: field.display_name
							}
							strong
						>
							{shown(usable.value)}
						</Line>
					</ul>
				)}
				<div className="flex flex-col gap-1 text-xs">
					{problem !== undefined && (
						<p className="text-destructive">{problem}</p>
					)}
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
									<span className="text-end text-muted-foreground">
										{reason}
									</span>
								</li>
							))}
						</ul>
					</div>
				)}
			</div>
			<div className="flex items-center justify-end gap-2 border-t pt-2">
				{replaces !== undefined && (
					<span className="me-auto text-muted-foreground text-xs">
						Replaces {replaces}
					</span>
				)}
				<FieldControl
					error={
						many?.weightingsRead === "failed"
							? "The objective weightings could not be read."
							: undefined
					}
				>
					<Button type="button" size="sm" disabled={!canUse} onClick={use}>
						{many === undefined
							? "Use"
							: `Apply to ${many.rows.length} selected`}
					</Button>
				</FieldControl>
			</div>
		</div>
	);
}

function planBulk(
	rows: readonly BulkRow[],
	inputs: CostInputs | undefined,
	{
		perKm,
		maxHours,
		value,
		lengthLabel,
		maxHoursLabel,
	}: {
		perKm: boolean;
		maxHours: boolean;
		value: number | undefined;
		lengthLabel: string;
		maxHoursLabel: string;
	},
) {
	const writes: BulkWrite[] = [];
	const skipped: { key: string; reason: string }[] = [];
	for (const row of rows) {
		if (row.skip !== undefined) {
			skipped.push({ key: row.key, reason: row.skip });
		} else if (!perKm && !maxHours) {
			if (value !== undefined) {
				writes.push({ key: row.key, value });
			}
		} else if (perKm && !(row.lengthKm > 0)) {
			skipped.push({
				key: row.key,
				reason: row.lengthSet
					? `${lengthLabel} is ${formatNumber(row.lengthKm)} km`
					: `${lengthLabel} is not set`,
			});
		} else if (maxHours && !(row.maxHours > 0)) {
			skipped.push({
				key: row.key,
				reason: row.maxHoursSet
					? `${maxHoursLabel} is ${formatNumber(row.maxHours)}`
					: `${maxHoursLabel} is not set`,
			});
		} else if (inputs !== undefined) {
			const cost = calculateCost({
				...inputs,
				...(perKm ? { lengthKm: row.lengthKm } : {}),
				maxHours: row.maxHours,
			});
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
