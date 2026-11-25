import {
	CellApiModule,
	CellStyleModule,
	ClientSideRowModelModule,
	ColumnApiModule,
	ColumnAutoSizeModule,
	CsvExportModule,
	CustomEditorModule,
	DateFilterModule,
	EventApiModule,
	ExternalFilterModule,
	LocaleModule,
	type Module,
	NumberFilterModule,
	QuickFilterModule,
	RenderApiModule,
	RowApiModule,
	RowAutoHeightModule,
	RowSelectionModule,
	RowStyleModule,
	ScrollApiModule,
	TextFilterModule,
} from "ag-grid-community";

export type GridEditionName = "community" | "enterprise";

export interface GridEdition {
	name: GridEditionName;
	modules: Module[];
}

// The fork seam. A licensed build replaces this file with one that sets the key,
// imports the enterprise modules lazily and answers "enterprise". Contract: never
// reject, and resolve before the first grid mounts, since a grid reads its modules
// once, when it is created.
export async function loadGridEdition(): Promise<GridEdition> {
	return {
		name: "community",
		modules: [
			ClientSideRowModelModule,
			ColumnApiModule,
			ColumnAutoSizeModule,
			TextFilterModule,
			NumberFilterModule,
			DateFilterModule,
			QuickFilterModule,
			ExternalFilterModule,
			CsvExportModule,
			CustomEditorModule,
			EventApiModule,
			CellApiModule,
			CellStyleModule,
			RenderApiModule,
			RowApiModule,
			RowAutoHeightModule,
			RowSelectionModule,
			RowStyleModule,
			ScrollApiModule,
			LocaleModule,
		],
	};
}
