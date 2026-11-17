import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import type { Network } from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListNetworksQueryOptions,
	updateNetwork,
	useUpdateNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useLayoutEffect, useRef, useState } from "react";
import { nameRefusal } from "@/features/forms/names";
import { OverviewActions } from "@/features/networks/overview-actions";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidateUnder, removePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Editable,
	EditableInput,
	EditablePreview,
	EditableTextarea,
} from "@/ui/editable";
import { toast } from "@/ui/toast";

type Refusal = { message: string; stale?: boolean };

export function OverviewHeader({
	network,
	readOnly,
}: {
	network: Network;
	readOnly: boolean;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const router = useRouter();
	const refreshLists = useRefreshLists();
	const { project, name } = network;
	const networkPath = getGetNetworkQueryKey(project, name)[0];
	const [renaming, setRenaming] = useState(false);
	const [typed, setTyped] = useState<string>();
	const title = useGuardedEdit(network);
	const description = useGuardedEdit(network);

	const others = useQuery({
		...getListNetworksQueryOptions(project),
		enabled: !readOnly,
	});
	const otherNames =
		others.data?.items.map((item) => item.name).filter((n) => n !== name) ?? [];
	const taken = (to: string) =>
		t`A network named ${to.trim()} already exists in this project.`;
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

	const rename = async (to: string) => {
		const refused = nameRefusal(to, otherNames, taken(to));
		if (refused !== undefined) {
			setTyped(to);
			throw new Error(refused);
		}
		const from = router.state.location.href;
		const renamed = await title.save({ name: to }, (error) =>
			refusalOf(error, t`Could not rename the network. Try again.`, to),
		);
		queryClient.setQueryData(
			getGetNetworkQueryKey(project, renamed.name),
			renamed,
		);
		setTyped(undefined);
		if (router.state.location.href === from)
			await navigate({
				to: "/projects/$project/networks/$name",
				params: { project, name: renamed.name },
				replace: true,
			});
		removePath(queryClient, networkPath);
		toast.add({ title: t`Network renamed`, type: "success" });
		void refreshLists();
	};

	const describe = async (text: string) => {
		const updated = await description.save({ description: text }, (error) =>
			refusalOf(error, t`Could not save the description. Try again.`),
		);
		queryClient.setQueryData(getGetNetworkQueryKey(project, name), updated);
		// `/projects` prefixes every project and network read, so this refreshes the
		// network and its versions as well as the lists.
		void refreshLists();
	};

	const startRename = () => {
		title.begin();
		setRenaming(true);
	};

	const titleRefusal =
		title.refusal ?? (typedRefusal ? { message: typedRefusal } : undefined);

	return (
		<section className="flex items-start gap-4">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<Editable
					value={name}
					onSubmit={rename}
					readOnly={readOnly}
					editing={renaming}
					onEditingChange={(next) =>
						next ? startRename() : setRenaming(false)
					}
					onCancel={() => {
						title.end();
						setTyped(undefined);
					}}
					aria-label={t`Network name`}
					className="-ms-2"
				>
					<h1 className="text-2xl/tight font-semibold tracking-tight">
						<EditablePreview className="truncate" />
						<EditableInput
							aria-invalid={titleRefusal !== undefined}
							aria-describedby={
								titleRefusal ? "overview-title-refusal" : undefined
							}
							onChange={(event) => {
								title.dismiss();
								setTyped(event.target.value);
							}}
						/>
					</h1>
					<RefusalLine
						id="overview-title-refusal"
						refusal={titleRefusal}
						onReload={title.reload}
					/>
				</Editable>
				<OverviewDescription
					value={network.description ?? ""}
					readOnly={readOnly}
					onSubmit={describe}
					onBegin={description.begin}
					onCancel={description.end}
					refusal={description.refusal}
					onReload={description.reload}
				/>
			</div>
			{!readOnly && (
				<OverviewActions network={network} onRename={startRename} />
			)}
		</section>
	);
}

// A save sends If-Match for the version its editor opened at, or the one Reload read
// since, so a draft never overwrites a change the person has not seen.
function useGuardedEdit(network: Network) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const from = useRef<string | null>(null);
	const [refusal, setRefusal] = useState<Refusal>();
	const update = useUpdateNetwork({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				updateNetwork(project, name, data, {
					headers: from.current ? { "If-Match": `"${from.current}"` } : {},
				}),
		},
	});
	const { project, name } = network;

	return {
		refusal,
		dismiss: () => setRefusal(undefined),
		begin: () => {
			from.current ??= network.version_id ?? null;
		},
		end: () => {
			from.current = null;
			setRefusal(undefined);
		},
		save: async (
			data: { name?: string; description?: string },
			refuse: (error: unknown) => Refusal,
		) => {
			setRefusal(undefined);
			try {
				const saved = await update.mutateAsync({ project, name, data });
				from.current = null;
				return saved;
			} catch (error) {
				setRefusal(refuse(error));
				throw error;
			}
		},
		// A 404 needs nothing here: the page's own read of the network draws Not found.
		reload: async () => {
			let fresh: Network;
			try {
				fresh = await queryClient.fetchQuery({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				});
			} catch (error) {
				if (!isApiNotFound(error))
					setRefusal({
						message:
							problemOf(error)?.detail ??
							t`Could not read the network. Try again.`,
					});
				return;
			}
			from.current = fresh.version_id ?? null;
			setRefusal(undefined);
			void invalidateUnder(
				queryClient,
				getGetNetworkQueryKey(project, name)[0],
			);
		},
	};
}

function RefusalLine({
	id,
	refusal,
	onReload,
}: {
	id: string;
	refusal: Refusal | undefined;
	onReload: () => Promise<void>;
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
						void onReload().then(() => editor?.focus());
					}}
				>
					{t`Reload`}
				</Button>
			)}
		</p>
	);
}

function OverviewDescription({
	value,
	readOnly,
	onSubmit,
	onBegin,
	onCancel,
	refusal,
	onReload,
}: {
	value: string;
	readOnly: boolean;
	onSubmit: (text: string) => Promise<void>;
	onBegin: () => void;
	onCancel: () => void;
	refusal: Refusal | undefined;
	onReload: () => Promise<void>;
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
			className="-ms-2 max-w-190 text-sm/snug text-foreground-secondary data-empty:text-foreground-faint"
		>
			<EditablePreview ref={preview} className={open ? "" : "line-clamp-2"} />
			<EditableTextarea
				aria-invalid={refusal !== undefined}
				aria-describedby={refusal ? "overview-description-refusal" : undefined}
				className="text-foreground"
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
		</Editable>
	);
}
