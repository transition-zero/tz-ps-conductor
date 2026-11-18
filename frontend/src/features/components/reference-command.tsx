import { useQuery } from "@tanstack/react-query";
import type { ComponentPage } from "@tz-ps-conductor/sdk/generated/model/componentPage";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { StandardTypePage } from "@tz-ps-conductor/sdk/generated/model/standardTypePage";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useState } from "react";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import { type Draft, overlayRows } from "./draft/draft";
import { componentRowsQueryOptions } from "./rows/component-rows";
import { useDraft } from "./use-draft";

export interface NetworkScope {
	project: string;
	network: string;
	framework: string;
}

export interface ReferenceTarget {
	componentType: string;
	token: string;
}

function namesOf(
	draft: Draft | undefined,
	target: ReferenceTarget,
	saved: ComponentPage,
): string[] {
	return overlayRows(draft, target.token, target.componentType, saved.items)
		.filter((row) => row.status !== "deleted")
		.map((row) => row.body.name);
}

// Every name a reference field may take, as the draft leaves them, from each target's
// rows and, for a catalogue reference, its standard types, in `targets`' order;
// undefined until each has loaded.
export function listedNames(
	draft: Draft | undefined,
	targets: readonly ReferenceTarget[],
	rows: readonly (ComponentPage | undefined)[],
	standard: readonly (StandardTypePage | undefined)[],
): ReadonlySet<string> | undefined {
	if (rows.includes(undefined) || standard.includes(undefined)) {
		return undefined;
	}
	return new Set([
		...targets.flatMap((target, index) => {
			const page = rows[index];
			return page === undefined ? [] : namesOf(draft, target, page);
		}),
		...standard.flatMap((page) => page?.items.map((item) => item.name) ?? []),
	]);
}

function TargetNames({
	context,
	target,
	current,
	onPick,
}: {
	context: NetworkScope;
	target: ReferenceTarget;
	current: unknown;
	onPick: (name: string) => void;
}) {
	const rows = useQuery(
		componentRowsQueryOptions(context.project, context.network, target.token),
	);
	const draft = useDraft(context.project, context.network);
	if (rows.data === undefined) {
		return (
			<CommandGroup heading={target.componentType}>
				<p className="px-2 py-1.5 text-muted-foreground text-xs">
					{rows.isError ? "Names could not be loaded." : "Loading…"}
				</p>
			</CommandGroup>
		);
	}
	const names = namesOf(draft, target, rows.data).sort((a, b) =>
		a.localeCompare(b),
	);
	return (
		<CommandGroup heading={`${target.componentType} (${names.length})`}>
			{names.map((name) => (
				<CommandItem
					key={name}
					value={`${target.token}:${name}`}
					keywords={[name]}
					data-checked={current === name}
					onSelect={() => onPick(name)}
				>
					{name}
				</CommandItem>
			))}
		</CommandGroup>
	);
}

function StandardTypes({
	context,
	target,
	current,
	onPick,
}: {
	context: NetworkScope;
	target: ReferenceTarget;
	current: unknown;
	onPick: (name: string) => void;
}) {
	const standard = useQuery(
		getListFrameworkStandardTypesQueryOptions(context.framework, target.token),
	);
	const items = standard.data?.items ?? [];
	if (items.length === 0) {
		return null;
	}
	return (
		<CommandGroup heading={`Standard types (${items.length})`}>
			{items.map(({ name }) => (
				<CommandItem
					key={name}
					value={`standard:${name}`}
					keywords={[name]}
					data-checked={current === name}
					onSelect={() => onPick(name)}
				>
					{name}
				</CommandItem>
			))}
		</CommandGroup>
	);
}

// `free` offers the text searched for as a value of its own, for a reference that
// may name a component that does not exist.
export function ReferenceCommand({
	scope,
	field,
	targets,
	current,
	onPick,
	resetLabel,
	free = false,
	listed,
}: {
	scope: NetworkScope;
	field: FieldDescription;
	targets: readonly ReferenceTarget[];
	current: unknown;
	onPick: (value: string | null) => void;
	resetLabel?: string;
	free?: boolean;
	listed?: ReadonlySet<string>;
}) {
	const [search, setSearch] = useState("");
	const typed = search.trim();
	const catalogue = field.references?.also_catalogue === true;
	return (
		<Command
			className="rounded-md! p-0"
			label={`Find a name for ${field.display_name}`}
		>
			<CommandInput
				value={search}
				onValueChange={setSearch}
				placeholder={`Find ${targets.map((target) => target.componentType).join(" or ")}…`}
			/>
			<CommandList>
				<CommandEmpty>No name matches.</CommandEmpty>
				{free && typed !== "" && listed?.has(typed) !== true && (
					<CommandGroup>
						<CommandItem
							value={`free:${typed}`}
							keywords={[typed]}
							onSelect={() => onPick(typed)}
						>
							Use “{typed}”
						</CommandItem>
					</CommandGroup>
				)}
				{targets.map((target) => (
					<TargetNames
						key={target.token}
						context={scope}
						target={target}
						current={current}
						onPick={onPick}
					/>
				))}
				{catalogue &&
					targets.map((target) => (
						<StandardTypes
							key={target.token}
							context={scope}
							target={target}
							current={current}
							onPick={onPick}
						/>
					))}
				{field.required !== true && resetLabel !== undefined && (
					<>
						<CommandSeparator />
						<CommandGroup>
							<CommandItem value="reset" onSelect={() => onPick(null)}>
								{resetLabel}
							</CommandItem>
						</CommandGroup>
					</>
				)}
			</CommandList>
		</Command>
	);
}
