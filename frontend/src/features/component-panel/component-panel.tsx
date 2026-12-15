import { useLingui } from "@lingui/react/macro";
import type {
	ComponentTypeDescription,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { FormPanel } from "@/features/component-panel/form-panel";
import { GroupedFields } from "@/features/component-panel/grouped-fields";
import { PanelControl } from "@/features/component-panel/panel-control";
import {
	namesCarrier,
	type PanelField,
	panelFields,
} from "@/features/component-panel/panel-fields";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { PanelNotes } from "@/features/component-panel/panel-notes";
import { PanelRow } from "@/features/component-panel/panel-row";
import { useShownValue } from "@/features/component-panel/use-shown-value";
import { DraftMark } from "@/features/components/draft-mark";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { TypeNoun } from "@/features/components/use-range-writes";
import {
	hasNoValue,
	isSet,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import {
	isExpressionField,
	isMultilineField,
} from "@/features/constraints/constraint-fields";
import { useConstraintCheckContext } from "@/features/constraints/use-constraint-check-context";
import type { DraftRow } from "@/features/drafts/draft";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { Badge } from "@/ui/badge";
import { ScrollArea } from "@/ui/scroll-area";

export type PanelMode =
	| {
			kind: "view";
			row: DraftRow;
			notes?: readonly string[];
			// The saved name of a row the draft renames.
			savedAs?: string;
			// The fields whose series the draft removes.
			removed?: ReadonlySet<string>;
	  }
	| { kind: "add"; source?: DraftRow }
	| {
			kind: "edit";
			row: DraftRow;
			notes?: readonly string[];
			savedAs?: string;
			// The fields marked as changed in the draft.
			drafted?: ReadonlySet<string>;
			// The field it was opened from, focused when it is a multi-line one.
			from?: string;
	  }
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
	// Close in view and status modes; add and edit close through `onCancel`.
	onClose?: () => void;
	closeContainer?: HTMLElement;
	// Remounts the body when it changes, with `bodyRef` called on the new one.
	bodyKey?: string;
	bodyRef?: (node: HTMLElement | null) => void;
	footer?: ReactNode;
	allGroups?: ReadonlySet<string>;
	onAllGroupsChange?: (group: string, all: boolean) => void;
	// The rest are add and edit's.
	editing?: EditScope;
	// The time axis a series loaded here runs along; undefined where none can be.
	seriesAxis?: readonly string[];
	axisReading?: boolean;
	axisError?: unknown;
	onAxisRetry?: () => void;
	onOpenSeries?: (row: DraftRow, field: FieldDescription) => void;
	// Offered on an existing component's empty field that takes a series.
	onAddSeries?: (row: DraftRow, field: FieldDescription) => void;
	// An Add series from the form is being stored; the form takes no input meanwhile.
	addingSeries?: boolean;
	// False while `editing` is held from before a refresh; Add and Apply wait for it.
	writable?: boolean;
	noun?: TypeNoun;
	// The host's write of an add's bodies, so the host can record how it was added.
	add?: EditScope["addComponents"];
	// The row as the draft shows it now, by its tick id; undefined once it is gone.
	liveRow?: (row: DraftRow) => DraftRow | undefined;
	// Runs once the add lands, `mounted` false when the panel has gone since.
	onAdded?: (names: readonly string[], mounted: boolean) => void;
	onUnsavedChange?: (unsaved: boolean) => void;
	// Closes after the panel's work is done.
	onDone?: () => void;
	// Cancel, Close and Escape; the host asks first when the panel holds input.
	onCancel?: () => void;
	// Shown beside Close, for a host that does not already name the type around the panel.
	typeName?: string;
	// The form is how the panel always shows: it has no Cancel, and takes no focus as it
	// mounts, which a reseed does unasked.
	standing?: boolean;
}

const NO_COLUMNS: ReadonlySet<string> = new Set();

export function ComponentPanel(props: ComponentPanelProps) {
	const {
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
		allGroups,
		onAllGroupsChange,
		typeName,
	} = props;
	if (mode.kind === "add" || mode.kind === "edit") {
		const { editing, noun, add } = props;
		if (
			description === undefined ||
			editing === undefined ||
			noun === undefined ||
			(mode.kind === "add" && add === undefined)
		)
			return null;
		return (
			<FormPanel
				{...props}
				mode={mode}
				description={description}
				editing={editing}
				noun={noun}
				add={add}
				shownColumns={shownColumns}
			/>
		);
	}
	const body =
		mode.kind === "status" ? (
			mode.body
		) : description === undefined ? null : (
			<ViewBody
				row={mode.row}
				notes={mode.notes}
				removed={mode.removed}
				description={description}
				fields={fields}
				series={series}
				shownColumns={shownColumns}
				colours={colours}
				allGroups={allGroups}
				onAllGroupsChange={onAllGroupsChange}
			/>
		);
	return (
		<>
			<PanelHeader
				glyph={description?.display.glyph ?? "generic"}
				title={mode.kind === "status" ? mode.name : mode.row.body.name}
				savedAs={mode.kind === "view" ? mode.savedAs : undefined}
				actions={
					typeName !== undefined && (
						<Badge variant="secondary">{typeName}</Badge>
					)
				}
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
				<div className="shrink-0 border-t px-5 py-3">{footer}</div>
			)}
		</>
	);
}

