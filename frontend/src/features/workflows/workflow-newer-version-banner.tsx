import { useLingui } from "@lingui/react/macro";
import {
	type QueryClient,
	useIsMutating,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	type Drafts,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import {
	newerOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { Button } from "@/ui/button";
import { TriangleAlertIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

// The editor reads the workflow as static, which an invalidation does not read again.
// Answers what the cache keeps, which a newer version written meanwhile outranks.
const readAgain = async (
	queryClient: QueryClient,
	project: string,
	workflow: string,
) => {
	const options = storedWorkflowQueryOptions(project, workflow);
	const fetched = await queryClient.fetchQuery({ ...options, staleTime: 0 });
	return queryClient.getQueryData(options.queryKey) ?? fetched;
};

/**
 * Shown while the edits to a stored workflow build on an older version than the stored
 * one: a save refused as stale re-reads it, and a draft opened from an earlier session
 * may already be behind. Hidden while a save of the workflow is in flight, whose answer
 * moves both. Edits on a version the cache does not hold may be on a newer one, so the
 * workflow is read again before the banner offers it, unless a stale save just read it;
 * and once another tab drops the edits, as its save does, the workflow is read again too.
 */
export function WorkflowNewerVersionBanner({
	project,
	workflow,
}: {
	project: string;
	workflow: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const base = useWorkflowDrafts(
		(state) =>
			workflowDraftOf(state.drafts, project, workflow, "stored")?.baseVersionId,
	);
	const stored = useQuery({
		...storedWorkflowQueryOptions(project, workflow),
		staleTime: "static",
	}).data;
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, workflow) }) > 0;
	const behind =
		base === undefined ||
		stored === undefined ||
		base === stored.version.version_id
			? undefined
			: JSON.stringify([base, stored.version.version_id]);
	const savedRead = useWorkflowSaved((state) => {
		const newer = newerOf(state.newer, project, workflow);
		return newer && JSON.stringify([newer.base, newer.read]);
	});
	const [checked, setChecked] = useState<string>();
	const confirmed = behind === savedRead ? savedRead : checked;
	useEffect(() => {
		if (isSaving || behind === undefined || behind === confirmed) return;
		let isCurrent = true;
		const [held] = JSON.parse(behind) as [string, string];
		readAgain(queryClient, project, workflow)
			.then((read) => {
				if (isCurrent)
					setChecked(JSON.stringify([held, read.version.version_id]));
			})
			.catch(() => undefined);
		return () => {
			isCurrent = false;
		};
	}, [isSaving, behind, confirmed, queryClient, project, workflow]);
	useEffect(() => {
		let held = false;
		const isHeld = (state: { drafts: Drafts }) =>
			workflowDraftOf(state.drafts, project, workflow, "stored") !== undefined;
		const stopBefore = useWorkflowDrafts.persist.onHydrate((state) => {
			held = isHeld(state);
		});
		const stopAfter = useWorkflowDrafts.persist.onFinishHydration((state) => {
			if (held && !isHeld(state))
				void readAgain(queryClient, project, workflow).catch(() => undefined);
		});
		return () => {
			stopBefore();
			stopAfter();
		};
	}, [queryClient, project, workflow]);
	if (
		stored === undefined ||
		isSaving ||
		behind === undefined ||
		behind !== confirmed
	)
		return null;
	const reload = async () => {
		try {
			await useWorkflowDrafts.getState().discard(project, workflow, "stored");
		} catch {
			toast.add({
				title: t`Could not discard the workflow in this browser.`,
				type: "error",
			});
		}
	};
	const number = i18n.number(stored.version.version_number);
	return (
		<div
			role="alert"
			className="flex shrink-0 items-center gap-3 border-b border-warning/40 bg-warning/10 px-3.5 py-2 text-sm"
		>
			<TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
			<span className="font-medium">{t`This workflow changed since you opened it.`}</span>
			<span className="text-foreground-secondary">{t`Someone saved version ${number}.`}</span>
			<span className="grow" />
			<Button size="sm" variant="outline" onClick={() => void reload()}>
				{t`Reload`}
			</Button>
			<Button
				size="sm"
				onClick={() =>
					useWorkflowDrafts
						.getState()
						.rebase(project, workflow, stored.version.version_id)
				}
			>
				{t`Keep my changes`}
			</Button>
		</div>
	);
}
