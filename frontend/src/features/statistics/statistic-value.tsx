import type { DerivedValueCells } from "@tz-ps-conductor/sdk/generated/model/derivedValueCells";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { useMemo } from "react";
import { formatCell, ShapedGrid } from "#/features/runs/cells";
import { seriesHeader } from "#/features/series/csv";

export function Shaped({
	name,
	unit,
	value,
	timesteps,
}: {
	name: string;
	unit: string;
	value: DerivedValueCells;
	timesteps: readonly string[];
}) {
	const scale = { unit, divisor: 1 };
	const columns = useMemo(
		() => [
			{
				key: "value",
				headerName: scale.unit === "" ? "Value" : scale.unit,
				exportHeader: seriesHeader(name, scale.unit === "" ? null : scale.unit),
				rows: value.rows,
				format: (cell: ExtendedFloat | null | undefined) =>
					formatCell(cell, scale.divisor),
			},
		],
		[name, scale.unit, scale.divisor, value.rows],
	);
	if (value.dimensions.length > 0) {
		return (
			<ShapedGrid
				aria-label={name}
				dimensions={value.dimensions}
				timesteps={timesteps}
				columns={columns}
			/>
		);
	}
	return (
		<p className="flex items-baseline gap-2">
			<span className="font-medium text-3xl tabular-nums">
				{formatCell(value.rows[0]?.total, scale.divisor)}
			</span>
			{scale.unit !== "" && (
				<span className="text-muted-foreground">{scale.unit}</span>
			)}
		</p>
	);
}
