import type {
	ComponentDraft,
	Constraint,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use, useMemo } from "react";
import { tickId } from "@/features/components/utils";
import {
	constraintNameKey,
	rowConstraint,
} from "@/features/constraints/constraint-draft";
import { type DraftRow, toBatch } from "@/features/drafts/draft";
import { componentPart } from "@/features/drafts/record";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import type { ExpressionNetwork } from "@/features/expressions/expression-editor";
import type { ExpressionPreviewSource } from "@/features/expressions/expression-reference";
import { networkPreview } from "@/features/expressions/preview";

export interface ConstraintCheckSource {
	network: ExpressionNetwork;
	// The draft's base with its component operations, so a draft behind the network is
	// checked where it applies; none without a draft.
	draft: ComponentDraft | undefined;
	// The list the draft leaves that a check sends, an expression's own place among them
	// given by `at`.
	constraints: readonly Constraint[];
	// The place of `row`'s expression in `constraints`; one not in it goes last.
	at: (row: DraftRow | undefined) => number;
	// The id (`tickId`) of the row each of `constraints` is, in the same order.
	keys: readonly string[];
	preview: ExpressionPreviewSource;
}

export const ConstraintCheckContext = createContext<
	ConstraintCheckSource | undefined
>(undefined);

export const useConstraintCheckContext = () => use(ConstraintCheckContext);

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The check source for a network's custom constraints as `rows` show them, or none
 * without a network, which reads nothing of the draft. A row the API would refuse,
 * which would refuse the whole check, is left out of the list: a blank expression, or
 * NUL in any of its text. A stale draft can add a name the current version has since
 * taken, so each name goes once, the first, and Re-apply settles the clash.
 */
export function useConstraintCheckSource({
	project,
	name,
	version,
	network,
	rows,
}: {
	project: string;
	name: string;
	version: string | undefined;
	network: Network | undefined;
	rows: readonly DraftRow[];
}): ConstraintCheckSource | undefined {
	const checks = network !== undefined;
	const record = useDraftRecord(project, name, checks && version === undefined);
	const components = componentPart(record);
	const draftBase = record?.baseVersion;
	const draft = useMemo((): ComponentDraft | undefined => {
		if (!checks || draftBase === undefined) return undefined;
		const operations =
			components === undefined
				? []
				: toBatch(components, "", "").batch.operations;
		return { version_id: draftBase, operations };
	}, [checks, components, draftBase]);
	const checked = useMemo(() => {
		if (!checks) return [];
		const seen = new Set<string>();
		return rows.filter((row) => {
			if (row.status === "deleted") return false;
			if (asText(row.body.expression).trim() === "") return false;
			if (
				Object.values(rowConstraint(row)).some((text) =>
					text.includes("\u0000"),
				)
			)
				return false;
			const key = constraintNameKey(asText(row.body.name));
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}, [checks, rows]);
	const constraints = useMemo(() => checked.map(rowConstraint), [checked]);
	const keys = useMemo(() => checked.map(tickId), [checked]);
	return useMemo(() => {
		if (network === undefined) return undefined;
		return {
			network,
			draft,
			constraints,
			at: (row) => {
				const at = row === undefined ? -1 : keys.indexOf(tickId(row));
				return at === -1 ? constraints.length : at;
			},
			keys,
			preview: networkPreview(network, "constraint", draft),
		};
	}, [network, draft, constraints, keys]);
}
