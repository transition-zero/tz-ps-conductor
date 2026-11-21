import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type DataGridEditorProps,
	editorPortalClass,
} from "@/components/data-grid";
import { useEditScope } from "@/features/components/use-edit-scope";
import {
	referenceRowsQueryOptions,
	referenceTargets,
} from "@/features/components/utils";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/ui/combobox";

// `name` null resets the field to its default.
interface Choice {
	name: string | null;
	label: string;
}

export function ReferenceEditor({
	row,
	colId,
	close,
	cell,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const { project, name, framework, tokens, fields, edit } = useEditScope();
	const field = fields.find((each) => each.name === colId);
	const targets = referenceTargets(field?.references ?? null, tokens);
	const catalogue = field?.references?.also_catalogue === true;
	const draft = useDraft(project, name);
	const rows = useQueries({
		queries: targets.map((target) =>
			referenceRowsQueryOptions(project, name, target.token),
		),
	});
	const standard = useQueries({
		queries: catalogue
			? targets.map((target) =>
					getListFrameworkStandardTypesQueryOptions(framework, target.token),
				)
			: [],
	});
	if (field === undefined) return null;
	const reads = [...rows, ...standard];
	const failed = reads.filter(
		(read) => read.data === undefined && read.isError,
	);
	const pending = reads.some(
		(read) => read.data === undefined && !read.isError,
	);
	const components = targets
		.flatMap((target, index) =>
			overlayRows(
				draft,
				target.token,
				target.componentType,
				rows[index]?.data?.items ?? [],
			)
				.filter((each) => each.status !== "deleted")
				.map((each) => each.body.name),
		)
		.sort((a, b) => a.localeCompare(b));
	const names = [
		...new Set([
			...components,
			...standard.flatMap((read) =>
				(read.data?.items ?? []).map((each) => each.name),
			),
		]),
	];
	const choices: Choice[] = [
		...names.map((each) => ({ name: each, label: each })),
		...(field.required === true
			? []
			: [{ name: null, label: t`Reset to default` }]),
	];
	const current = row.body[colId];
	const picked =
		choices.find((each) => each.name !== null && each.name === current) ?? null;

	return (
		<div style={{ width: Math.max(cell.width, 224) }}>
			<Combobox<Choice>
				items={choices}
				defaultOpen
				value={picked}
				defaultInputValue={typed}
				itemToStringLabel={(each) => each.label}
				isItemEqualToValue={(a, b) => a.name === b.name}
				// Clearing the text clears the value too, which is no pick.
				onValueChange={(choice) => {
					if (choice === null) return;
					edit(row, field.name, choice.name);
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
					{failed.length > 0 && (
						<ReadFailed
							error={failed[0]?.error}
							onRetry={() => {
								for (const read of failed) void read.refetch();
							}}
							className="p-3"
						/>
					)}
					{!pending && failed.length === 0 && (
						<ComboboxEmpty>{t`No name matches.`}</ComboboxEmpty>
					)}
					<ComboboxList>
						{(each: Choice) => (
							<ComboboxItem key={each.name ?? ""} value={each}>
								{each.label}
							</ComboboxItem>
						)}
					</ComboboxList>
					{pending && (
						<p className="py-2 text-center text-muted-foreground text-sm">
							{t`Loading…`}
						</p>
					)}
				</ComboboxContent>
			</Combobox>
		</div>
	);
}
