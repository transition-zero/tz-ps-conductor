import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { draftKey } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import {
	type SaveSettled,
	useSaveVersion,
} from "@/features/drafts/use-save-version";
import { useInspector } from "@/features/inspector/use-inspector";
import {
	type MapKeys,
	mapKeys,
	SAVED_KEYS,
	struckBy,
} from "@/features/map/draft-map";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { MapView } from "@/features/map/map-view";
import {
	drawDraft,
	drawNetwork,
	hasCoordinates,
	type MapFormat,
	type Network,
} from "@/features/map/network";
import { useDraftMap } from "@/features/map/use-draft-map";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { isApiNotFound } from "@/lib/errors";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";

export function MapPage({
	project,
	name,
	version,
	selected,
	onSelect,
}: {
	project: string;
	name: string;
	version?: string;
	selected?: string;
	onSelect: (selected: string | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	// Asked at the version the tab draws, because an earlier version can name another
	// framework, and the framework decides which empty state to draw.
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	// A framework declaring no buses has nothing for a map to draw, which the read itself
	// can only report as an unknown component type.
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	const drawsBuses = types.data?.items.some(
		(type) => type.url_token === "buses",
	);
	const at = version ?? network.data?.version_id ?? undefined;
	const options = networkMapQueryOptions(project, name, at);
	const map = useQuery({
		...options,
		enabled: version !== undefined || network.data !== undefined,
		placeholderData: (previous, query) =>
			version === undefined && query?.queryKey[0] === options.queryKey[0]
				? keepPreviousData(previous)
				: undefined,
	});
	const draft = useDraftMap(project, name, version === undefined);
	const drafted = draft.status === "drafted" ? draft.data : undefined;
	const record = useDraftRecord(project, name, version === undefined);
	const source =
		version !== undefined ||
		draft.status === "saved" ||
		draft.status === "stale"
			? map.data
			: drafted?.map;
	const keys = useMemo(
		() => (drafted === undefined ? SAVED_KEYS : mapKeys(drafted.changes)),
		[drafted],
	);
	// A stale draft's canvas draws the saved map, which still holds what it deletes.
	const struck = useMemo(
		() =>
			draft.status === "stale" && record !== undefined
				? struckBy(record)
				: undefined,
		[draft.status, record],
	);
	const format = useMemo(
		(): MapFormat => ({
			count: (count) => i18n.number(count),
			buses: (count) => t`${plural(count, { one: "# bus", other: "# buses" })}`,
		}),
		[i18n, t],
	);
	const base = drafted?.base;
	const saved = useMemo(
		() => (base === undefined ? null : drawNetwork(base, format)),
		[base, format],
	);
	const drawn = useMemo(() => {
		if (source === undefined) return null;
		const network = drawNetwork(source, format);
		return drafted !== undefined && saved !== null
			? drawDraft(network, saved, drafted)
			: network;
	}, [source, format, drafted, saved]);
	const view = `${project}/${name}/${version ?? ""}`;
	const saveKey = draftKey(project, name);
	const saving = useSaveVersion((state) => state.saving === saveKey);
	const wrote = useSaveVersion((state) => state.wrote[saveKey]);
	const [last, setLast] = useState<{
		view: string;
		network: Network;
		version: string;
		keys: MapKeys;
		draft: DraftRecord | undefined;
		wrote: SaveSettled | undefined;
	}>();
	// A redraw of a draft or of the same version that leaves nothing plotted keeps the
	// mounted canvas, as a remount refits the camera. A draft's ghosts count as plotted.
	const plotted =
		source !== undefined &&
		drawn !== null &&
		(drawn.bounds !== null ||
			(drawsBuses === true && source.buses.name.length === 0) ||
			(last?.view === view &&
				(drafted !== undefined || last.version === source.version_id)));
	const drawable =
		plotted && source !== undefined && drawn !== null
			? {
					view,
					network: drawn,
					version: source.version_id,
					keys,
					draft: drafted === undefined ? undefined : record,
					wrote,
				}
			: null;
	// Save clears the draft before the network reaches the version it wrote, so a
	// draft's drawing stays until a map of another version can be drawn.
	const held =
		last?.view === view &&
		last.draft !== undefined &&
		(saving || (wrote !== last.wrote && wrote?.version != null)) &&
		(source === undefined || source.version_id === last.version);
	if (
		!held &&
		drawable !== null &&
		(last?.view !== view ||
			last.network !== drawable.network ||
			last.version !== drawable.version ||
			last.keys !== drawable.keys ||
			last.draft !== drawable.draft ||
			last.wrote !== drawable.wrote)
	)
		setLast(drawable);
	// While the inspector holds input, a refresh that leaves nothing to draw, whose
	// version is not found or whose read fails keeps the last map, so the input stays;
	// Apply waits, the rows being of a version passed. The draft's own reads keep it too,
	// as a remount would refit the camera.
	const unsaved = useInspector((state) => state.unsaved);
	const waiting = draft.status === "pending" || draft.status === "failed";
	const kept =
		held || (drawable === null && (unsaved || waiting) && last?.view === view);
	const shown = held ? last : (drawable ?? (kept ? last : undefined));
	if (!kept && (isApiNotFound(map.error) || isApiNotFound(network.error)))
		throw notFound();
	const refreshRetry = !kept
		? undefined
		: map.error !== null
			? () => void map.refetch()
			: draft.status === "failed"
				? draft.retry
				: undefined;
	if (shown !== undefined)
		return (
			<MapView
				key={view}
				network={shown.network}
				keys={shown.keys}
				struck={struck}
				held={held ? shown.draft : undefined}
				project={project}
				name={name}
				version={shown.version}
				pinned={version}
				selected={selected}
				onSelect={onSelect}
				onRefreshRetry={refreshRetry}
				empty={shown.network.bounds === null}
			/>
		);
	if (network.data === undefined) {
		if (network.error === null) return null;
		return (
			<MapPageFailed error={network.error} onRetry={() => network.refetch()} />
		);
	}
	if (drawsBuses === false)
		return (
			<MapPageEmpty
				title={t`Maps are available for PyPSA networks`}
				detail={t`This network's framework describes no buses to draw.`}
			/>
		);
	// The columns read refuses a framework that declares none of the types it names, so
	// its error says nothing until the framework's own types answer which state to draw.
	// Only a framework that declares buses draws a map today, so that is what is checked.
	if (drawsBuses === undefined) {
		if (types.error === null) return null;
		return (
			<MapPageFailed error={types.error} onRetry={() => types.refetch()} />
		);
	}
	if (map.data === undefined) {
		if (map.error === null) return null;
		return <MapPageFailed error={map.error} onRetry={() => map.refetch()} />;
	}
	if (draft.status === "failed")
		return <MapPageFailed error={draft.error} onRetry={draft.retry} />;
	if (source === undefined || drawn === null) return null;
	if (hasCoordinates(source))
		return (
			<MapPageEmpty
				title={t`This network's coordinates are not longitude and latitude`}
			/>
		);
	return <MapPageEmpty title={t`This network's buses have no coordinates`} />;
}

function MapPageFailed({
	error,
	onRetry,
}: {
	error: unknown;
	onRetry: () => void;
}) {
	return (
		<div className="flex flex-1 items-center justify-center p-6">
			<ReadFailed error={error} onRetry={onRetry} />
		</div>
	);
}

function MapPageEmpty({ title, detail }: { title: string; detail?: string }) {
	return (
		<Empty className="pb-24">
			<EmptyHeader>
				<EmptyTitle>{title}</EmptyTitle>
				{detail && <EmptyDescription>{detail}</EmptyDescription>}
			</EmptyHeader>
		</Empty>
	);
}
