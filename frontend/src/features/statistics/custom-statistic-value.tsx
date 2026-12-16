import { useLingui } from "@lingui/react/macro";
import type { DerivedValueCells } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo, useState } from "react";
import { DataGrid, type DataGridColumn } from "@/components/data-grid";
import { trackGrid } from "@/features/product-tips/grid-usage";
import {
	type ComponentChoice,
	cellText,
	componentChoices,
	type StatisticRow,
	statisticRows,
} from "@/features/statistics/derived-values";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

// Up to this many rows the grid is as tall as they are; beyond it, it scrolls in a box.
const FIT_ROWS = 10;

const rowId = (row: StatisticRow) => row.id;

export interface CustomStatisticValueProps {
	name: string;
	unit: string;
	value: DerivedValueCells;
	timesteps: readonly string[];
}

export function CustomStatisticValue({
	name,
	unit,
	value,
	timesteps,
}: CustomStatisticValueProps) {
	const { t, i18n } = useLingui();
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	const choices = useMemo(() => componentChoices(value.rows), [value.rows]);
	const [picked, setPicked] = useState<string>();
	const chosen = choices.some(({ key }) => key === picked)
		? picked
		: choices[0]?.key;
	const rows = useMemo(
		() => statisticRows(value, timesteps, chosen),
		[value, timesteps, chosen],
	);
	const columns = useMemo((): DataGridColumn<StatisticRow>[] => {
		const keys: DataGridColumn<StatisticRow>[] = overTime
			? [
					{
						colId: "timestep",
						headerName: t`Timestep`,
						filter: "text",
						minWidth: 160,
						valueGetter: ({ data }) => data?.timestep ?? null,
					},
				]
			: [
					{
						colId: "component_type",
						headerName: t`Component type`,
						filter: "text",
						minWidth: 140,
						valueGetter: ({ data }) => data?.componentType ?? null,
						valueFormatter: ({ value: shown }) => shown ?? "—",
					},
					{
						colId: "component",
						headerName: t`Component`,
						filter: "text",
						minWidth: 140,
						valueGetter: ({ data }) => data?.component ?? null,
						valueFormatter: ({ value: shown }) => shown ?? "—",
					},
				];
		return [
			...keys,
			{
				colId: "value",
				headerName: unit === "" ? t`Value` : t`Value (${unit})`,
				numeric: true,
				nameAtStart: true,
				filter: "number",
				minWidth: 160,
				valueGetter: ({ data }) =>
					data?.value === null || data?.value === undefined
						? null
						: Number(data.value),
				valueFormatter: ({ data }) => cellText(i18n, data?.value),
			},
		];
	}, [overTime, unit, t, i18n]);
	if (value.dimensions.length === 0)
		return (
			<p className="flex items-baseline gap-2">
				<span className="font-semibold text-3xl tabular-nums">
					{cellText(i18n, value.rows[0]?.total)}
				</span>
				{unit !== "" && (
					<span className="text-foreground-secondary">{unit}</span>
				)}
			</p>
		);
	if (value.rows.length === 0)
		return (
			<p className="text-foreground-secondary text-sm">
				{byComponent ? t`No component matched` : t`No value`}
			</p>
		);
	const labelled = (typed: (choice: ComponentChoice) => boolean) =>
		new Map(
			choices.map((choice) => {
				const { key, component, componentType } = choice;
				return [
					key,
					typed(choice) && componentType !== null
						? t`${component} (${componentType})`
						: component,
				];
			}),
		);
	// A component may be named "North (Store)", so any collision types every label.
	const shared = labelled(({ sharedName }) => sharedName);
	const labels =
		new Set(shared.values()).size === shared.size
			? shared
			: labelled(() => true);
	const choiceLabel = ({ key }: ComponentChoice) => labels.get(key) ?? key;
	const chosenChoice = choices.find(({ key }) => key === chosen);
	const gridLabel =
		byComponent && overTime && chosenChoice !== undefined
			? t`${name}: ${choiceLabel(chosenChoice)}`
			: name;
	const grid = (
		<DataGrid
			onUsage={trackGrid("statistics")}
			aria-label={gridLabel}
			look="sheet"
			compact
			fitContent
			fitRows={rows.length <= FIT_ROWS}
			columns={columns}
			rows={rows}
			rowId={rowId}
		/>
	);
	return (
		<div className="flex flex-col gap-2">
			{byComponent && overTime && (
				<Select
					value={chosen ?? ""}
					items={choices.map((choice) => ({
						value: choice.key,
						label: choiceLabel(choice),
					}))}
					onValueChange={(next) => next !== null && setPicked(next)}
				>
					<SelectTrigger
						aria-label={t`Component for ${name}`}
						className="w-fit min-w-48"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{choices.map((choice) => (
							<SelectItem key={choice.key} value={choice.key}>
								{choiceLabel(choice)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
			{rows.length <= FIT_ROWS ? (
				grid
			) : (
				<div className="flex h-96 flex-col">{grid}</div>
			)}
		</div>
	);
}
