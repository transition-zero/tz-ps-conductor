import { useQueryClient } from "@tanstack/react-query";
import { colourFor } from "@/features/components/colour-sequence";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	referenceRowsQueryOptions,
	referenceTargets,
} from "@/features/components/utils";
import { type Attributes, overlayRows } from "@/features/drafts/draft";
import { readDraft } from "@/features/drafts/store";

/**
 * Reads what a new component of the scope's type starts with and answers it by the
 * component's name: a required reference whose one target type holds one component
 * takes its name, and a `color` takes `colourFor`. It reads each listing only when
 * called, from the cache where it is fresh, and leaves out a reference it cannot read.
 */
export function useStartingValues(
	editing: EditScope | undefined,
): () => Promise<(name: string) => Attributes> {
	const queryClient = useQueryClient();
	return async () => {
		if (editing === undefined) return () => ({});
		const { project, name, base, tokens, fields } = editing;
		const lone: [string, string][] = [];
		for (const field of fields) {
			if (
				field.is_output ||
				field.references?.strength !== "required" ||
				field.references.also_catalogue === true
			)
				continue;
			const [target, ...others] = referenceTargets(field.references, tokens);
			if (target === undefined || others.length > 0) continue;
			try {
				const listed = await queryClient.fetchQuery(
					referenceRowsQueryOptions(project, name, target.token, base),
				);
				const names = overlayRows(
					readDraft(project, name),
					target.token,
					target.componentType,
					listed.items,
				)
					.filter((each) => each.status !== "deleted")
					.map((each) => each.body.name);
				const [only] = names;
				if (only !== undefined && names.length === 1)
					lone.push([field.name, only]);
			} catch {
				// An unread listing fills nothing; the user picks the reference.
			}
		}
		const colours = fields.some(
			(field) => field.name === "color" && !field.is_output,
		);
		return (added) => ({
			...Object.fromEntries(lone),
			...(colours && { color: colourFor(added, editing.coloursInUse()) }),
		});
	};
}
