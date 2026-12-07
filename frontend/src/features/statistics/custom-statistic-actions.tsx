import { useLingui } from "@lingui/react/macro";
import { useRouterState } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useRef } from "react";
import { useCustomStatisticPanel } from "@/features/statistics/use-custom-statistic-panel";
import { useDeleteCustomStatistic } from "@/features/statistics/use-delete-custom-statistic";
import {
	takeReturnFocus,
	useReturnFocus,
} from "@/features/statistics/use-return-focus";
import type { AddCustomStatisticPlace } from "@/features/statistics/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon, PencilIcon, Trash2Icon } from "@/ui/icons";

export function CustomStatisticActions({
	network: { project, name },
	statistic,
	place,
}: {
	network: Network;
	statistic: string;
	place: AddCustomStatisticPlace;
}) {
	const { t } = useLingui();
	const edit = useCustomStatisticPanel((state) => state.open);
	const remove = useDeleteCustomStatistic((state) => state.open);
	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});
	const trigger = useRef<HTMLButtonElement>(null);
	const request = useReturnFocus((state) => state.request);
	useEffect(() => {
		if (
			request?.kind !== "actions" ||
			request.project !== project ||
			request.network !== name ||
			request.statistic !== statistic
		)
			return;
		takeReturnFocus(trigger.current, request);
	}, [request, project, name, statistic]);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				ref={trigger}
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Actions for ${statistic}`}
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					onClick={() => edit({ project, name, editing: statistic }, place)}
				>
					<PencilIcon />
					{t`Edit`}
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem
					variant="destructive"
					onClick={() => remove({ project, name, statistic, path: pathname })}
				>
					<Trash2Icon />
					{t`Delete`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
