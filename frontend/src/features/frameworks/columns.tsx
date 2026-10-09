import type { DataGridCellProps, DataGridColumn } from "#/lib/data-grid";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import {
	FieldReferenceText,
	referenceText,
	type TypeTokens,
} from "./type-link";

// ag-grid sets each cell's line height to the row height; a wrapped line needs its
// own, and every cell takes the same padding so the row's first lines align.
export const WRAPPED = "py-2 leading-5!";

export function referencesColumn<
	Row extends { references: FieldReference | null },
>(tokens: TypeTokens): DataGridColumn<Row> {
	return {
		colId: "references",
		headerName: "References",
		valueGetter: ({ data }) =>
			data?.references == null ? null : referenceText(data.references),
		cellRenderer: ({ data }: DataGridCellProps<Row>) =>
			data?.references == null ? (
				"—"
			) : (
				<FieldReferenceText reference={data.references} tokens={tokens} />
			),
		sortable: false,
		flex: 1,
	};
}
