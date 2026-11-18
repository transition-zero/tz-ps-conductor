import { ColumnsIcon } from "@phosphor-icons/react";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model/parameterGroup";
import { useMemo, useState } from "react";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import { Input } from "#/ui/components/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { isStatisticName } from "./statistic-columns";

const storageKey = (framework: string, type: string) =>
	`conductor.columns.${framework}/${type}`;

function readStored(key: string): Set<string> | undefined {
	try {
		const stored = localStorage.getItem(key);
		if (stored === null) {
			return undefined;
		}
		const parsed: unknown = JSON.parse(stored);
		return Array.isArray(parsed)
			? new Set(parsed.filter((item) => typeof item === "string"))
			: undefined;
	} catch {
		return undefined;
	}
}

// The solved grid once kept its own choice under this suffix. Its outputs join the
// type's one choice, and its inputs only where the type had no choice of its own.
const LEGACY_SUFFIX = "#solved";

function readChoice(
	key: string,
	outputs: ReadonlySet<string>,
): { visible: Set<string> | undefined; waiting: boolean } {
	const current = readStored(key);
	const solved = readStored(key + LEGACY_SUFFIX);
	if (solved === undefined) {
		return { visible: current, waiting: false };
	}
	// With no outputs known, merging would drop the solved choice and delete its key.
	if (current !== undefined && outputs.size === 0) {
		return { visible: current, waiting: true };
	}
	const merged =
		current === undefined
			? solved
			: new Set([
					...current,
					...[...solved].filter((name) => outputs.has(name)),
				]);
	writeChoice(key, merged);
	try {
		localStorage.removeItem(key + LEGACY_SUFFIX);
	} catch {
		// Blocked storage keeps the old key; it is read again next time.
	}
	return { visible: merged, waiting: false };
}

function writeChoice(key: string, visible: ReadonlySet<string> | undefined) {
	try {
		if (visible === undefined) {
			localStorage.removeItem(key);
		} else {
			localStorage.setItem(key, JSON.stringify([...visible]));
		}
	} catch {
		// Storage can be full or blocked; the choice then lasts only while this grid
		// shows this type.
	}
}

export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: ReadonlySet<string>,
) {
	const key = storageKey(framework, type);
	const [chosen, setChosen] = useState(() => ({
		key,
		...readChoice(key, outputs),
	}));
	let current = chosen.visible;
	if (chosen.key !== key || (chosen.waiting && outputs.size > 0)) {
		const read = readChoice(key, outputs);
		current = read.visible;
		setChosen({ key, ...read });
	}
	const choose = (visible: ReadonlySet<string> | undefined) => {
		writeChoice(key, visible);
		setChosen({
			key,
			visible: visible === undefined ? undefined : new Set(visible),
			waiting: false,
		});
	};
	const shown = current ?? defaults;
	const withPinned = useMemo(
		() => new Set([...shown, ...pinned]),
		[shown, pinned],
	);
	return [withPinned, choose] as const;
}

const GROUP_LABELS: Record<ParameterGroup, string> = {
	basics: "Basics",
	electrical: "Electrical",
	capacity: "Capacity",
	costs: "Costs",
	operation: "Operation",
	storage: "Storage",
	unit_commitment: "Unit commitment",
	maintenance: "Maintenance",
	emissions: "Emissions",
	constraint: "Constraint",
	model_settings: "Model settings",
	time: "Time",
	spores: "SPORES",
	results: "Results",
};

const OTHER = "Other";

// Groups in the contract's column order, each field keeping its place in `fields`;
// a field with no group goes last.
function sections(fields: readonly FieldDescription[]) {
	const order = [...Object.values(ParameterGroup), null] as const;
	const attributes = order.flatMap((group) => {
		const members = fields.filter(
			(field) => !isStatisticName(field.name) && field.group === group,
		);
		return members.length === 0
			? []
			: [
					{
						label: group === null ? OTHER : GROUP_LABELS[group],
						fields: members,
					},
				];
	});
	const statistics = fields.filter((field) => isStatisticName(field.name));
	return statistics.length === 0
		? attributes
		: [...attributes, { label: "Statistics", fields: statistics }];
}

export const isRequired = (field: FieldDescription) => field.required === true;

export const requiredNames = (fields: readonly FieldDescription[]) =>
	new Set(fields.filter(isRequired).map((field) => field.name));

export const outputNames = (fields: readonly FieldDescription[]) =>
	new Set(fields.filter((field) => field.is_output).map((field) => field.name));

