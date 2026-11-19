import { PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
	getGetNetworkQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useState } from "react";
import {
	useShownOlderVersion,
	versionSearch,
} from "#/features/components/older-version";
import { NewNetworkDialog } from "#/features/networks/new-network-dialog";
import { formatCount } from "#/lib/format-number";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import { Skeleton } from "#/ui/components/skeleton";
import { CrumbPicker, PickerItem } from "./crumb-picker";

export function NetworkPicker({
	project,
	current,
	label,
}: {
	project: string;
	current: string;
	label?: ReactNode;
}) {
	const [creating, setCreating] = useState(false);

	return (
		<>
			<CrumbPicker label={label} triggerLabel="Switch network">
				<NetworkList
					project={project}
					current={current}
					onCreate={() => setCreating(true)}
				/>
			</CrumbPicker>
			<NewNetworkDialog
				project={project}
				open={creating}
				onOpenChange={setCreating}
			/>
		</>
	);
}

function PickerMessage({ children }: { children: ReactNode }) {
	return <p className="px-3 py-2 text-muted-foreground text-sm">{children}</p>;
}

// Mounted only while the picker is open, so a page reads its project's networks only
// when they are asked for.
function NetworkList({
	project,
	current,
	onCreate,
}: {
	project: string;
	current: string;
	onCreate: () => void;
}) {
	const navigate = useNavigate();
	const networks = useQuery(getListNetworksQueryOptions(project));
	if (networks.data === undefined) {
		return networks.isError ? (
			<PickerMessage>Networks could not be loaded.</PickerMessage>
		) : (
			<Skeleton className="m-2 h-8" />
		);
	}
	return (
		<Command label="Filter networks">
			<CommandInput placeholder="Filter networks" />
			<CommandList>
				<CommandEmpty>No networks match.</CommandEmpty>
				<CommandGroup>
					{networks.data.items.map(({ name }) => (
						<PickerItem
							key={name}
							value={name}
							current={name === current}
							onSelect={() =>
								void navigate({
									to: "/projects/$project/networks/$name",
									params: { project, name },
								})
							}
						>
							{name}
						</PickerItem>
					))}
				</CommandGroup>
				<CommandSeparator />
				<CommandGroup>
					<PickerItem
						value="/new"
						keywords={["New network"]}
						onSelect={onCreate}
					>
						<PlusIcon />
						New network
					</PickerItem>
				</CommandGroup>
			</CommandList>
		</Command>
	);
}

export function TypePicker({
	project,
	network,
	current,
	label,
}: {
	project: string;
	network: string;
	current: string;
	label?: ReactNode;
}) {
	const navigate = useNavigate();
	const read = useQuery(getGetNetworkQueryOptions(project, network));
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(read.data?.framework ?? ""),
		enabled: read.data !== undefined,
	});
	const older = useShownOlderVersion(project, network, read.data?.version_id);
	const counts = read.data?.component_counts ?? {};

	return (
		<CrumbPicker label={label} triggerLabel="Switch component type">
			{types.data === undefined ? (
				read.isError || types.isError ? (
					<PickerMessage>Component types could not be loaded.</PickerMessage>
				) : (
					<Skeleton className="m-2 h-8" />
				)
			) : (
				<Command label="Filter component types">
					<CommandInput placeholder="Filter component types" />
					<CommandList>
						<CommandEmpty>No component types match.</CommandEmpty>
						<CommandGroup>
							{types.data.items.map((type) => (
								<PickerItem
									key={type.url_token}
									value={type.url_token}
									keywords={[type.component_type]}
									current={type.url_token === current}
									onSelect={() =>
										void navigate({
											to: "/projects/$project/networks/$name/components/$type",
											params: { project, name: network, type: type.url_token },
											search: versionSearch(older),
										})
									}
								>
									<span className="flex-1">{type.component_type}</span>
									<span className="text-muted-foreground text-xs tabular-nums">
										{formatCount(counts[type.url_token] ?? 0)}
									</span>
								</PickerItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			)}
		</CrumbPicker>
	);
}