function ViewBody({
	row,
	notes,
	removed,
	description,
	fields,
	series,
	shownColumns,
	colours,
	allGroups,
	onAllGroupsChange,
}: {
	row: DraftRow;
	notes: readonly string[] | undefined;
	removed: ReadonlySet<string> | undefined;
	description: ComponentTypeDescription;
	fields: readonly FieldDescription[];
	series: TypeSeries;
	shownColumns: ReadonlySet<string>;
	colours: ReadonlyMap<string, string | null> | undefined;
	allGroups: ReadonlySet<string> | undefined;
	onAllGroupsChange: ((group: string, all: boolean) => void) | undefined;
}) {
	const { t } = useLingui();
	const shown = useShownValue();
	const ids = useId();
	// As the Components grid, a struck row's edits are not marked.
	const changed = new Set(
		row.status === "deleted" ? [] : [...row.changed, ...(removed ?? [])],
	);
	const held = new Set(
		fields
			.map((field) => field.name)
			.filter(
				(name) =>
					stepsOf(series, name, row.key) !== undefined && !removed?.has(name),
			),
	);
	const listed = panelFields(description, fields, row.body, held, shownColumns);
	const checkSource = useConstraintCheckContext();
	const expressionBox = useRef<HTMLTextAreaElement>(null);
	useEffect(() => expressionBox.current?.focus(), []);
	const renderField = ({ field }: PanelField) => {
		const id = `${ids}-${field.name}`;
		const value = row.body[field.name];
		if (
			checkSource !== undefined &&
			isExpressionField(description.url_token, field.name)
		)
			return (
				<ExpressionEditor
					key={field.name}
					ref={expressionBox}
					network={checkSource.network}
					mode="constraint"
					label={field.name}
					required={field.required === true}
					value={typeof value === "string" ? value : ""}
					readOnly
				/>
			);
		const curve = typeof value === "object" && value !== null;
		return (
			<PanelRow
				key={field.name}
				id={id}
				label={field.display_name}
				attribute={field.name}
				description={field.description}
				unit={field.unit}
				plain={held.has(field.name)}
				required={field.required === true}
			>
				<div className="relative">
					{changed.has(field.name) && (
						<DraftMark id={`${id}-drafted`} label={t`Edited in your draft`} />
					)}
					<PanelControl
						id={id}
						field={field}
						multiline={isMultilineField(description.url_token, field.name)}
						describedBy={changed.has(field.name) ? `${id}-drafted` : undefined}
						text={
							field.value_type === "bool"
								? isSet(row.body, field.name)
									? String(Boolean(value))
									: ""
								: shown(value, {
										numeric:
											field.value_type === "float" ||
											field.value_type === "int",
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
				</div>
			</PanelRow>
		);
	};
	return (
		<div className="pb-20">
			<PanelNotes notes={notes} />
			<GroupedFields
				listed={listed}
				renderField={renderField}
				isSet={({ field }) =>
					!hasNoValue(field, row.body[field.name]) || held.has(field.name)
				}
				allGroups={allGroups}
				onAllGroupsChange={onAllGroupsChange}
			/>
		</div>
	);
}