export function ColumnChooser({
	fields,
	visible,
	onChange,
	onResetWidths,
}: {
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	onChange: (visible: ReadonlySet<string> | undefined) => void;
	onResetWidths?: () => void;
}) {
	const [query, setQuery] = useState("");
	const shown = fields.filter((field) => visible.has(field.name)).length;
	const needle = query.trim().toLowerCase();
	const listed = useMemo(
		() =>
			sections(
				fields.filter(
					(field) =>
						needle === "" ||
						field.display_name.toLowerCase().includes(needle) ||
						field.name.toLowerCase().includes(needle),
				),
			),
		[fields, needle],
	);

	const setShown = (changed: readonly FieldDescription[], show: boolean) => {
		const next = new Set(visible);
		for (const field of changed) {
			if (show) {
				next.add(field.name);
			} else {
				next.delete(field.name);
			}
		}
		onChange(next);
	};

	return (
		<Popover onOpenChange={(open) => !open && setQuery("")}>
			<PopoverTrigger render={<Button variant="outline" size="sm" />}>
				<ColumnsIcon data-icon="inline-start" />
				Columns {shown + 1} / {fields.length + 1}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label="Columns"
				className="w-80 gap-1.5 p-2"
			>
				<Input
					type="search"
					autoFocus
					aria-label="Search columns"
					placeholder="Search columns"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
				/>
				<div className="flex max-h-96 flex-col overflow-y-auto">
					{listed.length === 0 && (
						<p className="px-2 py-3 text-muted-foreground">
							No column matches “{query.trim()}”.
						</p>
					)}
					{listed.map((section, index) => {
						const count = section.fields.filter((field) =>
							visible.has(field.name),
						).length;
						const all = count === section.fields.length;
						return (
							<fieldset
								key={section.label}
								aria-label={section.label}
								className={`min-w-0 ${index > 0 ? "border-t py-1" : "pb-1"}`}
							>
								<label
									htmlFor={`all-${section.label}`}
									className="flex h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 hover:bg-muted"
								>
									<Checkbox
										id={`all-${section.label}`}
										aria-label={`Show all ${section.label} columns`}
										checked={all}
										indeterminate={!all && count > 0}
										onCheckedChange={(checked) =>
											setShown(section.fields, checked)
										}
									/>
									<span className="flex-1 font-medium">{section.label}</span>
									<span className="text-muted-foreground text-xs tabular-nums">
										{count} of {section.fields.length}
									</span>
								</label>
								{section.fields.map((field) => {
									const pinned = isRequired(field);
									return (
										<label
											key={field.name}
											htmlFor={`show-${field.name}`}
											className={`flex h-8 items-center gap-2.5 rounded-md pr-2 pl-7 ${pinned ? "cursor-not-allowed" : "cursor-pointer hover:bg-muted"}`}
										>
											<Checkbox
												id={`show-${field.name}`}
												aria-label={`Show ${field.display_name}${pinned ? " (required)" : ""}`}
												checked={visible.has(field.name)}
												disabled={pinned}
												onCheckedChange={(checked) =>
													setShown([field], checked)
												}
											/>
											<span className="min-w-0 flex-1 truncate">
												{field.display_name}
											</span>
											<span className="max-w-28 shrink-0 truncate text-muted-foreground text-xs">
												{pinned
													? "Required"
													: isStatisticName(field.name)
														? field.unit
														: field.name}
											</span>
										</label>
									);
								})}
							</fieldset>
						);
					})}
				</div>
				<div className="flex flex-col border-t pt-1.5">
					<div className="flex flex-wrap gap-1">
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								onChange(
									new Set(
										fields
											.filter(
												(field) =>
													isRequired(field) || field.default_rank !== null,
											)
											.map((field) => field.name),
									),
								)
							}
						>
							Essentials
						</Button>
						<Button
							variant="ghost"
							size="sm"
							onClick={() =>
								onChange(new Set(fields.map((field) => field.name)))
							}
						>
							All
						</Button>
						{fields.some((field) => field.is_output) && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() =>
									onChange(
										new Set(
											fields
												.filter((field) => isRequired(field) || field.is_output)
												.map((field) => field.name),
										),
									)
								}
							>
								Outputs only
							</Button>
						)}
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onChange(undefined)}
						>
							Default columns
						</Button>
					</div>
					{onResetWidths !== undefined && (
						<Button
							variant="ghost"
							size="sm"
							className="justify-start"
							onClick={onResetWidths}
						>
							Reset column widths
						</Button>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
