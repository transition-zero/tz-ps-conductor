import { useLingui } from "@lingui/react/macro";
import {
	type FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import type { ComponentProps } from "react";
import {
	ColumnChecklist,
	type ColumnChecklistGroup,
	type ColumnChecklistItem,
} from "@/components/column-checklist";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { isStatisticName, statisticKind } from "@/features/components/utils";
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
	// Undefined goes back to the type's default columns.
	onChange: (visible: ReadonlySet<string> | undefined) => void;
	onResetWidths: () => void;
	container?: ComponentProps<typeof ColumnChecklist>["container"];
}

const ORDER = [...Object.values(ParameterGroup), null] as const;

export function ColumnChooser({
	fields,
	visible,
	disabled,
	onChange,
	onResetWidths,
	container,
}: ColumnChooserProps) {
	const { t, i18n } = useLingui();
	const labels = useGroupLabels();
	const shownCount = i18n.number(
		fields.filter((field) => visible.has(field.name)).length,
	);
	const total = i18n.number(fields.length);
	const item = (field: FieldDescription): ColumnChecklistItem => {
		const pinned = field.required === true;
		const name = field.display_name;
		const statistic = isStatisticName(field.name);
		return {
			id: field.name,
			name: statistic ? name : field.name,
			detail: statistic ? field.unit : name,
			label: pinned ? t`Show ${name} (required)` : t`Show ${name}`,
			checked: visible.has(field.name),
			disabled: pinned,
			note: pinned ? t`Required` : undefined,
			// A statistic's column name holds a prefix the list never shows.
			search: statistic ? [name] : [field.name, name],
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
		<ColumnChecklist
			disabled={disabled}
			container={container}
			trigger={
				<Button
					variant="ghost"
					size="default"
					aria-label={t`Columns`}
					title={t`Columns`}
					className="@max-sm/toolbar:px-1.5"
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
					<Button
						variant="ghost"
						size="default"
						onClick={() => onChange(undefined)}
						className="w-full justify-start gap-2.5 px-2.5 font-normal text-foreground-secondary"
					>
						<RotateCcwIcon className="text-muted-foreground" />
						{t`Default columns`}
					</Button>
				</>
			}
		>
			<Columns3 />
			<ChevronDown className="size-3.5 text-muted-foreground" />
		</ColumnChecklist>
	);
}
