import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound, useSearch } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import {
	type ComponentBody,
	type ComponentTypeDescription,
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
import { parseSelected } from "@/features/map/utils";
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
};

const GROUPS = [...Object.values(ParameterGroup), null];
const NOT_ATTRIBUTES = new Set(["component_type", "name", "unmapped"]);

const focusPanel = (popup: HTMLElement | null) =>
	popup?.querySelector<HTMLElement>("aside")?.focus({ preventScroll: true });

const keepFocus = (node: HTMLElement | null) => {
	if (document.activeElement === document.body)
		node?.closest("aside")?.focus({ preventScroll: true });
};

function isSet(value: unknown) {
	return value !== undefined && value !== null;
}

function rowsOf(
	{ fields, port_families: families }: ComponentTypeDescription,
	body: ComponentBody,
	held: Set<string>,
): Row[] {
	const inputs = fields.filter((field) => !field.is_output);
	const baseOf = (key: string) => {
		const family = families.find(({ pattern }) =>
			new RegExp(pattern).test(key),
		);
		return fields.find((field) => field.name === family?.base);
	};
	const known = new Set(fields.map((field) => field.name));
	return [
		...inputs.map((field) => ({
			name: field.name,
			label: field.display_name,
			unit: field.unit,
			bool: field.value_type === "bool",
			numeric: field.value_type === "float" || field.value_type === "int",
			value: body[field.name],
			fallback: field.default,
			group: field.group,
			usual:
				field.default_rank !== null ||
				field.required === true ||
				isSet(body[field.name]) ||
				held.has(field.name),
		})),
		...[...new Set([...Object.keys(body), ...held])]
			.filter((key) => !NOT_ATTRIBUTES.has(key) && !known.has(key))
			.map((key) => {
				const base = baseOf(key);
				return {
					name: key,
					label: key,
					unit: base?.unit ?? null,
					bool: base
						? base.value_type === "bool"
						: typeof body[key] === "boolean",
					numeric: base
						? base.value_type === "float" || base.value_type === "int"
						: typeof body[key] === "number",
					value: body[key],
					fallback: null,
					group: null,
					usual: true,
				};
			}),
	];
}

export function ComponentInspector() {
	const target = useInspector((state) => state.target);
	const shown = useInspector((state) => state.shown);
	const closed = useInspector((state) => state.closed);
	const { selected } = useSearch({ strict: false });
	const picked = parseSelected(selected);
	const [kept, setKept] = useState(picked);
	if (
		target !== null &&
		picked !== null &&
		(picked.type !== kept?.type || picked.name !== kept.name)
	)
		setKept(picked);
	if (shown === null || kept === null) return null;
	return createPortal(
		<Drawer
			open={target !== null && picked !== null}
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
					key={`${kept.type}/${kept.name}`}
					target={{ ...shown, type: kept.type, component: kept.name }}
				/>
			</DrawerContent>
		</Drawer>,
		shown.container,
	);
}

function ComponentInspectorPanel({
	target,
}: {
	target: InspectorTarget & { type: string; component: string };
}) {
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
		getGetFrameworkComponentTypeQueryOptions("pypsa", target.type),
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
	const typeName = typeNames[target.type] ?? target.type;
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
	const rest = listed.filter((row) => !row.usual).length;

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
									/>
								))}
							</CollapsibleContent>
						</Collapsible>
					);
				})}
				{rest > 0 && (
					<Button
						variant="link"
						size="xs"
						className="ms-2 mt-2"
						onClick={() => setAll(!all)}
					>
						{all
							? t`Show fewer fields`
							: t`${plural(rest, {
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
}: {
	row: Row;
	shown: (value: unknown, row: Row) => string;
	series: boolean;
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
