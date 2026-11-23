import { Link, linkOptions } from "@tanstack/react-router";
import type { ComponentTypeComparison } from "@tz-ps-conductor/sdk/generated/model/componentTypeComparison";
import type { NetworkVersionComparison } from "@tz-ps-conductor/sdk/generated/model/networkVersionComparison";
import type { TimestepsSummary } from "@tz-ps-conductor/sdk/generated/model/timestepsSummary";
import { cn } from "cn";
import type { ReactNode } from "react";
import { displayValue } from "#/features/components/format-value";
import { SectionLabel } from "#/ui/components/page-header";

export function compareLink(
	project: string,
	name: string,
	search: { from: string; to: string },
) {
	return linkOptions({
		to: "/projects/$project/networks/$name/versions/compare",
		params: { project, name },
		search,
	});
}

type ChangeKind = "added" | "removed" | "changed";

interface Changes<A, R, C> {
	added: readonly A[];
	removed: readonly R[];
	changed: readonly C[];
}

export function seriesChangeCount(
	comparison: NetworkVersionComparison,
): number {
	const { added, removed, changed } = comparison.series;
	return added.length + removed.length + changed.length;
}

function changeCounts<A, R, C>(
	changes: Changes<A, R, C>,
): [number, ChangeKind][] {
	return [
		[changes.added.length, "added"],
		[changes.removed.length, "removed"],
		[changes.changed.length, "changed"],
	];
}

const TONE: Record<ChangeKind, string> = {
	added: "border-success/40 bg-success/10 text-success",
	removed: "border-destructive/40 bg-destructive/10 text-destructive",
	changed: "border-warning-accent/40 bg-warning-accent/15 text-warning",
};

const CHIP = "rounded-full border px-2.5 py-0.5 text-sm";

export function SummaryChips({
	comparison,
}: {
	comparison: NetworkVersionComparison;
}) {
	const { summary, series, timesteps } = comparison;
	return (
		<ul aria-label="Summary" className="flex flex-wrap gap-2">
			<li className={cn(CHIP, summary.added > 0 && TONE.added)}>
				+{summary.added} added
			</li>
			<li className={cn(CHIP, summary.removed > 0 && TONE.removed)}>
				−{summary.removed} removed
			</li>
			<li className={cn(CHIP, summary.changed > 0 && TONE.changed)}>
				~{summary.changed} changed
			</li>
			<li className={cn(CHIP, timesteps.changed && TONE.changed)}>
				Time axis {timesteps.changed ? "changed" : "unchanged"}
			</li>
			<li
				className={cn(CHIP, seriesChangeCount(comparison) > 0 && TONE.changed)}
			>
				Series: {series.added.length} added · {series.removed.length} removed ·{" "}
				{series.changed.length} changed
			</li>
		</ul>
	);
}

function ChangeRow({
	kind,
	children,
}: {
	kind: ChangeKind;
	children: ReactNode;
}) {
	return (
		<li className="flex items-start gap-4 border-t px-4 py-2.5 text-sm">
			<span
				className={cn(
					"w-16 shrink-0 rounded px-1.5 py-0.5 text-center font-medium text-xs",
					TONE[kind],
				)}
			>
				{kind}
			</span>
			{children}
		</li>
	);
}

function ChangeRows<T>({
	kind,
	items,
	rowKey,
	children,
}: {
	kind: ChangeKind;
	items: readonly T[];
	rowKey: (item: T) => string;
	children: (item: T) => ReactNode;
}) {
	return items.map((item) => (
		<ChangeRow key={`${kind}-${rowKey(item)}`} kind={kind}>
			{children(item)}
		</ChangeRow>
	));
}

function Section({
	label,
	counts,
	children,
}: {
	label: string;
	counts: [number, ChangeKind][];
	children: ReactNode;
}) {
	const shown = counts.filter(([count]) => count > 0);
	return (
		<section aria-label={label} className="border-t first:border-t-0">
			<SectionLabel className="bg-muted/50 px-4 py-2">
				{[label, ...shown.map(([count, kind]) => `${count} ${kind}`)].join(
					" · ",
				)}
			</SectionLabel>
			<ul>{children}</ul>
		</section>
	);
}

function shown(value: unknown): string {
	return value === null || value === undefined
		? "default"
		: displayValue(value);
}

function withUnit(value: unknown, unit: string | undefined): string {
	return typeof value === "number" && unit !== undefined
		? `${shown(value)} ${unit}`
		: shown(value);
}

function ValueChange({
	from,
	to,
	unit,
}: {
	from: unknown;
	to: unknown;
	unit?: string;
}) {
	const unitAfterTo = typeof to === "number" ? unit : undefined;
	const unitAfterFrom =
		unitAfterTo === undefined && typeof from === "number" ? unit : undefined;
	return (
		<span className="tabular-nums">
			<span className="text-destructive line-through">{shown(from)}</span>
			{unitAfterFrom !== undefined && ` ${unitAfterFrom}`}
			{" → "}
			<span className="text-success">{shown(to)}</span>
			{unitAfterTo !== undefined && ` ${unitAfterTo}`}
		</span>
	);
}

