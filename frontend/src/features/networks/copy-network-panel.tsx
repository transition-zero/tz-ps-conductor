import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import {
	useInfiniteQuery,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworkVersionsQueryOptions,
	listAllNetworks,
	useCopyNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useId, useState } from "react";
import { FLOATING_SELECT } from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import {
	NewNetworkFields,
	NewNetworkFieldsInfo,
	NewNetworkFieldsProblem,
} from "@/features/networks/new-network-fields";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldDescription } from "@/ui/field";
import { CheckIcon, ChevronLeftIcon, SearchIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const PAGE_SIZE = 200;
const PLACEHOLDERS = Array.from({ length: 5 }, (_, i) => `network-${i}`);

type Source = { project: string; name: string };

export function CopyNetworkPanel({
	fields,
	active,
	autoFocus,
	onBusyChange,
	onMakingChange,
	onDone,
}: {
	fields: NewNetworkFieldsState;
	active: boolean;
	autoFocus: boolean;
	onBusyChange: (busy: boolean) => void;
	onMakingChange: (making: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const refreshLists = useRefreshLists();
	const copyNetwork = useCopyNetwork();
	const { destination } = fields;
	const [problem, setProblem] = useState<string>();
	const [search, setSearch] = useState("");
	const [making, setMaking] = useState(false);
	const [backed, setBacked] = useState(false);

	useEffect(() => {
		if (active) return;
		setProblem(undefined);
	}, [active]);

	const step = (next: boolean) => {
		setProblem(undefined);
		setMaking(next);
		onMakingChange(next);
		if (!next) setBacked(true);
	};

	const form = useForm({
		defaultValues: {
			source: undefined as Source | undefined,
			version: undefined as string | undefined,
		},
		onSubmit: async ({ value: { source, version } }) => {
			if (!source) return;
			setProblem(undefined);
			fields.setTaken(undefined);
			onBusyChange(true);
			const shared = fields.form.state.values;
			const name = shared.name.trim();
			const description = shared.description.trim();
			let project = destination.form.state.values.project;
			try {
				const ensured = await destination.ensureProject(setProblem);
				if (ensured === undefined) return;
				project = ensured;
				const copy = await copyNetwork.mutateAsync({
					project: source.project,
					name: source.name,
					data: {
						project,
						name,
						...(version && { version_id: version }),
						...(description !== "" && { description }),
					},
				});
				track("network_created", {
					framework: copy.framework.toLowerCase(),
					source: "copy",
				});
				toast.add({
					title: t`Copy saved`,
					description: t`A copy you can change without touching the original.`,
					type: "success",
				});
				onDone();
				void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project: copy.project, name: copy.name },
				});
			} catch (error) {
				const taken = error instanceof ApiError && error.status === 409;
				if (taken) void refreshLists();
				if (!taken || !fields.refuseName({ project, name }))
					setProblem(
						problemOf(error)?.detail ?? t`Could not make the copy. Try again.`,
					);
			} finally {
				onBusyChange(false);
			}
		},
	});
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

	const { networksSettled } = destination;
	const shownProblem = problem ?? destination.loadProblem;
	const source = useStore(form.store, (state) => state.values.source);
	const version = useStore(form.store, (state) => state.values.version);
	const ready = source !== undefined && version !== undefined && fields.ready;

	if (!making || source === undefined)
		return (
			<div className="grid grid-cols-1 gap-4">
				<div className="grid grid-cols-1 gap-2">
					<CopyNetworkPanelSources
						chosen={source}
						search={search}
						autoFocus={autoFocus || backed}
						onSearchChange={setSearch}
						onChoose={(chosen) => {
							if (
								chosen.project === source?.project &&
								chosen.name === source?.name
							)
								return;
							form.setFieldValue("source", chosen);
							form.setFieldValue("version", undefined);
						}}
					/>
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" size="lg" onClick={onDone}>
						{t`Cancel`}
					</Button>
					<Button
						type="button"
						size="lg"
						disabled={source === undefined}
						onClick={() => step(true)}
					>
						{t`Next`}
					</Button>
				</DialogFooter>
			</div>
		);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (ready && !isSubmitting) void form.handleSubmit();
			}}
			className="grid grid-cols-1 gap-4"
		>
			<DialogHeader className="flex-row items-start gap-1.5">
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={t`Back`}
					className="-ms-1.5 -mt-0.5"
					disabled={isSubmitting}
					onClick={() => step(false)}
				>
					<ChevronLeftIcon />
				</Button>
				<div className="grid min-w-0 gap-1">
					<DialogTitle>{t`Make a copy`}</DialogTitle>
					<DialogDescription className="wrap-anywhere">
						{source.name}
					</DialogDescription>
				</div>
			</DialogHeader>
			{shownProblem !== undefined && (
				<NewNetworkFieldsProblem>{shownProblem}</NewNetworkFieldsProblem>
			)}
			<NewNetworkFields
				fields={fields}
				active={active}
				autoFocus
				projectFirst
				framework={false}
				suggestion={
					networksSettled
						? fields.freeName(t`Copy of ${source.name}`)
						: undefined
				}
			/>
			<CopyNetworkPanelVersion
				key={`${source.project}/${source.name}`}
				source={source}
				value={version}
				onChange={(next) => form.setFieldValue("version", next)}
			/>
			<NewNetworkFieldsInfo>
				{t`The copy keeps the source’s framework and time axis.`}
			</NewNetworkFieldsInfo>
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={isSubmitting}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={!ready || isSubmitting}>
					{t`Make a copy`}
				</Button>
			</DialogFooter>
		</form>
	);
}

