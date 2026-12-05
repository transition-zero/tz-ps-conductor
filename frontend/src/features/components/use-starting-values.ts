import { useQueryClient } from "@tanstack/react-query";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { colourFor } from "@/features/components/colour-sequence";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	loneReferenceTarget,
	referenceRowsQueryOptions,
} from "@/features/components/utils";
import { type Attributes, overlayRows } from "@/features/drafts/draft";
import { readDraft } from "@/features/drafts/store";

/**
 * Reads what a new component of the scope's type starts with and answers it by the
 * component's name: a required reference whose one target type holds one component
 * takes its name, and a `color` takes `colourFor`. It reads each listing only when
 * called, from the cache whatever its age, and leaves out a reference it cannot read.
 */
export function useStartingValues(
	editing: EditScope | undefined,
): () => Promise<(name: string) => Attributes> {
	const queryClient = useQueryClient();
	return async () => {
		if (editing === undefined) return () => ({});
		const { project, name, base, tokens, fields } = editing;
		const listings: {
			field: string;
			target: { componentType: string; token: string };
			items: readonly ComponentBody[];
		}[] = [];
		for (const field of fields) {
			const target = loneReferenceTarget(field, tokens);
			if (target === undefined) continue;
			try {
				const listed = await queryClient.ensureQueryData(
					referenceRowsQueryOptions(project, name, target.token, base),
				);
				listings.push({ field: field.name, target, items: listed.items });
			} catch {}
		}
		const colours = fields.some(
			(field) => field.name === "color" && !field.is_output,
		);
		// Named against the draft as the row is made, which may have moved on while
		// the listings were read.
		return (added) => {
			const draft = readDraft(project, name);
			const lone = listings.flatMap(({ field, target, items }) => {
				const names = overlayRows(
					draft,
					target.token,
					target.componentType,
					items,
				)
					.filter((each) => each.status !== "deleted")
					.map((each) => each.body.name);
				const [only] = names;
				return only !== undefined && names.length === 1
					? [[field, only] as const]
					: [];
			});
			return {
				...Object.fromEntries(lone),
				...(colours && { color: colourFor(added, editing.coloursInUse()) }),
			};
		};
	};
}
