import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import {
	type DataGridEditorProps,
	editorPortalClass,
} from "@/components/data-grid";
import { componentRowsQueryOptions } from "@/features/components/components-page";
import { useEditScope } from "@/features/components/use-edit-scope";
import { referenceTargets } from "@/features/components/utils";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/combobox";

// The names a reference may take: each target type's components as the draft leaves
// them.
export function ReferenceEditor({
	row,
	colId,
	close,
	cell,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { project, name, tokens, fields, edit } = useEditScope();
	const field = fields.find((each) => each.name === colId);
	const targets = referenceTargets(field?.references ?? null, tokens);
	const draft = useDraft(project, name);
	const reads = useQueries({
		queries: targets.map((target) =>
			componentRowsQueryOptions(project, name, target.token),
		),
	});
	if (field === undefined) return null;
	const loaded = reads.every((read) => read.data !== undefined);
	const names = [
		...new Set(
			targets.flatMap((target, index) =>
				overlayRows(
					draft,
					target.token,
					target.componentType,
					reads[index]?.data?.items ?? [],
				)
					.filter((each) => each.status !== "deleted")
					.map((each) => each.body.name),
			),
		),
	].sort((a, b) => a.localeCompare(b));
	const current = row.body[colId];

	return (
		<div style={{ width: Math.max(cell.width, 224) }}>
			<Combobox<string>
				items={names}
				defaultOpen
				value={typeof current === "string" ? current : null}
				// Clearing the text clears the value too, which is no pick.
				onValueChange={(picked) => {
					if (picked === null) return;
					edit(row, field.name, picked);
					close();
				}}
			>
				<ComboboxInput
					autoFocus
					aria-label={field.display_name}
					placeholder={t`Find a name…`}
					className="h-8 w-full"
				/>
				<ComboboxContent className={editorPortalClass}>
					<ComboboxEmpty>
						{loaded ? t`No name matches.` : t`Loading…`}
					</ComboboxEmpty>
					<ComboboxList>
						{(each: string) => (
							<ComboboxItem key={each} value={each}>
								{each}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
		</div>
	);
}
