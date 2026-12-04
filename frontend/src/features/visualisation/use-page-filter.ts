import type { FilterCondition } from "@tz-ps-conductor/sdk/generated/model";
import { createContext, useContext } from "react";

/** The page filter every card on a dashboard reads: its conditions. */
export interface PageFilter {
	/** None on a network whose framework takes no filter. */
	conditions: readonly FilterCondition[];
}

export const PageFilterContext = createContext<PageFilter>({
	conditions: [],
});

export const usePageFilter = () => useContext(PageFilterContext);
