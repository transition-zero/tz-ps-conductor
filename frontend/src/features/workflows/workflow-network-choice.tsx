import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ReactNode } from "react";
import { isLoopKeyword, type Scope } from "@/features/workflows/scope";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { WorkflowPicker } from "@/features/workflows/workflow-picker";
import { ChevronDownIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowNetworkChoice({
	id,
	label,
	scope,
	withInputs,
	onPickInput,
	onPickNetwork,
	onNewName,
	className,
	invalid,
	describedBy,
	children,
}: {
	id?: string;
	label: string;
	scope?: Scope;
	withInputs: boolean;
	onPickInput?: (name: string) => void;
	onPickNetwork: (network: Network) => void;
	// Takes a name typed in for a network the project does not hold, and lists none it does.
	onNewName?: (network: { project: string; name: string }) => void;
	className?: string;
	invalid?: boolean;
	describedBy?: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const project = routeApi.useParams({ select: (params) => params.project });
	// Read here, not in `refusal`, so the query tracks both before the list first opens.
	const { data, isError } = useQuery(getListNetworksQueryOptions(project));
	const networks = data?.items;
	const { form, isReadOnly } = useWorkflowEditing();
	const variables = form?.variables ?? [];
	const refusal = (name: string) => {
		if (networks === undefined)
			return isError
				? t`Could not read the networks in ${project}`
				: t`Waiting for the networks in ${project}`;
		return networks.some((network) => network.name === name)
			? t`${name} already exists`
			: undefined;
	};
	if (isReadOnly) return <span className={className}>{children}</span>;
	return (
		<WorkflowPicker
			id={id}
			label={label}
			placeholder={
				onNewName === undefined ? t`Find a network` : t`Name the new network`
			}
			onTyped={
				onNewName === undefined
					? undefined
					: {
							label: (name) => t`Use “${name}” as a new network`,
							onSelect: (name) => {
								if (refusal(name) === undefined) onNewName({ project, name });
							},
							refusal,
						}
			}
			className={className}
			invalid={invalid}
			describedBy={describedBy}
			groups={[
				{
					heading: t`Inputs`,
					items: withInputs
						? variables
								.filter((variable) => variable.type === "NetworkRef")
								.map((variable) => {
									const loop =
										scope !== undefined && isLoopKeyword(scope, variable.name)
											? scope.loopKeywords?.[variable.name]
											: undefined;
									return {
										key: `input:${variable.name}`,
										label: variable.name,
										detail:
											loop === undefined ? undefined : t`Taken by ${loop}`,
										isDisabled: loop !== undefined,
										isCode: true,
										className: "text-brand",
										onSelect: () => onPickInput?.(variable.name),
									};
								})
						: [],
				},
				{
					heading: t`Networks in ${project}`,
					items: (onNewName === undefined ? (networks ?? []) : []).map(
						(network) => ({
							key: `network:${network.name}`,
							label: `${network.project} / ${network.name}`,
							detail: network.framework,
							onSelect: () => onPickNetwork(network),
						}),
					),
				},
			]}
		>
			{children}
			<ChevronDownIcon aria-hidden className="size-3 text-foreground-faint" />
		</WorkflowPicker>
	);
}
