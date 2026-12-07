import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworkVersionsQueryKey,
	useRestoreNetworkVersion,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useState } from "react";
import { announceSaved, holdNetwork } from "@/features/drafts/draft-lock";
import { TakeOverButton } from "@/features/drafts/take-over-button";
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

export function RestoreVersion({
	project,
	name,
	version,
}: {
	project: string;
	name: string;
	version: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const [problem, setProblem] = useState<string>();
	const [busy, setBusy] = useState(false);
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
	if (reads && open && !busy) {
		setOpen(false);
		setProblem(undefined);
	}
	const n = restoring.data?.version_number;
	const from = n === undefined ? "" : i18n.number(n);

	const close = () => {
		setOpen(false);
		setProblem(undefined);
	};

	const submit = async () => {
		setBusy(true);
		try {
			const held = await holdNetwork(project, name, send);
			if (!held.ran) setProblem(held.why);
			// After the hold, so this tab does not meet its own lock on the way.
			else if (held.value)
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project, name },
				});
		} finally {
			setBusy(false);
		}
	};

	// Resolves whether the version was restored.
	const send = async () => {
		if (restoring.data === undefined) return false;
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
			close();
			void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
			void queryClient.invalidateQueries({
				queryKey: getListProjectsQueryKey(),
			});
			return true;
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
				return false;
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
			return false;
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (busy) return;
				if (next) setOpen(true);
				else close();
			}}
		>
			{reads && <TakeOverButton project={project} name={name} />}
			<Button
				disabled={access === "reader" || access === "pending"}
				onClick={() => setOpen(true)}
			>
				<RotateCcwIcon />
				{t`Restore this version…`}
			</Button>
			<DialogContent showCloseButton={!busy}>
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
					<Button variant="ghost" size="lg" disabled={busy} onClick={close}>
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
			</DialogContent>
		</Dialog>
	);
}
