import { useLingui } from "@lingui/react/macro";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import {
	ADD_CUSTOM_STATISTIC_PLACE,
	type AddCustomStatisticPlace,
} from "@/features/statistics/utils";
import { Button } from "@/ui/button";
import { Plus } from "@/ui/icons";

export function AddCustomStatistic({
	project,
	name,
	place,
}: {
	project: string;
	name: string;
	place: AddCustomStatisticPlace;
}) {
	const { t } = useLingui();
	const open = useCustomStatisticPanel((state) => state.open);
	return (
		<Button
			size="sm"
			{...{ [ADD_CUSTOM_STATISTIC_PLACE]: place }}
			onClick={() => open({ project, name }, place)}
		>
			<Plus data-icon="inline-start" />
			{t`Add custom statistic`}
		</Button>
	);
}
