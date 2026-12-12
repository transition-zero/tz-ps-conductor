import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ReactNode } from "react";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { WorkflowPicker } from "@/features/workflows/workflow-picker";
import { ChevronDownIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** A network to read: one of the network inputs, or one of the project's networks. */
export function WorkflowNetworkChoice({
	label,
	withInputs,
	onPickInput,
	onPickNetwork,
	className,
	children,
}: {
	label: string;
	withInputs: boolean;
	onPickInput?: (name: string) => void;
	onPickNetwork: (network: Network) => void;
	className?: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const project = routeApi.useParams({ select: (params) => params.project });
	const networks = useQuery(getListNetworksQueryOptions(project)).data?.items;
	const variables = useWorkflowEditing().form?.variables ?? [];
	return (
		<WorkflowPicker
			label={label}
			placeholder={t`Find a network`}
			className={className}
			groups={[
				{
					heading: t`Inputs`,
					items: withInputs
						? variables
								.filter((variable) => variable.type === "NetworkRef")
								.map((variable) => ({
									key: `input:${variable.name}`,
									label: variable.name,
									isCode: true,
									className: "text-brand",
									onSelect: () => onPickInput?.(variable.name),
								}))
						: [],
				},
				{
					heading: t`Networks in ${project}`,
					items: (networks ?? []).map((network) => ({
						key: `network:${network.name}`,
						label: `${network.project} / ${network.name}`,
						detail: network.framework,
						onSelect: () => onPickNetwork(network),
					})),
				},
			]}
		>
			{children}
			<ChevronDownIcon aria-hidden className="size-3 text-foreground-faint" />
		</WorkflowPicker>
	);
}
