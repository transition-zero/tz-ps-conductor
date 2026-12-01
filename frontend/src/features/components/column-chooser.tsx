import { useLingui } from "@lingui/react/macro";
import {
	type FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ComponentProps, useId, useState } from "react";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { isStatisticName, statisticKind } from "@/features/components/utils";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import {
	ChevronDown,
	Columns3,
	MoveHorizontalIcon,
	RotateCcwIcon,
	SearchIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { ScrollArea } from "@/ui/scroll-area";

export interface ColumnChooserProps {
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	disabled: boolean;
	// Undefined goes back to the type's default columns.
	onChange: (visible: ReadonlySet<string> | undefined) => void;
	onResetWidths: () => void;
	container?: ComponentProps<typeof PopoverContent>["container"];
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
	const title = useId();
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const shownCount = i18n.number(
		fields.filter((field) => visible.has(field.name)).length,
	);
	const total = i18n.number(fields.length);
	// A statistic's column name holds a prefix the list never shows.
	const found = fields.filter(
		(field) =>
			needle === "" ||
			(!isStatisticName(field.name) &&
				field.name.toLowerCase().includes(needle)) ||
			field.display_name.toLowerCase().includes(needle),
	);
	const attributes = ORDER.flatMap((group) => {
		const members = found.filter(
			(field) => !isStatisticName(field.name) && field.group === group,
		);
		// Basics always holds Name while the list is unfiltered.
		const keep = members.length > 0 || (group === "basics" && needle === "");
		return keep
			? [{ group, label: labels[group ?? "other"], fields: members }]
			: [];
	});
	const statistics = (
		[
			["measure", t`Statistics`],
			["custom", t`Your measures`],
		] as const
	).flatMap(([kind, label]) => {
		const members = found.filter((field) => statisticKind(field.name) === kind);
		return members.length > 0 ? [{ group: null, label, fields: members }] : [];
	});
	const groups = [...attributes, ...statistics];
	const show = (changed: readonly FieldDescription[], shown: boolean) => {
		const next = new Set(visible);
		for (const field of changed) {
			if (field.required === true) continue;
			if (shown) next.add(field.name);
			else next.delete(field.name);
		}
		onChange(next);
	};

	return (
		<Popover onOpenChange={(open) => !open && setQuery("")}>
			<PopoverTrigger
				disabled={disabled}
				render={
					<Button
						variant="ghost"
						size="default"
						aria-label={t`Columns`}
						title={t`Columns`}
						className="@max-sm/toolbar:px-1.5"
					/>
				}
			>
				<Columns3 />
				<ChevronDown className="size-3.5 text-muted-foreground" />
			</PopoverTrigger>
			<PopoverContent
				container={container}
				align="end"
				aria-labelledby={title}
				className="max-h-(--available-height) w-80 gap-1 rounded-2xl p-1.5"
			>
				<div className="flex items-baseline justify-between px-2.5 pt-1 pb-0.5">
					<span id={title} className="text-base font-semibold">
						{t`Columns`}
					</span>
					<span className="text-sm text-muted-foreground tabular-nums">
						{t`${shownCount} of ${total} shown`}
					</span>
				</div>
				<InputGroup variant="filled" className="mx-1 h-8 w-auto rounded-md">
					<InputGroupAddon className="ps-3 text-foreground-secondary">
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						autoFocus
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t`Search columns`}
						aria-label={t`Search columns`}
					/>
				</InputGroup>
				<ScrollArea className="min-h-0 flex-1" viewportClassName="max-h-105">
					{/* The popover's width, so a long label truncates rather than widening the list. */}
					<div className="w-77">
						{groups.length === 0 && (
							<p className="px-3 py-4 text-muted-foreground">
								{t`No column matches “${needle}”.`}
							</p>
						)}
						{groups.map(({ group, label, fields: members }, index) => {
							const count = members.filter((field) =>
								visible.has(field.name),
							).length;
							const all = count === members.length;
							const counted = i18n.number(count);
							const of = i18n.number(members.length);
							return (
								<fieldset
									key={label}
									aria-label={label}
									className={index > 0 ? "border-t py-0.5" : "py-0.5"}
								>
									{members.length === 0 ? (
										<p className="flex h-7 items-center px-2.5 font-medium">
											{label}
										</p>
									) : (
										<label
											htmlFor={`${title}-${label}`}
											className="flex h-7 cursor-pointer items-center gap-2 rounded-md px-2.5 hover:bg-accent"
										>
											<Checkbox
												id={`${title}-${label}`}
												aria-label={t`Show all ${label} columns`}
												checked={all}
												indeterminate={!all && count > 0}
												onCheckedChange={(checked) => show(members, checked)}
											/>
											<span className="flex-1 font-medium">{label}</span>
											<span className="text-xs text-muted-foreground tabular-nums">
												{t`${counted} of ${of}`}
											</span>
										</label>
									)}
									{group === "basics" && needle === "" && (
										<label
											htmlFor={`${title}-name`}
											title={t`Every component needs a name, so it can't be hidden`}
											className="flex h-7 cursor-not-allowed items-center gap-2 rounded-md ps-7 pe-2.5"
										>
											<Checkbox
												id={`${title}-name`}
												aria-label={t`Show Name (required)`}
												checked
												disabled
											/>
											<span className="min-w-0 flex-1 truncate">{t`Name`}</span>
											<span className="shrink-0 text-xs text-muted-foreground">
												{t`Required`}
											</span>
										</label>
									)}
									{members.map((field) => {
										const pinned = field.required === true;
										const name = field.display_name;
										const statistic = isStatisticName(field.name);
										return (
											<label
												key={field.name}
												htmlFor={`${title}-${field.name}`}
												className={
													pinned
														? "flex h-7 cursor-not-allowed items-center gap-2 rounded-md ps-7 pe-2.5"
														: "flex h-7 cursor-pointer items-center gap-2 rounded-md ps-7 pe-2.5 hover:bg-accent"
												}
											>
												<Checkbox
													id={`${title}-${field.name}`}
													aria-label={
														pinned
															? t`Show ${name} (required)`
															: t`Show ${name}`
													}
													checked={visible.has(field.name)}
													disabled={pinned}
													onCheckedChange={(checked) => show([field], checked)}
												/>
												<span className="min-w-0 flex-1 truncate">
													{statistic ? name : field.name}
												</span>
												<span className="max-w-36 shrink-0 truncate text-xs text-foreground-faint">
													{statistic ? field.unit : name}
												</span>
												{pinned && (
													<span className="shrink-0 text-xs text-muted-foreground">
														{t`Required`}
													</span>
												)}
											</label>
										);
									})}
								</fieldset>
							);
						})}
					</div>
				</ScrollArea>
				<div className="-mx-1.5 border-t px-1.5 pt-1.5">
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
				</div>
			</PopoverContent>
		</Popover>
	);
}
