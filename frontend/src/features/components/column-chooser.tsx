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
import {
	type ColumnViewsProps,
	ViewPicker,
} from "@/features/components/view-picker";
import { tokenOrNothing, track } from "@/features/product-tips/track";
import { trackSettled } from "@/features/product-tips/track-settled";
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

const FOOTER_ACTION =
	"w-full justify-start gap-2.5 rounded-lg px-2.5 font-normal text-foreground-secondary";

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
	// Each column ticked since the popover opened: whether it showed then, and now.
	const picked = useRef(new Map<string, { was: boolean; now: boolean }>());
	const openChange = (next: boolean) => {
		setOpen(next);
		if (next) return;
		const changed = [...picked.current].filter(
			([, { was, now }]) => was !== now,
		);
		picked.current.clear();
		if (changed.length === 0) return;
		const { grid, componentType } = views.usage;
		const only = changed.length === 1 ? changed[0]?.[0] : undefined;
		const column = only === undefined ? undefined : tokenOrNothing(only);
		track("column_picked", {
			grid,
			component_type: componentType,
			shown: changed.filter(([, { now }]) => now).length,
			hidden: changed.filter(([, { now }]) => !now).length,
			...(column !== undefined && { column }),
		});
	};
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
		return {
			id: field.name,
			name: field.name,
			detail: display,
			label: pinned ? t`Show ${display} (required)` : t`Show ${display}`,
			checked: visible.has(field.name),
			disabled: pinned,
			note: pinned ? t`Required` : undefined,
			search: [field.name, display],
		};
	};
	const attributes = ORDER.flatMap((group): ColumnChecklistGroup[] => {
		const members = fields.filter((field) => field.group === group);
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
	const show = (changed: readonly ColumnChecklistItem[], shown: boolean) => {
		const next = new Set(visible);
		for (const { id, disabled: pinned } of changed) {
			if (pinned) continue;
			if (shown) next.add(id);
			else next.delete(id);
			picked.current.set(id, {
				was: picked.current.get(id)?.was ?? visible.has(id),
				now: shown,
			});
		}
		onChange(next);
	};

	return (
		<>
			<ColumnChecklist
				open={open}
				onOpenChange={openChange}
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
							openChange(false);
							setNaming(({ serial }) => ({ renaming, serial: serial + 1 }));
							setDialogOpen(true);
						}}
					/>
				}
				title={t`Columns`}
				count={t`${shownCount} of ${total} shown`}
				groups={attributes}
				onCheck={show}
				footer={
					<>
						<Button
							variant="ghost"
							size="lg"
							onClick={() => {
								onResetWidths();
								trackSettled("column_resized", {
									grid: views.usage.grid,
									how: "reset_widths",
								});
							}}
							className={FOOTER_ACTION}
						>
							<MoveHorizontalIcon
								strokeWidth={1.75}
								className="size-3.75 text-muted-foreground"
							/>
							{t`Reset column widths`}
						</Button>
						{views.disabled && (
							<Button
								variant="ghost"
								size="lg"
								onClick={() => views.onPick("default")}
								className={FOOTER_ACTION}
							>
								<RotateCcwIcon
									strokeWidth={1.75}
									className="size-3.75 text-muted-foreground"
								/>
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
