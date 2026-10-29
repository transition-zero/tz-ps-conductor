import { WarningCircleIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { formatCount, plural } from "#/lib/format-number";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import { RadioGroup, RadioGroupItem } from "#/ui/components/radio-group";
import type { FillMethod } from "./fill";
import type { AxisMatch } from "./match";

const LISTED = 5;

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
