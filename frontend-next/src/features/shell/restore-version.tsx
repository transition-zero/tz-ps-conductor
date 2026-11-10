import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworkVersionsQueryKey,
	useRestoreNetworkVersion,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useState } from "react";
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

function problemOf(error: unknown) {
	return error instanceof ApiError
		? (error.body as { type?: string; detail?: string } | null)
		: null;
}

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
	const n = restoring.data?.version_number;
	const from = n === undefined ? "" : i18n.number(n);

	const close = () => {
		setOpen(false);
		setProblem(undefined);
	};

	const submit = async () => {
		setBusy(true);
		try {
			await send();
		} finally {
			setBusy(false);
		}
	};

	const send = async () => {
		if (restoring.data === undefined) return;
		setProblem(undefined);
		const [line = ""] = restoring.data.title.split(/\r?\n/);
		const title = line.trim();
		try {
			const restored = await restore.mutateAsync({
				project,
				name,
				versionId: version,
				data: {
					title: title === "" ? `Restore v${n}` : `Restore v${n}: ${title}`,
				},
			});
			const [prefix] = getGetNetworkQueryKey(project, name);
			await queryClient.invalidateQueries({
				predicate: ({ queryKey: [key] }) =>
					typeof key === "string" &&
					(key === prefix || key.startsWith(`${prefix}/`)),
			});
			const latest = i18n.number(current.data?.version_number ?? 0);
			toast.add({
				title: t`Saved v${i18n.number(restored.version_number)}`,
				description: t`${name} is back to how v${from} was. v${latest} stays in History.`,
				type: "success",
			});
			close();
			void navigate({
				to: "/projects/$project/networks/$name",
				params: { project, name },
			});
		} catch (error) {
			const refusal = problemOf(error);
			const stale =
				refusal?.type === "/problems/precondition-failed" ||
				refusal?.type === "/problems/version-conflict";
			if (!stale) {
				setProblem(
					refusal?.detail ?? t`Could not restore the version. Try again.`,
				);
				return;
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
			<Button className="h-8" onClick={() => setOpen(true)}>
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
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
					>
						{problem}
					</p>
				)}
				<DialogFooter>
					<Button variant="ghost" disabled={busy} onClick={close}>
						{t`Cancel`}
					</Button>
					<Button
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
