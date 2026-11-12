import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";
import { useOptionValueLabel } from "./use-option-value-label";

export function AppliesOnlyWhen({
	condition,
}: {
	condition: SolveOptionCondition;
}) {
	const { t } = useLingui();
	const valueLabel = useOptionValueLabel();
	const option = condition.option;
	const allowed = condition.values
		.map((each) => valueLabel(String(each)))
		.join(t` or `);
	return t`Applies only when ${option} is ${allowed}.`;
}
