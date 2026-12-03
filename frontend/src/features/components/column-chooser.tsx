import { useLingui } from "@lingui/react/macro";
import {
	type FieldDescription,
	ParameterGroup,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ComponentProps, useId, useRef, useState } from "react";
import {
	SaveViewDialog,
	type SaveViewNaming,
} from "@/features/components/save-view-dialog";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { useViewLabels } from "@/features/components/use-view-labels";
import { isStatisticName, statisticKind } from "@/features/components/utils";
import {
	ViewPicker,
	type ViewPickerProps,
} from "@/features/components/view-picker";
import { cn } from "@/lib/utils";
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
	onChange: (visible: ReadonlySet<string>) => void;
	onResetWidths: () => void;
	container?: ComponentProps<typeof PopoverContent>["container"];
	views: ViewPickerProps;
	// A toolbar that holds more and does not wrap drops the view's name and the chevron
	// below 36rem.
	crowded?: boolean;
}

const ORDER = [...Object.values(ParameterGroup), null] as const;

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
	const title = useId();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [query, setQuery] = useState("");
	const changeOpen = (next: boolean) => {
		setOpen(next);
		if (!next) setQuery("");
	};
	const [naming, setNaming] = useState<SaveViewNaming>({
		renaming: undefined,
		serial: 0,
	});
	const [dialogOpen, setDialogOpen] = useState(false);
	const { onSave, onRename, ...picker } = views;
	const name = views.matched && labelOf(views.matched[0] ?? "custom");
	const trigger = name === undefined ? t`Columns` : t`Columns: ${name}`;
	// Without `crowded` the toolbar wraps rather than shrinks, so the words go below
	// 56rem, before they would push the row onto a second line.
	const words = crowded
		? "@max-3xl/toolbar:sr-only"
		: "@max-4xl/toolbar:sr-only";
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
		<>
			<Popover open={open} onOpenChange={changeOpen}>
				<PopoverTrigger
					disabled={disabled}
					render={
						<Button
							ref={triggerRef}
							variant="ghost"
							size="default"
							aria-label={trigger}
							title={trigger}
							className="@max-sm/toolbar:px-1.5"
						/>
					}
				>
					<Columns3 />
					<span className={words}>{t`Columns`}</span>
					{name !== undefined && (
						<>
							<span className={cn("text-muted-foreground", words)}>·</span>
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
				</PopoverTrigger>
				<PopoverContent
					container={container}
					align="end"
					aria-labelledby={title}
					className="max-h-(--available-height) w-80 gap-1 rounded-2xl p-1.5"
				>
					<ViewPicker
						{...picker}
						onName={(renaming) => {
							changeOpen(false);
							setNaming(({ serial }) => ({ renaming, serial: serial + 1 }));
							setDialogOpen(true);
						}}
					/>
					<div className="-mx-1.5 my-1 border-t" />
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
														onCheckedChange={(checked) =>
															show([field], checked)
														}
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
						{views.disabledReason !== undefined && (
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
					</div>
				</PopoverContent>
			</Popover>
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