function CopyNetworkPanelSources({
	chosen,
	search,
	autoFocus,
	onSearchChange,
	onChoose,
}: {
	chosen?: Source;
	search: string;
	autoFocus: boolean;
	onSearchChange: (search: string) => void;
	onChoose: (source: Source) => void;
}) {
	const { t } = useLingui();

	const params = { sort: "-updated_at", limit: PAGE_SIZE } as const;
	const networks = useInfiniteQuery({
		queryKey: [...getListAllNetworksQueryKey(params), "pages"],
		queryFn: ({ pageParam, signal }) =>
			listAllNetworks({ ...params, offset: pageParam }, { signal }),
		initialPageParam: 0,
		getNextPageParam: (last) =>
			last.offset + last.items.length < last.total
				? last.offset + last.items.length
				: undefined,
	});
	const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } =
		networks;
	useEffect(() => {
		if (hasNextPage && !isFetching && !isFetchNextPageError)
			void fetchNextPage();
	}, [hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);

	const query = search.trim();
	const needle = query.toLowerCase();
	const seen = new Set<string>();
	const rows = (
		networks.data?.pages.flatMap((page) => page.items) ?? []
	).filter((row) => {
		const key = `${row.project}/${row.name}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return (
			row.name.toLowerCase().includes(needle) ||
			row.project.toLowerCase().includes(needle)
		);
	});
	const loaded = networks.data !== undefined && !hasNextPage;

	return (
		<>
			<div className="relative">
				<SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-foreground-secondary" />
				<Input
					type="text"
					autoFocus={autoFocus}
					value={search}
					placeholder={t`Search networks`}
					aria-label={t`Search networks`}
					className="h-10 rounded-lg border-transparent bg-background ps-9 focus-visible:border-transparent focus-visible:ring-0"
					onChange={(event) => onSearchChange(event.target.value)}
				/>
			</div>
			{networks.error && (
				<p role="alert" className="text-destructive">
					{problemOf(networks.error)?.detail ??
						t`Could not load the networks. Try again.`}
				</p>
			)}
			{networks.data !== undefined || !networks.error ? (
				<ScrollArea className="flex max-h-70 min-h-0 flex-col">
					<fieldset
						aria-label={t`Network to copy`}
						aria-busy={!loaded && !networks.error}
						className="m-0 grid min-w-0 grid-cols-1 gap-0.5 border-0 p-0"
					>
						{networks.data === undefined &&
							PLACEHOLDERS.map((key) => (
								<div key={key} className="flex h-10 items-center px-3">
									<Skeleton className="h-4 w-full bg-secondary" />
								</div>
							))}
						{loaded && query === "" && rows.length === 0 && (
							<p className="px-3 py-6 text-center text-foreground-secondary">
								{t`No networks to copy yet.`}
							</p>
						)}
						{loaded && query !== "" && rows.length === 0 && (
							<p className="px-3 py-6 text-center text-foreground-secondary">
								{t`No networks match “${query}”`}
							</p>
						)}
						{rows.map((row) => {
							const selected =
								row.project === chosen?.project && row.name === chosen?.name;
							return (
								<button
									key={`${row.project}/${row.name}`}
									type="button"
									aria-pressed={selected}
									className={cn(
										"flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-start transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
										selected && "bg-accent",
									)}
									onClick={() =>
										onChoose({ project: row.project, name: row.name })
									}
								>
									<span className="min-w-0 flex-1 truncate font-medium">
										{row.name}
									</span>
									<span className="max-w-9/20 shrink-0 truncate text-foreground-secondary">
										{row.project}
									</span>
									<CheckIcon
										aria-hidden
										className={cn("size-4 shrink-0", !selected && "invisible")}
									/>
								</button>
							);
						})}
					</fieldset>
				</ScrollArea>
			) : null}
		</>
	);
}

function CopyNetworkPanelVersion({
	source,
	value,
	onChange,
}: {
	source: Source;
	value?: string;
	onChange: (version: string) => void;
}) {
	const { t, i18n } = useLingui();
	const id = useId();
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(source.project, source.name),
	);
	const network = useQuery(
		getGetNetworkQueryOptions(source.project, source.name),
	);
	const error = versions.error ?? network.error;
	const current = network.data?.version_id ?? "";
	const loaded = versions.data !== undefined && network.data !== undefined;
	// Copy sends the version shown, "Current" included, so it waits for one.
	useEffect(() => {
		if (loaded && value === undefined) onChange(current);
	}, [loaded, value, current, onChange]);
	// A failed refetch keeps the version already shown, and Copy sends it.
	if (error && !loaded)
		return (
			<p role="alert" className="text-destructive">
				{problemOf(error)?.detail ?? t`Could not load this network. Try again.`}
			</p>
		);
	const newest = [...(versions.data?.items ?? [])].sort(
		(a, b) => b.version_number - a.version_number,
	);
	const label = (version: NetworkVersion) =>
		version.version_id === current
			? t`v${i18n.number(version.version_number)} · Current · ${version.title}`
			: t`v${i18n.number(version.version_number)} · ${version.title}`;

	return (
		<FloatingField
			htmlFor={`${id}-version`}
			label={t`From version`}
			invalid={false}
			below={
				<FieldDescription id={`${id}-version-hint`} className="text-xs">
					{t`Copies that version's inputs. Drafts, results and History stay with the original.`}
				</FieldDescription>
			}
		>
			{versions.data && network.data ? (
				<Select
					value={value ?? current}
					onValueChange={(next) => next && onChange(next)}
					items={newest.map((version) => ({
						value: version.version_id,
						label: label(version),
					}))}
				>
					<SelectTrigger
						id={`${id}-version`}
						aria-describedby={`${id}-version-hint`}
						className={FLOATING_SELECT}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{newest.map((version) => (
							<SelectItem key={version.version_id} value={version.version_id}>
								{label(version)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			) : (
				<Skeleton className="h-11.5 rounded-lg" />
			)}
		</FloatingField>
	);
}
