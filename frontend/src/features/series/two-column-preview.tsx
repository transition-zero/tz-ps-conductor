import {
	CheckCircleIcon,
	WarningCircleIcon,
	WarningIcon,
} from "@phosphor-icons/react";
import { cn } from "cn";
import type { ReactNode } from "react";
import { formatCount, formatNumber, plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import { RadioGroup, RadioGroupItem } from "#/ui/components/radio-group";
import type { FillMethod } from "./fill";
import type { AxisMatch } from "./match";
import type { TwoColumnPlan } from "./upload-plan";

const LISTED = 5;

const AROUND = 2;

const GAP_ROWS = 3;

export function MatchLine({ plan }: { plan: TwoColumnPlan }) {
	return (
		<p role="status" className="flex items-start gap-1.5 text-sm">
			<CheckCircleIcon
				aria-hidden
				className="mt-0.5 size-4 shrink-0 text-success"
				weight="fill"
			/>
			<span>
				<span className="font-medium">
					{plural(plan.matched, "row")} matched by timestep
				</span>{" "}
				<span className="text-muted-foreground">
					·{" "}
					{plan.gaps.length === 0
						? "every timestep has a value"
						: plan.header === undefined
							? "no header"
							: `header “${plan.header.text}”`}
				</span>
			</span>
		</p>
	);
}

export function GapSummary({
	plan,
	axis,
}: {
	plan: TwoColumnPlan;
	axis: readonly string[];
}) {
	const [first] = plan.gaps;
	if (first === undefined) {
		return null;
	}
	const more = plan.gaps.length - 1;
	return (
		<Alert>
			<WarningIcon />
			<AlertTitle>
				{`${plural(plan.gaps.length, "timestep")} ${plan.gaps.length === 1 ? "has" : "have"} no value: ${axis[first]}${more > 0 ? ` … +${formatCount(more)} more` : ""}`}
			</AlertTitle>
		</Alert>
	);
}

function Choice({
	value,
	id,
	label,
	note,
	children,
}: {
	value: string;
	id: string;
	label: ReactNode;
	note?: string;
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-0.5">
			<div className="flex items-center gap-2">
				<Label htmlFor={id} className="font-normal">
					<RadioGroupItem id={id} value={value} />
					{label}
				</Label>
				{children}
			</div>
			{note !== undefined && (
				<p className="ps-6 text-muted-foreground text-xs">{note}</p>
			)}
		</div>
	);
}

function DefaultMark() {
	return <span className="text-muted-foreground text-xs">default</span>;
}

const FILLS: { method: FillMethod; label: string; note?: string }[] = [
	{
		method: "refuse",
		label: "Refuse",
		note: "Save stays off until the file covers every timestep.",
	},
	{
		method: "forward",
		label: "Forward fill",
		note: "A gap takes the value before it.",
	},
	{
		method: "back",
		label: "Back fill",
		note: "A gap takes the value after it.",
	},
	{
		method: "linear",
		label: "Linear interpolation",
		note: "A straight line between the values either side.",
	},
	{ method: "constant", label: "Constant" },
];

function isFillMethod(value: unknown): value is FillMethod {
	return FILLS.some(({ method }) => method === value);
}

export function FillOptions({
	fill,
	constant,
	problem,
	onFillChange,
	onConstantChange,
}: {
	fill: FillMethod;
	constant: string;
	problem: string | undefined;
	onFillChange: (fill: FillMethod) => void;
	onConstantChange: (constant: string) => void;
}) {
	return (
		<div className="flex flex-col gap-2">
			<p id="upload-fill-label" className="font-medium text-sm">
				Fill the gaps
			</p>
			<RadioGroup
				aria-labelledby="upload-fill-label"
				value={fill}
				onValueChange={(value) => {
					if (isFillMethod(value)) {
						onFillChange(value);
					}
				}}
			>
				{FILLS.map(({ method, label, note }) => (
					<Choice
						key={method}
						value={method}
						id={`upload-fill-${method}`}
						label={
							method === "refuse" ? (
								<>
									{label} <DefaultMark />
								</>
							) : (
								label
							)
						}
						note={note}
					>
						{method === "constant" && (
							<Input
								aria-label="Constant value"
								className="h-7 w-24"
								inputMode="decimal"
								placeholder="0"
								value={constant}
								disabled={fill !== "constant"}
								onChange={(event) => onConstantChange(event.target.value)}
							/>
						)}
					</Choice>
				))}
			</RadioGroup>
			{problem !== undefined && fill !== "refuse" && (
				<p className="text-destructive text-sm">{problem}</p>
			)}
		</div>
	);
}

export function OffAxisRows({
	plan,
	ignore,
	onIgnoreChange,
}: {
	plan: { match: Pick<AxisMatch<unknown>, "offAxis">; matched: number };
	ignore: boolean;
	onIgnoreChange: (ignore: boolean) => void;
}) {
	const { offAxis } = plan.match;
	if (offAxis.length === 0) {
		return null;
	}
	const listed = offAxis.slice(0, LISTED);
	const last = offAxis[offAxis.length - 1];
	const one = offAxis.length === 1;
	return (
		<>
			<Alert variant="destructive">
				<WarningCircleIcon />
				<AlertTitle>
					{one
						? "1 row names a timestep not on this network's axis"
						: `${formatCount(offAxis.length)} rows name timesteps not on this network's axis`}
				</AlertTitle>
				<AlertDescription>
					<ul
						aria-label="Rows off the axis"
						className="grid grid-cols-[auto_1fr] gap-x-6 font-mono text-xs"
					>
						{listed.map(({ row, label }) => (
							<li key={row} className="col-span-2 grid grid-cols-subgrid">
								<span className="text-muted-foreground">row {row}</span>
								<span>{label}</span>
							</li>
						))}
					</ul>
					{offAxis.length > LISTED && last !== undefined && (
						<p className="text-xs">
							+{formatCount(offAxis.length - LISTED)} more, to {last.label}
						</p>
					)}
				</AlertDescription>
			</Alert>
			<div className="flex flex-col gap-2">
				<p id="upload-off-axis-label" className="font-medium text-sm">
					Rows off the axis
				</p>
				<RadioGroup
					aria-labelledby="upload-off-axis-label"
					value={ignore ? "ignore" : "refuse"}
					onValueChange={(value) => onIgnoreChange(value === "ignore")}
				>
					<Choice
						value="refuse"
						id="upload-off-axis-refuse"
						label={
							<>
								Refuse the file <DefaultMark />
							</>
						}
						note="Fix the file or pick another. Cancel leaves the series as it is."
					/>
					<Choice
						value="ignore"
						id="upload-off-axis-ignore"
						label={
							one
								? "Ignore this row"
								: `Ignore these ${formatCount(offAxis.length)} rows`
						}
						note={`Upload the ${plural(plan.matched, "row")} that match. The version title says ${one ? "1 was" : `${formatCount(offAxis.length)} were`} ignored.`}
					/>
				</RadioGroup>
			</div>
		</>
	);
}

function shown(value: ExtendedFloat | undefined): string {
	return value === undefined
		? "—"
		: typeof value === "number"
			? formatNumber(value)
			: value;
}

function previewWindow(gaps: readonly number[], length: number): number[] {
	const [first] = gaps;
	if (first === undefined) {
		return [];
	}
	let end = first;
	while (
		end + 1 < length &&
		gaps.includes(end + 1) &&
		end - first < GAP_ROWS - 1
	) {
		end += 1;
	}
	const from = Math.max(0, first - AROUND);
	const to = Math.min(length - 1, end + AROUND);
	return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

function Ellipsis() {
	return (
		<tr aria-hidden>
			<td colSpan={4} className="py-0.5 text-center text-muted-foreground">
				⋮
			</td>
		</tr>
	);
}

export function GapPreview({
	plan,
	axis,
	attribute,
}: {
	plan: TwoColumnPlan;
	axis: readonly string[];
	attribute: string;
}) {
	const window = previewWindow(plan.gaps, axis.length);
	if (window.length === 0) {
		return null;
	}
	const values = "values" in plan.fill ? plan.fill.values : plan.match.values;
	const filled = "values" in plan.fill;
	const first = window[0] ?? 0;
	const last = window[window.length - 1] ?? 0;
	return (
		<div className="flex flex-col gap-1.5">
			<p className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
				Preview around the first gap
			</p>
			<div className="overflow-hidden rounded-lg border">
				<table aria-label="Preview" className="w-full text-sm">
					<thead className="bg-muted/50 text-muted-foreground text-xs">
						<tr>
							<th className="px-3 py-1.5 text-start font-medium">Row</th>
							<th className="px-3 py-1.5 text-start font-medium">timestep</th>
							<th className="px-3 py-1.5 text-end font-medium">{attribute}</th>
							<th className="w-20 px-3 py-1.5" />
						</tr>
					</thead>
					<tbody className="font-mono text-xs">
						{first > 0 && <Ellipsis />}
						{window.map((index) => {
							const row = plan.match.rows[index];
							const gap = row === undefined;
							return (
								<tr
									key={index}
									className={cn(
										"border-t",
										gap && "bg-warning-accent/10 text-warning",
									)}
								>
									<td className="px-3 py-1.5 tabular-nums">
										{row === undefined ? "—" : formatCount(row)}
									</td>
									<td className="px-3 py-1.5">{axis[index]}</td>
									<td className="px-3 py-1.5 text-end tabular-nums">
										{shown(values[index])}
									</td>
									<td className="px-3 py-1.5 text-end">
										{gap && (
											<Badge variant="outline" className="text-warning">
												{filled ? "filled" : "no value"}
											</Badge>
										)}
									</td>
								</tr>
							);
						})}
						{last < axis.length - 1 && <Ellipsis />}
					</tbody>
				</table>
			</div>
		</div>
	);
}
