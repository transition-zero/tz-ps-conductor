import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworkVersionsQueryKey,
	useRestoreNetworkVersion,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useState } from "react";
import { announceSaved, holdNetwork } from "@/features/drafts/draft-lock";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { RotateCcwIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

export interface RestoreTarget {
	project: string;
	name: string;
	version: string;
}

/**
 * Confirms a restore and writes the version. `target` is null while it is closed, and
 * `onRestored` takes the version the restore wrote.
 */
export function RestoreVersionDialog({
	target,
	onClose,
	onRestored,
}: {
	target: RestoreTarget | null;
	onClose: () => void;
	onRestored?: (written: NetworkVersion) => void;
}) {
	const [busy, setBusy] = useState(false);
	return (
		<Dialog
			open={target !== null}
			onOpenChange={(next) => {
				if (!next && !busy) onClose();
			}}
		>
			<DialogContent showCloseButton={!busy}>
				{target && (
					<RestoreVersionForm
						key={`${target.project}/${target.name}/${target.version}`}
						target={target}
						busy={busy}
						onBusyChange={setBusy}
						onClose={onClose}
						onRestored={onRestored}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RestoreVersionForm({
	target: { project, name, version },
	busy,
	onBusyChange,
	onClose,
	onRestored,
}: {
	target: RestoreTarget;
	busy: boolean;
	onBusyChange: (busy: boolean) => void;
	onClose: () => void;
	onRestored?: (written: NetworkVersion) => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const [problem, setProblem] = useState<string>();
	// Kept from the current version while this tab browses an earlier one; undefined
	// for a tab opened on this version.
	const access = useDraftAccessOf({ project, name });
	const reads = access === "reader";
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const restoring = useQuery(
		getGetNetworkVersionQueryOptions(project, name, version),
	);
	const ifMatch = network.data?.version_id ?? "";
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, ifMatch),
		enabled: ifMatch !== "",
	});
	const restore = useRestoreNetworkVersion({
		request: { headers: { "If-Match": `"${ifMatch}"` } },
	});
	useEffect(() => {
		if (reads && !busy) onClose();
	});
	const n = restoring.data?.version_number;
	const from = n === undefined ? "" : i18n.number(n);

	const submit = async () => {
		onBusyChange(true);
		try {
			const held = await holdNetwork(project, name, send);
			if (!held.ran) setProblem(held.why);
			// After the hold, so what it opens next does not meet this tab's own lock.
			else if (held.value !== undefined) {
				onRestored?.(held.value);
				onClose();
			}
		} finally {
			onBusyChange(false);
		}
	};

	// Resolves the version the restore wrote, or undefined if it wrote none.
	const send = async () => {
		if (restoring.data === undefined) return undefined;
		setProblem(undefined);
		try {
			const restored = await restore.mutateAsync({
				project,
				name,
				versionId: version,
				data: {},
			});
			announceSaved(project, name);
			track("version_restored");
			const latest = i18n.number(current.data?.version_number ?? 0);
			toast.add({
				title: t`Saved v${i18n.number(restored.version_number)}`,
				description: t`${name} is back to how v${from} was. v${latest} stays in History.`,
				type: "success",
			});
			setProblem(undefined);
			void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
			void queryClient.invalidateQueries({
				queryKey: getListProjectsQueryKey(),
			});
			return restored;
		} catch (error) {
			const refusal = problemOf(error);
			const stale =
				(error instanceof ApiError && error.status === 412) ||
				refusal?.type === "/problems/precondition-failed" ||
				refusal?.type === "/problems/version-conflict";
			if (!stale) {
				setProblem(
					refusal?.detail ?? t`Could not restore the version. Try again.`,
				);
				return undefined;
			}
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey(project, name),
				}),
				queryClient.invalidateQueries({
					queryKey: getListNetworkVersionsQueryKey(project, name),
				}),
			]);
			setProblem(
				t`Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.`,
			);
			return undefined;
		}
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Restore v${from}?`}</DialogTitle>
				<DialogDescription>
					{current.data &&
						t`v${from} is saved as a new version on top of v${i18n.number(current.data.version_number)}. v${i18n.number(current.data.version_number)} stays in History.`}
				</DialogDescription>
			</DialogHeader>
			{problem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{problem}
				</p>
			)}
			<DialogFooter>
				<Button variant="ghost" size="lg" disabled={busy} onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button
					size="lg"
					disabled={
						busy || restoring.data === undefined || current.data === undefined
					}
					onClick={() => void submit()}
				>
					<RotateCcwIcon />
					{t`Restore`}
				</Button>
			</DialogFooter>
		</>
	);
}
