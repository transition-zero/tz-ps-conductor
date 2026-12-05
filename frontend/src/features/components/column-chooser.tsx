import { useLingui } from "@lingui/react/macro";
import {
	type FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ComponentProps, useRef, useState } from "react";
import {
	ColumnChecklist,
	type ColumnChecklistGroup,
	type ColumnChecklistItem,
} from "@/components/column-checklist";
import {
	SaveViewDialog,
	type SaveViewNaming,
} from "@/features/components/save-view-dialog";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { useViewLabels } from "@/features/components/use-view-labels";
import { isStatisticName, statisticKind } from "@/features/components/utils";
import {
	type ColumnViewsProps,
	ViewPicker,
} from "@/features/components/view-picker";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	ChevronDown,
	Columns3,
	MoveHorizontalIcon,
	RotateCcwIcon,
} from "@/ui/icons";

export interface ColumnChooserProps {
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	disabled: boolean;
	onChange: (visible: ReadonlySet<string>) => void;
	onResetWidths: () => void;
	container?: ComponentProps<typeof ColumnChecklist>["container"];
	views: ColumnViewsProps;
	// A toolbar that holds more and does not wrap drops the view's name and the chevron
	// below 36rem.
	crowded?: boolean;
}

const ORDER = [...Object.values(ParameterGroup), null] as const;

// "Columns ·" goes first where a view is named, which then names the button alone.
const NAMED_WORDS = "@max-6xl/toolbar:sr-only";

export function ColumnChooser({
	fields,
	visible,
	disabled,
	onChange,
	onResetWidths,
	container,
	views,
	crowded = false,
}: ColumnChooserProps) {
	const { t, i18n } = useLingui();
	const labels = useGroupLabels();
	const { labels: viewLabels, labelOf } = useViewLabels();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [naming, setNaming] = useState<SaveViewNaming>({
		renaming: undefined,
		serial: 0,
	});
	const [dialogOpen, setDialogOpen] = useState(false);
	const { onSave, onRename, ...picker } = views;
	const name = views.matched && labelOf(views.matched[0] ?? "custom");
	const trigger = name === undefined ? t`Columns` : t`Columns: ${name}`;
	const words = crowded
		? "@max-3xl/toolbar:sr-only"
		: "@max-4xl/toolbar:sr-only";
	const named = crowded ? words : NAMED_WORDS;
	const shownCount = i18n.number(
		fields.filter((field) => visible.has(field.name)).length,
	);
	const total = i18n.number(fields.length);
	const item = (field: FieldDescription): ColumnChecklistItem => {
		const pinned = field.required === true;
		const display = field.display_name;
		const statistic = isStatisticName(field.name);
		return {
			id: field.name,
			name: statistic ? display : field.name,
			detail: statistic ? field.unit : display,
			label: pinned ? t`Show ${display} (required)` : t`Show ${display}`,
			checked: visible.has(field.name),
			disabled: pinned,
			note: pinned ? t`Required` : undefined,
			// A statistic's column name holds a prefix the list never shows.
			search: statistic ? [display] : [field.name, display],
		};
	};
	const attributes = ORDER.flatMap((group): ColumnChecklistGroup[] => {
		const members = fields.filter(
			(field) => !isStatisticName(field.name) && field.group === group,
		);
		// Basics always holds Name while the list is unfiltered.
		const lead: ColumnChecklistItem | undefined =
			group === "basics"
				? {
						id: "name",
						name: t`Name`,
						label: t`Show Name (required)`,
						checked: true,
						disabled: true,
						note: t`Required`,
						hint: t`Every component needs a name, so it can't be hidden`,
						search: [],
					}
				: undefined;
		return members.length > 0 || lead
			? [{ label: labels[group ?? "other"], items: members.map(item), lead }]
			: [];
	});
	const statistics = (
		[
			["measure", t`Statistics`],
			["custom", t`Your measures`],
		] as const
	).flatMap(([kind, label]): ColumnChecklistGroup[] => {
		const members = fields.filter(
			(field) => statisticKind(field.name) === kind,
		);
		return members.length > 0 ? [{ label, items: members.map(item) }] : [];
	});
	const show = (changed: readonly ColumnChecklistItem[], shown: boolean) => {
		const next = new Set(visible);
		for (const { id, disabled: pinned } of changed) {
			if (pinned) continue;
			if (shown) next.add(id);
			else next.delete(id);
		}
		onChange(next);
	};

	return (
		<>
			<ColumnChecklist
				open={open}
				onOpenChange={setOpen}
				disabled={disabled}
				container={container}
				trigger={
					<Button
						ref={triggerRef}
						variant="ghost"
						size="default"
						aria-label={trigger}
						title={trigger}
						className="@max-sm/toolbar:px-1.5"
					/>
				}
				header={
					<ViewPicker
						{...picker}
						onName={(renaming) => {
							setOpen(false);
							setNaming(({ serial }) => ({ renaming, serial: serial + 1 }));
							setDialogOpen(true);
						}}
					/>
				}
				title={t`Columns`}
				count={t`${shownCount} of ${total} shown`}
				groups={[...attributes, ...statistics]}
				onCheck={show}
				footer={
					<>
						<Button
							variant="ghost"
							size="default"
							onClick={onResetWidths}
							className="w-full justify-start gap-2.5 px-2.5 font-normal text-foreground-secondary"
						>
							<MoveHorizontalIcon className="text-muted-foreground" />
							{t`Reset column widths`}
						</Button>
						{views.disabled && (
							<Button
								variant="ghost"
								size="default"
								onClick={() => views.onPick("default")}
								className="w-full justify-start gap-2.5 px-2.5 font-normal text-foreground-secondary"
							>
								<RotateCcwIcon className="text-muted-foreground" />
								{t`Default columns`}
							</Button>
						)}
					</>
				}
			>
				<Columns3 />
				<span className={name === undefined ? words : named}>{t`Columns`}</span>
				{name !== undefined && (
					<>
						<span className={cn("text-muted-foreground", named)}>·</span>
						<span
							className={cn(
								"max-w-32 truncate text-muted-foreground",
								views.matched?.length === 0 && "italic",
								crowded ? "@max-xl/toolbar:sr-only" : words,
							)}
						>
							{name}
						</span>
					</>
				)}
				<ChevronDown
					className={cn(
						"size-3.5 text-muted-foreground",
						crowded && "@max-xl/toolbar:hidden",
					)}
				/>
			</ColumnChecklist>
			<SaveViewDialog
				open={dialogOpen}
				naming={naming}
				reserved={Object.values(viewLabels)}
				onOpenChange={setDialogOpen}
				finalFocus={triggerRef}
				onSave={onSave}
				onRename={onRename}
			/>
		</>
	);
}
