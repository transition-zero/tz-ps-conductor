import { createContext } from "react";
import type { CellRange } from "@/components/data-grid";

export interface SeriesValueEditing {
	attribute: string;
	write: (cells: Readonly<Record<string, string>>) => void;
	set: (range: CellRange, text: string) => void;
	retry: () => void;
}

export const SeriesValueEditingContext = createContext<
	SeriesValueEditing | undefined
>(undefined);
