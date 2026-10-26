import { WarningIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { useDraft } from "#/features/components/use-draft";
import { FieldControl, FieldMessage } from "#/features/forms/field-message";
import { nameInUse, nextNewName } from "#/features/forms/names";
import { projectLabel } from "#/features/projects/reserved-project";
import { versionLabel } from "#/features/versions/version-label";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryOptions,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryOptions,
	useCopyNetwork,
} from "#/sdk/generated/networks/networks";
import { Field, FieldLabel } from "#/ui/components/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";

export type CopyField = "project" | "name" | "version_id" | "description";

export const COPY_FIELDS: readonly CopyField[] = [
	"project",
	"name",
	"version_id",
	"description",
];

export interface CopySource {
	project: string;
	name: string;
}

export function suggestName(base: string, names: readonly string[]): string {
	return nameInUse(base, names) === undefined ? base : nextNewName(base, names);
}

export function useSourceVersions({ project, name }: CopySource) {
	const query = { enabled: project !== "" && name !== "" };
	const source = useQuery(
		getGetNetworkQueryOptions(project, name, undefined, { query }),
	);
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(project, name, undefined, { query }),
	);
	const capabilities = useQuery(capabilitiesQueryOptions());
	const isHistoryKept = keepsHistory(capabilities.data);
	return {
		current: source.data?.version_id ?? "",
		items: [...(versions.data?.items ?? [])].reverse().map((version) => ({
			value: version.version_id,
			label: versionLabel(version, isHistoryKept),
		})),
	};
}

export function useCopyNetworkInto() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const copyNetwork = useCopyNetwork();

	return {
		copy: (
			source: CopySource,
			value: {
				name: string;
				project: string;
				versionId: string;
				description: string;
			},
		) => {
			const description = value.description.trim();
			return copyNetwork.mutateAsync({
				...source,
				data: {
					name: value.name.trim(),
					project: value.project,
					...(value.versionId === "" ? {} : { version_id: value.versionId }),
					...(description === "" ? {} : { description }),
				},
			});
		},
		land: async (created: Network, from: string, onDone: () => void) => {
			await Promise.all(
				[from, created.project].map((listed) =>
					queryClient.invalidateQueries({
						queryKey: getListNetworksQueryKey(listed),
					}),
				),
			);
			toast.success(
				`Created ${created.name} in ${projectLabel(created.project)}.`,
			);
			onDone();
			await navigate({
				to: "/projects/$project/networks/$name",
				params: { project: created.project, name: created.name },
			});
		},
	};
}

export function DraftNotCopied({ project, name }: CopySource) {
	const draft = useDraft(project, name);
	return draft !== undefined && draft.entries.length > 0 ? (
		<p className="flex items-center gap-1.5 text-sm text-warning">
			<WarningIcon
				aria-hidden
				className="size-4 shrink-0 text-warning-accent"
			/>
			Your unsaved draft on {name} is not copied.
		</p>
	) : null;
}

export function VersionSelect({
	id,
	value,
	items,
	error,
	onChange,
}: {
	id: string;
	value: string;
	items: readonly { value: string; label: string }[];
	error: string | undefined;
	onChange: (versionId: string) => void;
}) {
	return (
		<Field data-invalid={error !== undefined}>
			<FieldLabel htmlFor={id}>From version</FieldLabel>
			<Select
				value={value === "" ? null : value}
				onValueChange={(next) => onChange(next ?? "")}
				items={items}
			>
				<FieldControl error={error}>
					<SelectTrigger id={id} className="w-full">
						<SelectValue placeholder="The current version" />
					</SelectTrigger>
				</FieldControl>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<FieldMessage description="The current version unless you choose another." />
		</Field>
	);
}
