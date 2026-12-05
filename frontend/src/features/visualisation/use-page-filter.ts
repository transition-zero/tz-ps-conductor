import type { FilterCondition } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, useContext } from "react";
import type { ChartWindow } from "@/components/chart";

/** The page filter every card on a dashboard reads: its conditions and time window. */
export interface PageFilter {
	/** None on a network whose framework takes no filter. */
	conditions: readonly FilterCondition[];
	window: ChartWindow | null;
}

export const PageFilterContext = createContext<PageFilter>({
	conditions: [],
	window: null,
});

export const usePageFilter = () => useContext(PageFilterContext);
