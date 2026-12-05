import { useLingui } from "@lingui/react/macro";
import type {
	ComponentDraft,
	Constraint,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { useAddWay } from "@/features/components/use-add-way";
import type { EditScope } from "@/features/components/use-edit-scope";
import { tickId } from "@/features/components/utils";
import {
	clashOf,
	constraintNameKey,
	constraintRows,
	copyName,
	namesTaken,
	rowConstraint,
} from "@/features/constraints/constraint-draft";
import {
	ConstraintPanel,
	type ConstraintPanelEditing,
} from "@/features/constraints/constraint-panel";
import { type DraftRow, toBatch } from "@/features/drafts/draft";
import { componentPart, constraintPart } from "@/features/drafts/record";
import { readDraftRecord } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { toast } from "@/ui/toast";

export type ConstraintPanelMode =
	| { kind: "add"; source?: DraftRow }
	| { kind: "edit" | "view"; row: DraftRow };

const asText = (value: unknown) => (typeof value === "string" ? value : "");

// A stale draft can add a name the current version has since taken; the check takes
// each name once, the first, and Re-apply settles the clash.
function firstOfEachName(rows: readonly DraftRow[]): DraftRow[] {
	const seen = new Set<string>();
	return rows.filter((row) => {
		const key = constraintNameKey(asText(row.body.name));
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export interface ConstraintPanelSlotProps {
	project: string;
	name: string;
	version: string | undefined;
	network: Network;
	// The constraints as the grid shows them.
	rows: readonly DraftRow[];
	mode: ConstraintPanelMode;
	editing: EditScope | undefined;
	headingId: string;
	onClose: () => void;
	// As an Apply starts; what it answers hears, once the Apply is stored with nothing
	// refused, the row it wrote and the cell to focus.
	onApplyStart: () => (rowId: string, colId: string) => void;
}

// The custom constraint panel in the components page's side slot, writing through the
// constraints' edit scope.
export function ConstraintPanelSlot({
	project,
	name,
	version,
	network,
	rows,
	mode,
	editing,
	headingId,
	onClose,
	onApplyStart,
}: ConstraintPanelSlotProps) {
	const { t } = useLingui();
	const record = useDraftRecord(project, name, version === undefined);
	const components = componentPart(record);
	const draftBase = record?.baseVersion;
	// The check and Matches read what the draft rests on, its own base, with its
	// component operations, so a draft behind the network is checked where it applies.
	const draft = useMemo((): ComponentDraft | undefined => {
		if (draftBase === undefined) return undefined;
		const operations =
			components === undefined
				? []
				: toBatch(components, "", "").batch.operations;
		return { version_id: draftBase, operations };
	}, [components, draftBase]);
	// A blank expression, as Add a row leaves one, is no constraint the check takes; the
	// one the panel edits is checked as the panel holds it.
	const live = rows.filter(
		(row) =>
			row.status !== "deleted" &&
			(asText(row.body.expression).trim() !== "" ||
				(mode.kind !== "add" && tickId(row) === tickId(mode.row))),
	);
	const checked = firstOfEachName(live);
	const list = checked.map(rowConstraint);
	const shown = (():
		| {
				constraint: Constraint;
				editing?: ConstraintPanelEditing;
				because?: string;
		  }
		| undefined => {
		if (mode.kind === "add") {
			const { source } = mode;
			const taken = namesTaken(rows);
			const constraint: Constraint =
				source === undefined
					? { name: "", expression: "" }
					: {
							name: copyName(asText(source.body.name), taken),
							expression: asText(source.body.expression),
							...(typeof source.body.description === "string"
								? { description: source.body.description }
								: {}),
						};
			if (editing === undefined) return { constraint };
			return {
				constraint,
				editing: {
					kind: "add",
					list,
					at: list.length,
					taken,
					draft,
					onApply: async (added) => {
						const landed = onApplyStart();
						const remembered =
							source === undefined
								? useAddWay.getState().begin("panel")
								: undefined;
						const { name: named, expression, description } = added;
						const outcome = await editing.addComponents([
							{
								name: named,
								expression,
								...(description !== undefined && { description }),
							},
						]);
						if (outcome === "stored" || outcome === "refused") remembered?.();
						if (typeof outcome === "object") {
							for (const held of outcome.taken)
								toast.add({
									title: t`${named} was not added: ${held} is already in use.`,
									type: "error",
								});
							return;
						}
						if (outcome !== "stored") return;
						const row = constraintRows(
							constraintPart(readDraftRecord(project, name)),
							network.constraints ?? [],
						).find(
							(each) => each.status === "created" && each.body.name === named,
						);
						if (row !== undefined) landed(tickId(row), "name");
					},
				},
			};
		}
		const row = rows.find((each) => tickId(each) === tickId(mode.row));
		if (row === undefined) return undefined;
		const constraint = rowConstraint(row);
		const blocked = clashOf(constraintPart(record), row);
		if (blocked !== undefined) return { constraint, because: blocked };
		if (
			mode.kind === "view" ||
			editing === undefined ||
			row.status === "deleted"
		)
			return { constraint };
		const at = checked.indexOf(row);
		return {
			constraint,
			editing: {
				kind: "edit",
				list,
				at: at === -1 ? list.length : at,
				taken: namesTaken(rows, row),
				draft,
				onApply: async (_, changed) => {
					const landed = onApplyStart();
					const outcome = await editing.applyEdit(
						row,
						(["expression", "description"] as const).flatMap((field) =>
							changed[field] === undefined
								? []
								: [{ field, value: changed[field] }],
						),
						changed.name,
					);
					if (outcome === "applied") landed(tickId(row), "expression");
				},
			},
		};
	})();
	if (shown === undefined) return null;
	return (
		<ConstraintPanel
			network={network}
			constraint={shown.constraint}
			headingId={headingId}
			onClose={onClose}
			{...(shown.editing && { editing: shown.editing })}
			{...(shown.because !== undefined && {
				readOnlyBecause: shown.because,
			})}
		/>
	);
}
