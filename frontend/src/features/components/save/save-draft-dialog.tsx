import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect } from "react";
import type { DraftRecord } from "../draft/record";
import { useDraftRecord } from "../draft/store";
import { typeMaps } from "../type-label";
import { SaveVersionDialog } from "./save-dialog";

// The draft's one Save, for a caller that must save before it goes on. A stale draft
// closes it, for the draft bar to re-apply.
export function SaveDraftDialog({
	project,
	network,
	heading,
	open,
	onOpenChange,
	onSaved,
}: {
	project: string;
	network: string;
	heading: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSaved: (version: string, saved: DraftRecord) => void;
}) {
	const navigate = useNavigate();
	const draft = useDraftRecord(project, network);
	const framework = useQuery(getGetNetworkQueryOptions(project, network)).data
		?.framework;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	});
	// The caller keeps its open state, so a draft another tab saved or discarded would
	// reopen this on the next edit.
	useEffect(() => {
		if (open && draft === undefined) {
			onOpenChange(false);
		}
	}, [open, draft, onOpenChange]);
	if (
		!open ||
		draft === undefined ||
		framework === undefined ||
		types.data === undefined
	) {
		return null;
	}
	const close = () => onOpenChange(false);
	return (
		<SaveVersionDialog
			project={project}
			network={network}
			framework={framework}
			draft={draft}
			types={typeMaps(types.data.items)}
			heading={heading}
			onClose={close}
			onRefused={() => {}}
			onGoTo={(refusal) => {
				close();
				void navigate({
					to: "/projects/$project/networks/$name/components/$type",
					params: { project, name: network, type: refusal.entry.type },
				});
			}}
			onStale={close}
			onSaved={onSaved}
		/>
	);
}