function FieldChanges({
	rows,
}: {
	rows: readonly { field: string; change: ReactNode }[];
}) {
	return (
		<table className="min-w-0 flex-1">
			<tbody>
				{rows.map(({ field, change }) => (
					<tr key={field}>
						<td className="w-56 py-0.5 pe-4 align-top">{field}</td>
						<td className="py-0.5">{change}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

const COMPONENT_NAME = "w-56 shrink-0 truncate font-mono";

export function TypeSection({
	project,
	name,
	token,
	typeName,
	units,
	changes,
}: {
	project: string;
	name: string;
	token: string;
	typeName: string;
	units: ReadonlyMap<string, string>;
	changes: ComponentTypeComparison;
}) {
	const componentLink = (component: string) => (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{ project, name, type: token }}
			className={cn(COMPONENT_NAME, "hover:underline")}
		>
			{component}
		</Link>
	);
	const byName = (component: { name: string }) => component.name;
	return (
		<Section label={typeName} counts={changeCounts(changes)}>
			<ChangeRows kind="added" items={changes.added} rowKey={byName}>
				{(component) => (
					<>
						{componentLink(component.name)}
						<span className="min-w-0 flex-1 text-muted-foreground">
							{Object.entries(component.body)
								.map(
									([field, value]) =>
										`${field} ${withUnit(value, units.get(field))}`,
								)
								.join(" · ")}
						</span>
					</>
				)}
			</ChangeRows>
			<ChangeRows kind="removed" items={changes.removed} rowKey={byName}>
				{(component) => (
					<span className={COMPONENT_NAME}>{component.name}</span>
				)}
			</ChangeRows>
			<ChangeRows kind="changed" items={changes.changed} rowKey={byName}>
				{(component) => (
					<>
						{componentLink(component.name)}
						<FieldChanges
							rows={component.fields.map((change) => ({
								field: change.field,
								change: (
									<ValueChange
										from={change.from}
										to={change.to}
										unit={units.get(change.field)}
									/>
								),
							}))}
						/>
					</>
				)}
			</ChangeRows>
		</Section>
	);
}

export function DescriptionSection({ from, to }: { from: string; to: string }) {
	return (
		<Section label="Description" counts={[]}>
			<ChangeRow kind="changed">
				<ValueChange from={from || "none"} to={to || "none"} />
			</ChangeRow>
		</Section>
	);
}

export function TimeAxisSection({
	from,
	to,
}: {
	from: TimestepsSummary;
	to: TimestepsSummary;
}) {
	const rows: [string, unknown, unknown][] = [
		["timesteps", from.count, to.count],
		["first", from.first ?? "none", to.first ?? "none"],
		["last", from.last ?? "none", to.last ?? "none"],
	];
	const differing = rows.filter(([, before, after]) => before !== after);
	return (
		<Section label="Time axis" counts={[]}>
			<ChangeRow kind="changed">
				<FieldChanges
					rows={
						differing.length === 0
							? [
									{
										field: "labels",
										change: "differ, with the same count, first and last",
									},
								]
							: differing.map(([field, before, after]) => ({
									field,
									change: <ValueChange from={before} to={after} />,
								}))
					}
				/>
			</ChangeRow>
		</Section>
	);
}

interface SeriesIdentity {
	type: string;
	component: string;
	attribute: string;
}

export function SeriesSection({
	comparison,
	typeName,
}: {
	comparison: NetworkVersionComparison;
	typeName: (token: string) => string;
}) {
	const { series } = comparison;
	if (seriesChangeCount(comparison) === 0) {
		return null;
	}
	const label = (identity: SeriesIdentity) =>
		`${typeName(identity.type)} ${identity.component} ${identity.attribute}`;
	const identity = (entry: SeriesIdentity) => (
		<span className="w-80 shrink-0 font-mono">{label(entry)}</span>
	);
	const values = (entry: SeriesIdentity & { length: number }) => (
		<>
			{identity(entry)}
			<span className="text-muted-foreground">{`${displayValue(entry.length)} values`}</span>
		</>
	);
	return (
		<Section label="Input series" counts={changeCounts(series)}>
			<ChangeRows kind="added" items={series.added} rowKey={label}>
				{values}
			</ChangeRows>
			<ChangeRows kind="removed" items={series.removed} rowKey={label}>
				{values}
			</ChangeRows>
			<ChangeRows kind="changed" items={series.changed} rowKey={label}>
				{(entry) => (
					<>
						{identity(entry)}
						<span className="tabular-nums">
							<span className="text-destructive line-through">
								{displayValue(entry.from_length)}
							</span>
							{" → "}
							<span className="text-success">
								{displayValue(entry.to_length)}
							</span>{" "}
							values
						</span>
					</>
				)}
			</ChangeRows>
		</Section>
	);
}
