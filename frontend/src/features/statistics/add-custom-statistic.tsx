import { useLingui } from "@lingui/react/macro";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import { Button } from "@/ui/button";
import { Plus } from "@/ui/icons";

export type AddCustomStatisticPlace = "card" | "tab";

const PLACE = "data-add-custom-statistic";

export const addButton = (place: AddCustomStatisticPlace | null) =>
	place === null
		? null
		: document.querySelector<HTMLElement>(`[${PLACE}="${place}"]`);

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
			{...{ [PLACE]: place }}
			onClick={() => open({ project, name }, place)}
		>
			<Plus data-icon="inline-start" />
			{t`Add custom statistic`}
		</Button>
	);
}
