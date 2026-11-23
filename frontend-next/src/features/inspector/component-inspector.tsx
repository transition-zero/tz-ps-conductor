import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useId } from "react";
import { createPortal } from "react-dom";
import {
	PanelBody,
	PanelHeader,
} from "@/features/component-panel/component-panel";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import { useTypeName } from "@/features/component-panel/use-type-name";
import { gridFields, type TypeSeries } from "@/features/components/utils";
import {
	type InspectorTarget,
	useInspector,
} from "@/features/inspector/use-inspector";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { trapTab } from "@/lib/trap-tab";
import { Drawer, DrawerContent } from "@/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

const NO_SERIES: TypeSeries = {};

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

	if (
		isApiNotFound(rows.error) &&
		!(
			target.pinned === undefined &&
			problemOf(rows.error)?.type === "/problems/version-not-found"
		)
	)
		throw notFound();
	const error = rows.error ?? description.error ?? series.error;
	const body = rows.data?.items.find((item) => item.name === target.component);

	let content: ReactNode;
	let state: string;
	if (error) {
		state = "error";
		content = (
			<ReadFailed
				error={error}
				className="p-4"
				onRetry={() => {
					if (rows.error) void rows.refetch();
					if (description.error) void description.refetch();
					if (series.error) void series.refetch();
				}}
			/>
		);
	} else if (
		rows.data === undefined ||
		description.data === undefined ||
		series.data === undefined
	) {
		state = "loading";
		content = (
			<div className="flex flex-col gap-3 p-4">
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
			</div>
		);
	} else if (body === undefined) {
		state = "missing";
		content = (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>{t`Component not found`}</EmptyTitle>
					<EmptyDescription>
						{t`${typeName} "${target.component}" no longer exists.`}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	} else {
		state = `${target.component}@${rows.data.version_id}/${series.data.version_id}`;
		content = (
			<PanelBody
				mode={{
					kind: "view",
					row: { key: body.name, body, saved: body, changed: [] },
				}}
				description={description.data}
				fields={gridFields(description.data, [body], held)}
				series={held}
				colours={colours}
			/>
		);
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
			<PanelHeader
				glyph={description.data?.display.glyph ?? "generic"}
				title={target.component}
				typeName={typeName}
				headingId={title}
				onClose={target.onClose}
				closeContainer={target.container}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div key={state} ref={keepFocus} className="contents">
					{content}
				</div>
			</ScrollArea>
		</aside>
	);
}
