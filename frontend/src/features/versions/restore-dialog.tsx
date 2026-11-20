import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getGetNetworkQueryKey,
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsSuspenseQueryOptions,
	restoreNetworkVersion,
	useRestoreNetworkVersion,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { DescriptionTextarea } from "#/features/forms/description-textarea";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { invalidateLanded } from "#/features/networks/latest-run";
import { track } from "#/features/product-tips/track";
import { invalidateAll } from "#/lib/invalidate-all";
import { Alert } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Input } from "#/ui/components/input";
import { Label } from "#/ui/components/label";
import { findVersion } from "./version-label";

const STALE =
	"Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.";

function defaultTitle(version: NetworkVersion): string {
	const [line = ""] = version.title.split(/\r?\n/);
	return line.trim() === ""
		? `Restore v${version.version_number}`
		: `Restore v${version.version_number}: ${line.trim()}`;
}

export function RestoreVersionDialog({
	project,
	name,
	version,
	onClose,
	onCompare,
}: {
	project: string;
	name: string;
	version: NetworkVersion;
	onClose: () => void;
	// Left out where the page already compares this version with the current one.
	onCompare?: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const { data: versions } = useSuspenseQuery(
		getListNetworkVersionsSuspenseQueryOptions(project, name),
	);
	const current = findVersion(versions.items, network.version_id);
	const [title, setTitle] = useState(() => defaultTitle(version));
	const [description, setDescription] = useState("");
	const [problem, setProblem] = useState<string>();
	const [settling, setSettling] = useState(false);
	// isPending reaches React a tick after mutateAsync, so a second click can land first.
	const sending = useRef(false);
	const ifMatch = network.version_id;
	const restore = useRestoreNetworkVersion({
		mutation: {
			mutationFn: ({ project, name, versionId, data }) =>
				restoreNetworkVersion(project, name, versionId, data, {
					headers: ifMatch ? { "If-Match": `"${ifMatch}"` } : {},
				}),
		},
	});
	const busy = restore.isPending || settling;

	const submit = async () => {
		if (sending.current) {
			return;
		}
		sending.current = true;
		try {
			await send();
		} finally {
			sending.current = false;
		}
	};

	const send = async () => {
		setProblem(undefined);
		let restored: NetworkVersion;
		try {
			restored = await restore.mutateAsync({
				project,
				name,
				versionId: version.version_id,
				data: {
					title: title.trim(),
					...(description.trim() !== "" && { description }),
				},
			});
		} catch (error) {
			const refusal = readProblem(error);
			const slug = refusal === undefined ? undefined : problemSlug(refusal);
			if (slug === "precondition-failed" || slug === "version-conflict") {
				setSettling(true);
				await invalidateAll(queryClient, [
					getGetNetworkQueryKey(project, name),
					getListNetworkVersionsQueryKey(project, name),
				]);
				setSettling(false);
				setProblem(STALE);
				return;
			}
			setProblem(
				refusal?.detail ?? "Could not restore the version. Try again.",
			);
			return;
		}
		track("version_restored");
		setSettling(true);
		await Promise.all([
			invalidateLanded(queryClient, project, name),
			queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() }),
		]);
		toast.success(
			`Restored v${version.version_number} as v${restored.version_number}.`,
		);
		onClose();
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name },
		});
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) {
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
				<DialogHeader>
					<DialogTitle>Restore v{version.version_number}?</DialogTitle>
					<DialogDescription>
						A new version is written on top of the current one
						{current === undefined ? "" : ` (v${current.version_number})`} with
						v{version.version_number}'s content. Nothing is deleted from the
						history.
					</DialogDescription>
				</DialogHeader>
				{problem !== undefined && (
					<Alert variant="destructive">
						<p>{problem}</p>
					</Alert>
				)}
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="restore-title">Title</Label>
					<Input
						id="restore-title"
						value={title}
						disabled={busy}
						onChange={(event) =>
							setTitle(event.target.value.replace(/[\r\n]+/g, " "))
						}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<div className="flex items-baseline justify-between">
						<Label htmlFor="restore-description">Description</Label>
						<span className="text-muted-foreground text-xs">optional</span>
					</div>
					<DescriptionTextarea
						id="restore-description"
						value={description}
						disabled={busy}
						placeholder="Why you are going back"
						onChange={(event) => setDescription(event.target.value)}
					/>
				</div>
				<p className="rounded-md border border-warning-accent/40 bg-warning-accent/10 px-3 py-2 text-sm">
					The network's results are cleared, as for any edit: run it again to
					solve v{version.version_number}'s content. An open draft on this
					network will need re-applying.
				</p>
				<DialogFooter>
					<Button variant="outline" disabled={busy} onClick={onClose}>
						Cancel
					</Button>
					{onCompare !== undefined && (
						<Button variant="outline" disabled={busy} onClick={onCompare}>
							Compare with current first
						</Button>
					)}
					<Button
						disabled={busy || title.trim() === ""}
						onClick={() => void submit()}
					>
						{current === undefined
							? "Restore"
							: `Restore as v${current.version_number + 1}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
