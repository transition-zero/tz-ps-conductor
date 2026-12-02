import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Label } from "@/ui/label";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group";
import {
	axisSpan,
	type Between,
	type Finer,
	type Fit,
	fileSpan,
	type YearMatch,
} from "./fit";

function Choice<T extends string>({
	legend,
	value,
	options,
	disabled,
	onChange,
}: {
	legend: string;
	value: T;
	options: [T, string][];
	disabled: boolean;
	onChange: (value: T) => void;
}) {
	const id = useId();
	return (
		<div className="flex flex-col gap-1.5">
			<p id={id} className="text-sm font-medium">
				{legend}
			</p>
			<RadioGroup
				aria-labelledby={id}
				value={value}
				disabled={disabled}
				onValueChange={(next) => onChange(next as T)}
			>
				{options.map(([option, label]) => (
					<Label key={option} className="gap-2 text-sm font-normal">
						<RadioGroupItem value={option} />
						{label}
					</Label>
				))}
			</RadioGroup>
		</div>
	);
}

export function FitSection({
	fit,
	notes,
	disabled,
	onYearsChange,
	onBetweenChange,
	onFinerChange,
}: {
	fit: Fit;
	notes: readonly string[];
	disabled: boolean;
	onYearsChange: (years: YearMatch) => void;
	onBetweenChange: (between: Between) => void;
	onFinerChange: (finer: Finer) => void;
}) {
	const { t } = useLingui();
	const heading = useId();
	return (
		<section
			aria-labelledby={heading}
			className="flex flex-col gap-3 rounded-lg border p-3.5"
		>
			<h3 id={heading} className="text-sm font-medium">
				{t`Fit to the network's timesteps`}
			</h3>
			<dl className="m-0 flex flex-col gap-0.5 text-sm">
				<div className="flex gap-4">
					<dt className="w-16 text-foreground-secondary">
						{fit.source === undefined ? t`File` : t`Source`}
					</dt>
					<dd className="m-0">{fileSpan(fit)}</dd>
				</div>
				<div className="flex gap-4">
					<dt className="w-16 text-foreground-secondary">{t`Network`}</dt>
					<dd className="m-0">{axisSpan(fit.axis)}</dd>
				</div>
			</dl>
			{(fit.offers.years || fit.offers.finer || fit.offers.between) && (
				<div className="grid gap-5 sm:grid-cols-2">
					{fit.offers.years && (
						<Choice
							legend={t`Years differ`}
							value={fit.choices.years}
							options={[
								["calendar", t`Match by month, day and hour`],
								["position", t`Match by position from the start`],
							]}
							disabled={disabled}
							onChange={onYearsChange}
						/>
					)}
					{fit.offers.finer && (
						<Choice
							legend={t`Finer than the timesteps`}
							value={fit.choices.finer}
							options={[
								["mean", t`Mean within the timestep`],
								["timestep", t`Value at the timestep`],
							]}
							disabled={disabled}
							onChange={onFinerChange}
						/>
					)}
					{fit.offers.between && (
						<Choice
							legend={
								fit.source === undefined
									? t`Between the file's values`
									: t`Between the source's values`
							}
							value={fit.choices.between}
							options={[
								["line", t`Straight line`],
								["hold", t`Hold the last value`],
							]}
							disabled={disabled}
							onChange={onBetweenChange}
						/>
					)}
				</div>
			)}
			{notes.length > 0 && (
				<p className="m-0 text-sm text-foreground-secondary">
					{notes.join(" ")}
				</p>
			)}
		</section>
	);
}
