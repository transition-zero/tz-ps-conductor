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
import { stepsOf, type TypeSeries } from "@/features/components/utils";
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
	| { kind: "edit"; row: DraftRow };

export interface ComponentPanelProps {
	mode: PanelMode;
	description: ComponentTypeDescription;
	// The type's fields as `gridFields` gives them.
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns?: ReadonlySet<string>;
	// Carrier name to its colour, for a carrier field's dot.
	colours?: ReadonlyMap<string, string | null>;
	headingId: string;
	onClose: () => void;
	closeContainer?: HTMLElement;
	footer?: ReactNode;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

const isSet = (value: unknown) => value !== undefined && value !== null;

// The header, the fields and the footer, for a host that has the row. A host that
// shows its own loading or failed state in the same frame composes `PanelHeader` and
// `PanelBody`, so the header outlives that state.
export function ComponentPanel({
	headingId,
	onClose,
	closeContainer,
	footer,
	...body
}: ComponentPanelProps) {
	const { mode, description } = body;
	const typeName = useTypeName(
		description.url_token,
		description.component_type,
	);
	if (mode.kind !== "view") return null;
	return (
		<>
			<PanelHeader
				glyph={description.display.glyph}
				title={mode.row.body.name}
				typeName={typeName}
				headingId={headingId}
				onClose={onClose}
				closeContainer={closeContainer}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<PanelBody {...body} />
			</ScrollArea>
			{footer !== undefined && (
				<div className="shrink-0 border-t p-3">{footer}</div>
			)}
		</>
	);
}

export function PanelHeader({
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

export function PanelBody({
	mode,
	description,
	fields,
	series,
	shownColumns = NO_COLUMNS,
	colours,
}: Pick<
	ComponentPanelProps,
	"mode" | "description" | "fields" | "series" | "shownColumns" | "colours"
>) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const shown = useShownValue();
	const ids = useId();
	const [all, setAll] = useState(false);
	if (mode.kind !== "view") return null;
	const { row } = mode;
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
							? isSet(value)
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
						colours !== undefined && namesCarrier(field) && isSet(value)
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
