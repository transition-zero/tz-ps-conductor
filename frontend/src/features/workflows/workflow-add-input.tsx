import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowVariable } from "@tz-ps-conductor/sdk/generated/model/workflowVariable";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListWorkflowVariableTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { INPUT_STEMS, VALUE_CHIP_CLASS } from "@/features/workflows/constants";
import { setVariables } from "@/features/workflows/form";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { nextInputName } from "@/features/workflows/utils";
import { cn } from "@/lib/utils";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { PlusIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

// The backend refuses an input with no default after one that has a default.
function withInput(
	variables: readonly WorkflowVariable[],
	added: WorkflowVariable,
): WorkflowVariable[] {
	if (added.default !== undefined) return [...variables, added];
	const at = variables.findIndex((variable) => variable.default !== undefined);
	return at === -1
		? [...variables, added]
		: [...variables.slice(0, at), added, ...variables.slice(at)];
}

/** + Add input: a menu of the server's variable types, Network with the project's networks. */
export function WorkflowAddInput() {
	const { t } = useLingui();
	const { edit } = useWorkflowEditing();
	const project = routeApi.useParams({ select: (params) => params.project });
	const types = useQuery({
		...getListWorkflowVariableTypesQueryOptions(),
		staleTime: Number.POSITIVE_INFINITY,
	}).data?.items;
	const networks = useQuery(getListNetworksQueryOptions(project)).data?.items;
	const add = (make: (name: (stem: string) => string) => WorkflowVariable) =>
		edit((current) =>
			setVariables(current, (variables) =>
				withInput(
					variables,
					make((stem) => nextInputName(variables, stem)),
				),
			),
		);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				className={cn(
					VALUE_CHIP_CLASS,
					"border-dashed text-foreground-faint hover:text-foreground",
				)}
			>
				<PlusIcon aria-hidden className="size-3" />
				{t`Add input`}
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="min-w-44">
				{(types ?? []).map((type) =>
					type.name === "NetworkRef" ? (
						<DropdownMenuSub key={type.name}>
							<DropdownMenuSubTrigger>{type.label}</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="min-w-56">
								{(networks ?? []).map((network) => (
									<DropdownMenuItem
										key={network.name}
										onClick={() =>
											add((name) => ({
												name: name(INPUT_STEMS.network),
												type: "NetworkRef",
												framework: network.framework,
												default: {
													project: network.project,
													name: network.name,
												},
											}))
										}
									>
										{`${network.project} / ${network.name}`}
									</DropdownMenuItem>
								))}
								{networks?.length === 0 && (
									<DropdownMenuItem disabled>
										{t`This project has no networks.`}
									</DropdownMenuItem>
								)}
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					) : (
						<DropdownMenuItem
							key={type.name}
							onClick={() =>
								add((name) => ({
									name: name(INPUT_STEMS.value),
									type: type.name,
								}))
							}
						>
							{type.label}
						</DropdownMenuItem>
					),
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
