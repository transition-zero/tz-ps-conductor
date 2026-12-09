import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import {
	takeReturnFocus,
	useReturnFocus,
} from "@/features/statistics/use-return-focus";
import { ADD_CUSTOM_STATISTIC } from "@/features/statistics/utils";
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
	const button = useRef<HTMLButtonElement>(null);
	const request = useReturnFocus((state) => state.request);
	useEffect(() => {
		if (
			request?.kind !== "add" ||
			request.project !== project ||
			request.network !== name
		)
			return;
		takeReturnFocus(button.current, request);
	}, [request, project, name]);
	return (
		<Button
			ref={button}
			size="sm"
			{...{ [ADD_CUSTOM_STATISTIC]: "" }}
			onClick={() => open({ project, name })}
		>
			<Plus data-icon="inline-start" />
			{t`Add custom statistic`}
		</Button>
	);
}
