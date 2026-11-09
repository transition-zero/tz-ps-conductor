import type { DerivedValueCells } from "@tz-ps-composer/sdk/generated/model/derivedValueCells";
import type { ExtendedFloat } from "@tz-ps-composer/sdk/generated/model/extendedFloat";
import { useMemo } from "react";
import { formatCell, ShapedGrid, scaleFor } from "#/features/runs/cells";
import { seriesHeader } from "#/features/series/csv";

function cellsOf({ rows }: DerivedValueCells) {
	return rows.flatMap((row) => row.values ?? [row.total]);
}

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
	const scale = scaleFor(unit, cellsOf(value));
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
