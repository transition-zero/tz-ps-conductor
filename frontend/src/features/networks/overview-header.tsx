import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	getListNetworkVersionsQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	announceSaved,
	holdHandover,
	reserveDraft,
	unreserved,
	writeRefusal,
} from "@/features/drafts/draft-lock";
import { moveDraftOnRename } from "@/features/drafts/move-on-rename";
import { holdUnload } from "@/features/drafts/store";
import { nameRefusal } from "@/features/forms/names";
import {
	type Refusal,
	useGuardedEdit,
} from "@/features/networks/use-guarded-edit";
import { beginSave, endSave } from "@/features/networks/use-name-being-saved";
import { useRenameNetwork } from "@/features/networks/use-rename-network";
import { renameInLists } from "@/features/networks/utils";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { NETWORK_OVERVIEW, useFollowRename } from "@/lib/follow-rename";
import { invalidatePath, removePath } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Editable,
	EditableInput,
	EditablePreview,
	EditableTextarea,
} from "@/ui/editable";
import { toast } from "@/ui/toast";

export function OverviewHeader({
	network,
	readOnly,
	onRenamed,
}: {
	network: Network;
	readOnly: boolean;
	onRenamed?: (to: string) => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const followRename = useFollowRename();
	const { project, name } = network;
	const networkPath = getGetNetworkQueryKey(project, name)[0];
	const [renaming, setRenaming] = useState(false);
	const [typed, setTyped] = useState<string>();
	const [lockRefusal, setLockRefusal] = useState<string>();
	const [describeRefusal, setDescribeRefusal] = useState<string>();
	const title = useGuardedEdit(network);
	const description = useGuardedEdit(network);

	const others = useQuery({
		...getListNetworksQueryOptions(project),
		enabled: !readOnly,
	});
	if (isApiNotFound(others.error)) throw notFound();
	const otherNames =
		others.data?.items.map((item) => item.name).filter((n) => n !== name) ?? [];
	const taken = (to: string) => {
		const name = to.trim();
		return t`A network named ${name} already exists in this project.`;
	};
	const typedRefusal =
		typed === undefined
			? undefined
			: nameRefusal(typed, otherNames, taken(typed));

	const refusalOf = (
		error: unknown,
		fallback: string,
		to?: string,
	): Refusal => {
		const problem = problemOf(error);
		if (
			(error instanceof ApiError && error.status === 412) ||
			problem?.type === "/problems/precondition-failed" ||
			problem?.type === "/problems/version-conflict"
		)
			return { message: t`${name} changed since you opened it.`, stale: true };
		if (to !== undefined && problem?.type === "/problems/network-exists")
			return { message: taken(to) };
		return { message: problem?.detail ?? fallback };
	};

	function refuseHere(why: string): never {
		setLockRefusal(why);
		throw new Error(why);
	}

	const rename = async (to: string) => {
		const done = await holdHandover(
			project,
			name,
			async () => {
				await renameNow(to);
				return true;
			},
			false,
		);
		if (done === undefined) refuseHere(writeRefusal(project, name));
	};

	const renameNow = async (to: string) => {
		const refused = nameRefusal(to, otherNames, taken(to));
		if (refused !== undefined) {
			setTyped(to);
			throw new Error(refused);
		}
		const reservation = await reserveDraft(project, name, to);
		if (reservation === "taken")
			refuseHere(
				t`Another tab has a network named ${to} open, so this one was not renamed.`,
			);
		if (reservation === "refused")
			refuseHere(
				t`This browser could not reserve the name ${to}, so the network was not renamed. Try again.`,
			);
		setLockRefusal(undefined);
		const saving = { project, from: name, to };
		beginSave(saving);
		try {
			const renamed = await holdUnload(
				(async () => {
					let saved: Network;
					try {
						saved = await title.save({ name: to }, (error) =>
							refusalOf(error, t`Could not rename the network. Try again.`, to),
						);
					} catch (error) {
						reservation.cancel();
						throw error;
					}
					description.follow(saved);
					queryClient.setQueryData(
						getGetNetworkQueryKey(project, saved.name),
						saved,
					);
					setTyped(undefined);
					if (saved.name !== to) reservation.cancel();
					await moveDraftOnRename(
						project,
						name,
						saved.name,
						saved.name === to ? reservation : unreserved,
						saved.version_id ?? undefined,
					);
					// After the draft move: a list that names the new name offers a link to
					// a page that can write a second draft under it.
					await renameInLists(queryClient, {
						project,
						from: name,
						to: saved.name,
					});
					return saved;
				})(),
			);
			let followed = false;
			await followRename(
				{ to: NETWORK_OVERVIEW, params: { project, name } },
				{ to: NETWORK_OVERVIEW, params: { project, name: renamed.name } },
				() => {
					followed = true;
					onRenamed?.(renamed.name);
				},
			);
			if (!followed) reservation.cancel();
			removePath(queryClient, networkPath);
			queryClient.removeQueries({
				queryKey: getListRunsQueryKey({ project, network: name }),
			});
			toast.add({ title: t`Network renamed`, type: "success" });
			for (const queryKey of [
				getListAllNetworksQueryKey(),
				getListNetworksQueryKey(project),
			])
				void queryClient.invalidateQueries({ queryKey });
			// Every run names its network, so every runs listing reads the old name until
			// it is read again: Home's recent runs and the activity tray as well as this
			// network's own.
			void invalidatePath(queryClient, getListRunsQueryKey()[0]);
		} finally {
			// After the navigation, so the crumb reads the name being saved until the URL
			// carries it.
			endSave(saving);
		}
	};

	const describe = async (text: string) => {
		setDescribeRefusal(undefined);
		const updated = await holdHandover(
			project,
			name,
			async () => {
				const saved = await description.save({ description: text }, (error) =>
					refusalOf(error, t`Could not save the description. Try again.`),
				);
				announceSaved(project, name);
				return saved;
			},
			false,
		);
		if (updated === undefined) {
			const why = writeRefusal(project, name);
			setDescribeRefusal(why);
			throw new Error(why);
		}
		title.follow(updated);
		queryClient.setQueryData(getGetNetworkQueryKey(project, name), updated);
		for (const queryKey of [
			getGetNetworkQueryKey(project, name),
			getListNetworkVersionsQueryKey(project, name),
			getListAllNetworksQueryKey(),
			getListNetworksQueryKey(project),
		])
			void queryClient.invalidateQueries({ queryKey });
	};

	const startRename = () => {
		title.begin();
		setRenaming(true);
	};

	const asked = useRenameNetwork(
		({ target }) => target?.project === project && target.name === name,
	);
	const answer = useEffectEvent(() => {
		useRenameNetwork.getState().close();
		if (!readOnly) startRename();
	});
	useEffect(() => {
		if (asked) answer();
	}, [asked]);

	const titleRefusal =
		title.refusal ??
		(typedRefusal ? { message: typedRefusal } : undefined) ??
		(lockRefusal ? { message: lockRefusal } : undefined);

	return (
		<section className="flex min-w-0 flex-col gap-1">
			<Editable
				value={name}
				onSubmit={rename}
				readOnly={readOnly}
				editing={renaming}
				onEditingChange={(next) => (next ? startRename() : setRenaming(false))}
				onCancel={() => {
					title.end();
					setTyped(undefined);
					setLockRefusal(undefined);
				}}
				aria-label={t`Network name`}
				className="-ms-2"
			>
				<h1 className="text-title leading-tight font-semibold">
					<EditablePreview className="truncate whitespace-nowrap" />
					<EditableInput
						aria-invalid={titleRefusal !== undefined}
						aria-describedby={
							titleRefusal ? "overview-title-refusal" : undefined
						}
						onChange={(event) => {
							title.dismiss();
							setLockRefusal(undefined);
							setTyped(event.target.value);
						}}
					/>
				</h1>
				<RefusalLine
					id="overview-title-refusal"
					refusal={titleRefusal}
					onReload={title.reload}
				/>
				{title.reloaded && <ReloadedLine text={title.reloaded.name} />}
			</Editable>
			<OverviewDescription
				value={network.description ?? ""}
				readOnly={readOnly}
				onSubmit={describe}
				onBegin={description.begin}
				onCancel={() => {
					description.end();
					setDescribeRefusal(undefined);
				}}
				onType={() => {
					description.dismiss();
					setDescribeRefusal(undefined);
				}}
				refusal={
					description.refusal ??
					(describeRefusal ? { message: describeRefusal } : undefined)
				}
				reloaded={description.reloaded?.description}
				onReload={description.reload}
			/>
		</section>
	);
}

function RefusalLine({
	id,
	refusal,
	onReload,
}: {
	id: string;
	refusal: Refusal | undefined;
	onReload: () => Promise<boolean>;
}) {
	const { t } = useLingui();
	if (refusal === undefined) return null;
	return (
		<p
			id={id}
			role="alert"
			className="flex items-center gap-2 px-2 text-sm text-destructive"
		>
			{refusal.message}
			{refusal.stale && (
				<Button
					variant="link"
					size="xs"
					className="px-0"
					onClick={(event) => {
						const editor = event.currentTarget
							.closest("[data-slot=editable]")
							?.querySelector<HTMLElement>("input, textarea");
						void onReload().then((current) => {
							if (current) editor?.focus();
						});
					}}
				>
					{t`Reload`}
				</Button>
			)}
		</p>
	);
}

function ReloadedLine({ text }: { text: string }) {
	const { t } = useLingui();
	const reads = text === "" ? t`No description.` : text;
	return (
		<p className="px-2 text-sm whitespace-pre-line text-foreground-secondary">
			{t`Now reads: ${reads}`}
		</p>
	);
}

function OverviewDescription({
	value,
	readOnly,
	onSubmit,
	onBegin,
	onCancel,
	onType,
	refusal,
	reloaded,
	onReload,
}: {
	value: string;
	readOnly: boolean;
	onSubmit: (text: string) => Promise<void>;
	onBegin: () => void;
	onCancel: () => void;
	onType: () => void;
	refusal: Refusal | undefined;
	reloaded: string | null | undefined;
	onReload: () => Promise<boolean>;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [long, setLong] = useState(false);
	const [editing, setEditing] = useState(false);
	const preview = useRef<HTMLElement>(null);

	useLayoutEffect(() => {
		const element = preview.current;
		if (!element || open || editing) return;
		const check = () =>
			setLong(value !== "" && element.scrollHeight > element.clientHeight + 1);
		check();
		const observer = new ResizeObserver(check);
		observer.observe(element);
		return () => observer.disconnect();
	}, [value, open, editing]);

	return (
		<Editable
			value={value}
			onSubmit={onSubmit}
			readOnly={readOnly}
			placeholder={t`No description.`}
			onEditingChange={(next) => {
				setEditing(next);
				if (next) onBegin();
			}}
			onCancel={onCancel}
			aria-label={t`Description`}
			className="-ms-2 max-w-190 text-lead text-foreground-secondary data-empty:text-foreground-faint"
		>
			<EditablePreview
				ref={preview}
				className={cn("hover:bg-transparent", !open && "line-clamp-2")}
			/>
			<EditableTextarea
				aria-invalid={refusal !== undefined}
				aria-describedby={refusal ? "overview-description-refusal" : undefined}
				onChange={onType}
				placeholder={t`No description.`}
				className="max-h-20 w-auto max-w-full align-top text-foreground"
			/>
			{!editing && (long || open) && (
				<Button
					variant="link"
					size="xs"
					onClick={() => setOpen((was) => !was)}
					className="text-foreground-secondary hover:text-foreground"
				>
					{open ? t`Less` : t`More`}
				</Button>
			)}
			<RefusalLine
				id="overview-description-refusal"
				refusal={refusal}
				onReload={onReload}
			/>
			{reloaded !== undefined && <ReloadedLine text={reloaded ?? ""} />}
		</Editable>
	);
}
