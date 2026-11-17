import { WarningIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import {
	getListNetworksQueryKey,
	useCopyNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { toast } from "sonner";
import { useDraft } from "#/features/components/use-draft";
import { nameInUse, nextNewName } from "#/features/forms/names";
import { invalidateNetworkLists } from "#/features/networks/network-lists";
import { track } from "#/features/product-tips/track";
import { projectLabel } from "#/features/projects/reserved-project";

export type CopyField = "project" | "name" | "description";

export const COPY_FIELDS: readonly CopyField[] = [
	"project",
	"name",
	"description",
];

export interface CopySource {
	project: string;
	name: string;
}

export function suggestName(base: string, names: readonly string[]): string {
	return nameInUse(base, names) === undefined ? base : nextNewName(base, names);
}

export function useCopyNetworkInto() {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const copyNetwork = useCopyNetwork();

	return {
		copy: async (
			source: CopySource,
			value: {
				name: string;
				project: string;
				versionId?: string;
				description: string;
			},
		) => {
			const description = value.description.trim();
			const copied = await copyNetwork.mutateAsync({
				...source,
				data: {
					name: value.name.trim(),
					project: value.project,
					...(value.versionId === undefined
						? {}
						: { version_id: value.versionId }),
					...(description === "" ? {} : { description }),
				},
			});
			track("network_copied");
			return copied;
		},
		land: async (created: Network, from: string, onDone: () => void) => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: getListNetworksQueryKey(from),
				}),
				invalidateNetworkLists(queryClient, created.project),
			]);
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
