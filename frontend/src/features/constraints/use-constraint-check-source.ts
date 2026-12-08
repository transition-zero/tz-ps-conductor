import type {
	ComponentDraft,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { tickId } from "@/features/components/utils";
import {
	asText,
	constraintNameKey,
	rowConstraint,
} from "@/features/constraints/constraint-draft";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import { type DraftRow, toBatch } from "@/features/drafts/draft";
import { componentPart } from "@/features/drafts/record";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { networkPreview } from "@/features/expressions/preview";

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
