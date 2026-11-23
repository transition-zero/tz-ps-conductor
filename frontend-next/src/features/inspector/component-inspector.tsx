import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import {
	type ComponentBody,
	type ComponentTypeDescription,
	type FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { TooltipButton } from "@/components/tooltip-button";
import {
	type InspectorTarget,
	useInspector,
} from "@/features/inspector/use-inspector";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { trapTab } from "@/lib/trap-tab";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { Drawer, DrawerContent } from "@/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { ChevronUpIcon, XIcon } from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";
import { Switch } from "@/ui/switch";

type Row = {
	name: string;
	label: string;
	unit: string | null;
	bool: boolean;
	numeric: boolean;
	value: unknown;
	fallback: unknown;
	group: ParameterGroup | null;
	usual: boolean;
	carrier: boolean;
};

const namesCarrier = (field: FieldDescription) =>
	field.references?.component_types.includes("Carrier") ?? false;

const GROUPS = [...Object.values(ParameterGroup), null];

const focusPanel = (popup: HTMLElement | null) =>
	popup?.querySelector<HTMLElement>("aside")?.focus({ preventScroll: true });

const keepFocus = (node: HTMLElement | null) => {
	if (document.activeElement === document.body)
		node?.closest("aside")?.focus({ preventScroll: true });
};

function isSet(value: unknown) {
	return value !== undefined && value !== null;
}

const isPortNumber = (suffix: string) => /^\d+$/.test(suffix);

function memberLabel(base: FieldDescription, suffix: string) {
	return isPortNumber(suffix) && /\d+$/.test(base.display_name)
		? base.display_name.replace(/\d+$/, suffix)
		: `${base.display_name} ${suffix}`;
}

function rowsOf(
	{ fields, port_families: families }: ComponentTypeDescription,
	body: ComponentBody,
	held: Set<string>,
): Row[] {
	const keys = [...new Set([...Object.keys(body), ...held])];
	const rowOf = (field: FieldDescription, key: string, label: string) => ({
		name: key,
		label,
		unit: field.unit,
		bool: field.value_type === "bool",
		numeric: field.value_type === "float" || field.value_type === "int",
		value: body[key],
		fallback: key === field.name ? field.default : null,
		group: field.group,
		usual:
			key !== field.name ||
			field.default_rank !== null ||
			field.required === true ||
			isSet(body[key]) ||
			held.has(key),
		carrier: namesCarrier(field),
	});
	return fields
		.filter((field) => !field.is_output)
		.flatMap((field) => [
			rowOf(field, field.name, field.display_name),
			...families
				.filter((family) => family.input && family.base === field.name)
				.flatMap((family) => {
					const pattern = new RegExp(family.pattern);
					return keys
						.filter((key) => pattern.test(key))
						.map((key) => ({ key, suffix: key.slice(family.name.length) }))
						.sort((a, b) =>
							isPortNumber(a.suffix) && isPortNumber(b.suffix)
								? Number(a.suffix) - Number(b.suffix)
								: a.suffix < b.suffix
									? -1
									: 1,
						)
						.map(({ key, suffix }) =>
							rowOf(field, key, memberLabel(field, suffix)),
						);
				}),
		]);
}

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
	const { t, i18n } = useLingui();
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
	const held = series.data?.series[target.type] ?? {};
	const heldHere = new Set(
		Object.keys(held).filter(
			(field) => held[field]?.[target.component] !== undefined,
		),
	);
	const [all, setAll] = useState(false);
	const typeNames: Record<string, string> = {
		buses: t`Bus`,
		lines: t`Line`,
		links: t`Link`,
		transformers: t`Transformer`,
		generators: t`Generator`,
		loads: t({ message: "Load", context: "component type" }),
		storage_units: t`Storage unit`,
		stores: t({ message: "Store", context: "component type" }),
	};
	const typeName =
		typeNames[target.type] ?? description.data?.component_type ?? target.type;
	const groupName: Record<ParameterGroup, string> = {
		basics: t`Basics`,
		electrical: t`Electrical`,
		capacity: t`Capacity`,
		costs: t`Costs`,
		operation: t`Operation`,
		storage: t`Storage`,
		unit_commitment: t`Unit commitment`,
		maintenance: t`Maintenance`,
		emissions: t`Emissions`,
		constraint: t`Constraint`,
		model_settings: t`Model settings`,
		time: t`Time`,
		spores: t`SPORES`,
		results: t`Results`,
	};
	const shown = (value: unknown, row: Row) => {
		if (!isSet(value)) return "";
		if (typeof value === "number")
			return i18n.number(value, {
				maximumSignificantDigits: 15,
				useGrouping: row.unit !== "year",
			});
		if (
			row.numeric &&
			(value === "Infinity" || value === "-Infinity" || value === "NaN")
		)
			return i18n.number(Number(value));
		if (typeof value === "object")
			return t`Curve · ${plural(Object.keys(value as object).length, {
				one: "# point",
				other: "# points",
			})}`;
		return String(value);
	};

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
	const listed =
		body && description.data ? rowsOf(description.data, body, heldHere) : [];

	let content: React.ReactNode;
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
			<div className="pb-20">
				{GROUPS.map((group) => {
					const fields = listed.filter(
						(row) => row.group === group && (all || row.usual),
					);
					if (fields.length === 0) return null;
					return (
						<Collapsible
							key={group ?? ""}
							defaultOpen
							render={<section className="border-b px-4" />}
						>
							<CollapsibleTrigger className="group/fold flex h-11 w-full items-center text-start text-sm font-medium">
								<span className="flex-1">
									{group === null ? t`Other` : groupName[group]}
								</span>
								<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
							</CollapsibleTrigger>
							<CollapsibleContent className="pb-2">
								{fields.map((row) => (
									<ComponentInspectorField
										key={row.name}
										row={row}
										shown={shown}
										series={heldHere.has(row.name)}
										colour={
											row.carrier && isSet(row.value)
												? (colours.get(String(row.value)) ?? null)
												: undefined
										}
									/>
								))}
							</CollapsibleContent>
						</Collapsible>
					);
				})}
				{!all && listed.some((row) => !row.usual) && (
					<Button
						variant="link"
						size="xs"
						className="ms-2 mt-2"
						onClick={() => setAll(true)}
					>
						{t`${plural(listed.length, {
							one: "Show all # field",
							other: "Show all # fields",
						})}`}
					</Button>
				)}
			</div>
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
			<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
				<div className="flex min-w-0 items-center gap-2">
					<ComponentGlyph
						glyph={description.data?.display.glyph ?? "generic"}
						className="size-4"
					/>
					<h2 id={title} className="truncate text-base font-semibold">
						{target.component}
					</h2>
					<Badge variant="secondary">{typeName}</Badge>
				</div>
				<TooltipButton
					variant="ghost"
					size="icon-sm"
					label={t`Close`}
					side="left"
					container={target.container}
					onClick={target.onClose}
				>
					<XIcon />
				</TooltipButton>
			</div>
			<ScrollArea className="min-h-0 flex-1">
				<div key={state} ref={keepFocus} className="contents">
					{content}
				</div>
			</ScrollArea>
		</aside>
	);
}

