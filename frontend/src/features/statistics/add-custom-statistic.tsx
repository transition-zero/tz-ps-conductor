import { useLingui } from "@lingui/react/macro";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import { Button } from "@/ui/button";
import { Plus } from "@/ui/icons";

export function AddCustomStatistic({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const open = useCustomStatisticPanel((state) => state.open);
	return (
		<Button size="sm" onClick={() => open({ project, name })}>
			<Plus data-icon="inline-start" />
			{t`Add custom statistic`}
		</Button>
	);
}
