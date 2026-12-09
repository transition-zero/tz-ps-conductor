import { useLingui } from "@lingui/react/macro";
import type { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";

export function useGroupLabels(): Record<ParameterGroup | "other", string> {
	const { t } = useLingui();
	return useMemo(
		() => ({
			basics: t`Basics`,
			electrical: t`Electrical`,
			capacity: t`Capacity`,
			costs: t`Costs`,
			operation: t`Operation`,
			storage: t`Storage`,
			unit_commitment: t`Unit commitment`,
			maintenance: t`Maintenance`,
			emissions: t`Emissions`,
			constraint: t`Constraint`,
			model_settings: t`Model settings`,
			time: t`Time`,
			spores: t`SPORES`,
			results: t`Results`,
			other: t`Other`,
		}),
		[t],
	);
}
