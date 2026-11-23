import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId, useState } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { GROUPS } from "@/features/component-panel/constants";
import { PanelControl } from "@/features/component-panel/panel-control";
import {
	namesCarrier,
	type PanelField,
	panelFields,
} from "@/features/component-panel/panel-fields";
import { PanelRow } from "@/features/component-panel/panel-row";
import { useGroupNames } from "@/features/component-panel/use-group-names";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import { useTypeName } from "@/features/component-panel/use-type-name";
import { isSet, stepsOf, type TypeSeries } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon, XIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

export type PanelMode =
	| { kind: "view"; row: DraftRow }
	| { kind: "add"; source?: DraftRow }
	| { kind: "edit"; row: DraftRow }
	// A host's own loading, failed or missing state for the component `name` of the
	// type `type`, shown in the body.
	| { kind: "status"; type: string; name: string; body: ReactNode };

export interface ComponentPanelProps {
	mode: PanelMode;
	// Undefined only while a host in a status mode reads it.
	description: ComponentTypeDescription | undefined;
	// The type's fields as `gridFields` gives them.
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns?: ReadonlySet<string>;
	// Carrier name to its colour, for a carrier field's dot.
	colours?: ReadonlyMap<string, string | null>;
	headingId: string;
	onClose: () => void;
	closeContainer?: HTMLElement;
	// Remounts the body when it changes, with `bodyRef` called on the new one.
	bodyKey?: string;
	bodyRef?: (node: HTMLElement | null) => void;
	footer?: ReactNode;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

export function ComponentPanel({
	mode,
	description,
	fields,
	series,
	shownColumns = NO_COLUMNS,
	colours,
	headingId,
	onClose,
	closeContainer,
	bodyKey,
	bodyRef,
	footer,
}: ComponentPanelProps) {
	const typeName = useTypeName(
		mode.kind === "status" ? mode.type : (description?.url_token ?? ""),
		description?.component_type,
	);
	if (mode.kind === "add" || mode.kind === "edit") return null;
	const body =
		mode.kind === "status" ? (
			mode.body
		) : description === undefined ? null : (
			<ViewBody
				row={mode.row}
				description={description}
				fields={fields}
				series={series}
				shownColumns={shownColumns}
				colours={colours}
			/>
		);
	return (
		<>
			<PanelHeader
				glyph={description?.display.glyph ?? "generic"}
				title={mode.kind === "status" ? mode.name : mode.row.body.name}
				typeName={typeName}
				headingId={headingId}
				onClose={onClose}
				closeContainer={closeContainer}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div key={bodyKey} ref={bodyRef} className="contents">
					{body}
				</div>
			</ScrollArea>
			{footer !== undefined && (
				<div className="shrink-0 border-t p-3">{footer}</div>
			)}
		</>
	);
}

function PanelHeader({
	glyph,
	title,
	typeName,
	headingId,
	onClose,
	closeContainer,
}: {
	glyph: string;
	title: string;
	typeName: string;
	headingId: string;
	onClose: () => void;
	closeContainer?: HTMLElement;
}) {
	const { t } = useLingui();
	return (
		<div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4">
			<div className="flex min-w-0 items-center gap-2">
				<ComponentGlyph glyph={glyph} className="size-4" />
				<h2 id={headingId} className="truncate text-base font-semibold">
					{title}
				</h2>
				<Badge variant="secondary">{typeName}</Badge>
			</div>
			<TooltipButton
				variant="ghost"
				size="icon-sm"
				label={t`Close`}
				side="left"
				container={closeContainer}
				onClick={onClose}
			>
				<XIcon />
			</TooltipButton>
		</div>
	);
}

function ViewBody({
	row,
	description,
	fields,
	series,
	shownColumns,
	colours,
}: {
	row: DraftRow;
	description: ComponentTypeDescription;
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns: ReadonlySet<string>;
	colours: ReadonlyMap<string, string | null> | undefined;
}) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const shown = useShownValue();
	const ids = useId();
	const [all, setAll] = useState(false);
	const held = new Set(
		fields
			.map((field) => field.name)
			.filter((name) => stepsOf(series, name, row.key) !== undefined),
	);
	const listed = panelFields(description, fields, row.body, held, shownColumns);
	const renderField = ({ field }: PanelField) => {
		const id = `${ids}-${field.name}`;
		const value = row.body[field.name];
		const curve = typeof value === "object" && value !== null;
		return (
			<PanelRow
				key={field.name}
				id={id}
				label={field.display_name}
				attribute={field.name}
				required={field.required === true}
			>
				<PanelControl
					id={id}
					field={field}
					text={
						field.value_type === "bool"
							? isSet(row.body, field.name)
								? String(Boolean(value))
								: ""
							: shown(value, {
									numeric:
										field.value_type === "float" || field.value_type === "int",
									unit: field.unit,
								})
					}
					readOnly
					series={held.has(field.name)}
					curve={curve ? value : undefined}
					colour={
						colours !== undefined &&
						namesCarrier(field) &&
						isSet(row.body, field.name)
							? (colours.get(String(value)) ?? null)
							: undefined
					}
				/>
			</PanelRow>
		);
	};
	const required = listed.filter((each) => each.required);
	return (
		<div className="pb-20">
			{required.length > 0 && (
				<PanelSection title={t`Required`}>
					{required.map(renderField)}
				</PanelSection>
			)}
			{GROUPS.map((group) => {
				const shownHere = listed.filter(
					(each) =>
						each.group === group && !each.required && (all || each.usual),
				);
				if (shownHere.length === 0) return null;
				return (
					<PanelSection
						key={group ?? ""}
						title={group === null ? t`Other` : groupName[group]}
					>
						{shownHere.map(renderField)}
					</PanelSection>
				);
			})}
			{!all && listed.some((each) => !each.required && !each.usual) && (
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

function PanelSection({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	const trigger = useId();
	return (
		<Collapsible
			defaultOpen
			render={<section aria-labelledby={trigger} className="border-b px-4" />}
		>
			<CollapsibleTrigger
				id={trigger}
				className="group/fold flex h-11 w-full items-center text-start text-sm font-medium"
			>
				<span className="flex-1">{title}</span>
				<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
			</CollapsibleTrigger>
			<CollapsibleContent className="flex flex-col gap-3 pb-3">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
