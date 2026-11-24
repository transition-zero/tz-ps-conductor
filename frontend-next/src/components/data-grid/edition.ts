import {
	CellStyleModule,
	ClientSideRowModelModule,
	ColumnApiModule,
	ColumnAutoSizeModule,
	CsvExportModule,
	CustomEditorModule,
	DateFilterModule,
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
