import { Label } from "#/ui/components/label";
import { RadioGroup, RadioGroupItem } from "#/ui/components/radio-group";
import {
	axisSpan,
	type Between,
	type Finer,
	type Fit,
	fileSpan,
	type YearMatch,
} from "./fit";

function Choice<T extends string>({
	id,
	legend,
	value,
	options,
	onChange,
}: {
	id: string;
	legend: string;
	value: T;
	options: [T, string][];
	onChange: (value: T) => void;
}) {
	return (
		<div className="grid gap-1.5">
			<p id={id} className="font-medium text-sm">
				{legend}
			</p>
			<RadioGroup
				aria-labelledby={id}
				value={value}
				onValueChange={(next) => onChange(next as T)}
				className="gap-1.5"
			>
				{options.map(([option, label]) => (
					<Label
						key={option}
						htmlFor={`${id}-${option}`}
						className="font-normal"
					>
						<RadioGroupItem id={`${id}-${option}`} value={option} />
						{label}
					</Label>
				))}
			</RadioGroup>
		</div>
	);
}

export function FitSection({
	idPrefix,
	fit,
	notes,
	onYearsChange,
	onBetweenChange,
	onFinerChange,
}: {
	idPrefix: string;
	fit: Fit;
	notes: readonly string[];
	onYearsChange: (years: YearMatch) => void;
	onBetweenChange: (between: Between) => void;
	onFinerChange: (finer: Finer) => void;
}) {
	return (
		<section
			aria-labelledby={`${idPrefix}-fit`}
			className="grid gap-3 rounded-lg border p-3.5"
		>
			<h3 id={`${idPrefix}-fit`} className="font-medium text-sm">
				Fit to the network's timesteps
			</h3>
			<dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
				<dt className="text-muted-foreground">
					{fit.source === undefined ? "File" : "Source"}
				</dt>
				<dd>{fileSpan(fit)}</dd>
				<dt className="text-muted-foreground">Network</dt>
				<dd>{axisSpan(fit.axis)}</dd>
			</dl>
			{fit.offers.years && (
				<Choice
					id={`${idPrefix}-years`}
					legend="Years differ"
					value={fit.choices.years}
					options={[
						["calendar", "Match by month, day and hour"],
						["position", "Match by position from the start"],
					]}
					onChange={onYearsChange}
				/>
			)}
			{fit.offers.finer && (
				<Choice
					id={`${idPrefix}-finer`}
					legend="Finer than the timesteps"
					value={fit.choices.finer}
					options={[
						["mean", "Mean within the timestep"],
						["timestep", "Value at the timestep"],
					]}
					onChange={onFinerChange}
				/>
			)}
			{fit.offers.between && (
				<Choice
					id={`${idPrefix}-between`}
					legend={`Between the ${fit.source === undefined ? "file" : "source"}'s values`}
					value={fit.choices.between}
					options={[
						["line", "Straight line"],
						["hold", "Hold the last value"],
					]}
					onChange={onBetweenChange}
				/>
			)}
			{notes.length > 0 && (
				<ul className="grid gap-1 text-muted-foreground text-sm">
					{notes.map((note) => (
						<li key={note}>{note}</li>
					))}
				</ul>
			)}
		</section>
	);
}