function ComponentInspectorField({
	row,
	shown,
	series,
	colour,
}: {
	row: Row;
	shown: (value: unknown, row: Row) => string;
	series: boolean;
	colour?: string | null;
}) {
	const { t } = useLingui();
	const id = useId();
	const label = (
		<span className="flex min-w-0 items-center gap-1.5">
			<span className="truncate text-xs font-medium text-foreground-secondary">
				{row.label}
			</span>
			<span className="truncate text-xs text-foreground-faint">{row.name}</span>
		</span>
	);
	if (series)
		return (
			<div className="flex items-center justify-between gap-3 py-2">
				{label}
				<Badge variant="secondary">{t`Time series`}</Badge>
			</div>
		);
	if (row.bool)
		return (
			<div className="flex items-center justify-between gap-3 py-2">
				<span id={id}>{label}</span>
				<Switch
					aria-labelledby={id}
					readOnly
					checked={Boolean(isSet(row.value) ? row.value : row.fallback)}
				/>
			</div>
		);
	return (
		<div className="py-2">
			<label htmlFor={id} className="mb-1.5 flex">
				{label}
			</label>
			<InputGroup>
				{colour !== undefined && (
					<InputGroupAddon align="inline-start">
						<span
							className="size-2.5 rounded-full bg-muted-foreground"
							style={colour === null ? undefined : { backgroundColor: colour }}
						/>
					</InputGroupAddon>
				)}
				<InputGroupInput
					id={id}
					readOnly
					value={shown(row.value, row)}
					placeholder={isSet(row.fallback) ? shown(row.fallback, row) : t`none`}
				/>
				{row.unit && (
					<InputGroupAddon align="inline-end">
						<InputGroupText>{row.unit}</InputGroupText>
					</InputGroupAddon>
				)}
			</InputGroup>
		</div>
	);
}
