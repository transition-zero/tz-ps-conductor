import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import {
	ComponentPanel,
	type PanelMode,
} from "@/features/component-panel/component-panel";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import { useTypeName } from "@/features/component-panel/use-type-name";
import {
	gridFields,
	referenceFields,
	type TypeSeries,
} from "@/features/components/utils";
import { overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import {
	type InspectorTarget,
	useInspector,
} from "@/features/inspector/use-inspector";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { trapTab } from "@/lib/trap-tab";
import { Drawer, DrawerContent } from "@/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Skeleton } from "@/ui/skeleton";

const NO_SERIES: TypeSeries = {};
const NO_FIELDS: FieldDescription[] = [];

const keepFocus = (node: HTMLElement | null) => {
	if (document.activeElement === document.body)
		node?.closest("aside")?.focus({ preventScroll: true });
};

const focusPanel = (popup: HTMLElement | null) =>
	popup?.querySelector<HTMLElement>("aside")?.focus({ preventScroll: true });

export function ComponentInspector() {
	const target = useInspector((state) => state.target);
	const shown = useInspector((state) => state.shown);
	const closed = useInspector((state) => state.closed);
	if (shown === null) return null;
	return createPortal(
		<Drawer
			open={target !== null}
			modal={false}
			disablePointerDismissal
			swipeDirection="right"
			onOpenChange={(next, { reason }) => {
				if (!next && reason === "swipe") target?.onClose();
			}}
			onOpenChangeComplete={(open) => {
				if (!open) closed();
			}}
		>
			<DrawerContent
				ref={focusPanel}
				container={shown.container}
				role="presentation"
				initialFocus={false}
				finalFocus={false}
				className="w-90 rounded-xl border shadow-float @max-sm:start-0 @max-sm:w-auto"
			>
				<ComponentInspectorPanel
					key={`${shown.type}/${shown.component}`}
					target={shown}
				/>
			</DrawerContent>
		</Drawer>,
		shown.container,
	);
}

function ComponentInspectorPanel({ target }: { target: InspectorTarget }) {
	const { t } = useLingui();
	const title = useId();
	const rows = useQuery({
		...getListComponentsQueryOptions(target.project, target.name, target.type, {
			version: target.version,
		}),
		staleTime: "static",
		gcTime: Number.POSITIVE_INFINITY,
		placeholderData: keepPreviousData,
	});
	const description = useQuery(
		getGetFrameworkComponentTypeQueryOptions(target.framework, target.type),
	);
	const carriers = useQuery({
		...getListComponentsQueryOptions(target.project, target.name, "carriers", {
			version: target.version,
		}),
		staleTime: "static",
		gcTime: Number.POSITIVE_INFINITY,
		placeholderData: keepPreviousData,
		enabled: description.data?.fields.some(namesCarrier) ?? false,
	});
	const colours = new Map(
		carriers.data?.items.map((item) => [
			item.name,
			typeof item.color === "string" ? item.color : null,
		]),
	);
	const series = useQuery({
		...getGetNetworkSeriesIndexQueryOptions(target.project, target.name, {
			version: target.version,
			type: [target.type],
			component: [target.component],
		}),
		staleTime: "static",
		placeholderData: keepPreviousData,
	});
	const held = series.data?.series[target.type] ?? NO_SERIES;
	const typeName = useTypeName(target.type, description.data?.component_type);
	const draft = useDraft(
		target.project,
		target.name,
		target.pinned === undefined,
	);
	// The type list maps a reference's component types to url tokens, so a rename
	// elsewhere in the draft reaches the fields that name it, as on the Components tab.
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(target.framework),
	);
	const typeItems = types.data?.items;
	const componentType = description.data?.component_type;
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: {
						fields: referenceFields(description.data),
						tokens: new Map(
							typeItems.map((each) => [each.component_type, each.url_token]),
						),
					},
		[description.data, typeItems],
	);
	const items = rows.data?.items;
	const row = useMemo(() => {
		if (items === undefined || componentType === undefined) return undefined;
		const overlaid = overlayRows(
			draft,
			target.type,
			componentType,
			items,
			references,
		);
		return (
			overlaid.find((each) => each.key === target.component) ??
			overlaid.find(
				(each) =>
					each.status === "created" && each.body.name === target.component,
			)
		);
	}, [draft, target.type, target.component, componentType, items, references]);

	if (
		isApiNotFound(rows.error) &&
		!(
			target.pinned === undefined &&
			problemOf(rows.error)?.type === "/problems/version-not-found"
		)
	)
		throw notFound();
	const error = rows.error ?? description.error ?? series.error;
	const status = (children: ReactNode): PanelMode => ({
		kind: "status",
		type: target.type,
		name: target.component,
		body: children,
	});

	let mode: PanelMode;
	let state: string;
	if (error) {
		state = "error";
		mode = status(
			<ReadFailed
				error={error}
				className="p-4"
				onRetry={() => {
					if (rows.error) void rows.refetch();
					if (description.error) void description.refetch();
					if (series.error) void series.refetch();
				}}
			/>,
		);
	} else if (
		rows.data === undefined ||
		description.data === undefined ||
		series.data === undefined
	) {
		state = "loading";
		mode = status(
			<div className="flex flex-col gap-3 p-4">
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
			</div>,
		);
	} else if (row === undefined) {
		state = "missing";
		mode = status(
			<Empty>
				<EmptyHeader>
					<EmptyTitle>{t`Component not found`}</EmptyTitle>
					<EmptyDescription>
						{t`${typeName} "${target.component}" no longer exists.`}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>,
		);
	} else {
		state = `${target.component}@${rows.data.version_id}/${series.data.version_id}`;
		const notes =
			row.status === undefined && row.changed.length === 0
				? []
				: [t`The map shows the saved version until you save.`];
		if (row.status === "deleted") notes.push(t`Deleted in the draft`);
		if (row.status === "created")
			notes.push(t`Added in the draft; edit it in Components`);
		mode = {
			kind: "view",
			row,
			notes,
			...(row.body.name !== row.key && { savedAs: row.key }),
		};
	}

	return (
		<aside
			tabIndex={-1}
			aria-labelledby={title}
			onKeyDown={(event) => {
				if (event.key === "Tab") {
					const modal = event.currentTarget.closest<HTMLElement>(
						'[aria-modal="true"]',
					);
					if (modal) trapTab(modal, event);
				}
				if (event.key !== "Escape") return;
				event.stopPropagation();
				target.onClose();
			}}
			className="flex min-h-0 flex-1 flex-col outline-none"
		>
			<ComponentPanel
				mode={mode}
				description={description.data}
				fields={
					description.data && row
						? gridFields(description.data, [row.body], held)
						: NO_FIELDS
				}
				series={held}
				colours={colours}
				headingId={title}
				onClose={target.onClose}
				closeContainer={target.container}
				bodyKey={state}
				bodyRef={keepFocus}
				footer={
					target.pinned === undefined ? undefined : (
						<p className="text-foreground-secondary text-xs">
							{t`An earlier version is read-only.`}
						</p>
					)
				}
			/>
		</aside>
	);
}
