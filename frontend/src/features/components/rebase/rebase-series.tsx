import { cn } from "cn";
import { plural } from "#/lib/format-number";
import { ChangeList } from "../change-list";
import {
	type Choice,
	type Choices,
	type SeriesItem,
	seriesDropped,
	seriesId,
} from "../draft/rebase";
import { type TypeNames, typeNameOf } from "../type-label";
import { Toggle } from "./rebase-flags";

function edited({ cells, whole }: SeriesItem): string {
	const typed = `${plural(cells, "cell")} edited`;
	if (!whole) {
		return typed;
	}
	return cells === 0 ? "whole series" : `whole series, ${typed}`;
}

function note(item: SeriesItem, version: string): string | undefined {
	if (item.dropped === "axis-changed") {
		return `the time axis changed in ${version}`;
	}
	if (item.dropped === "already-deleted") {
		return `already deleted in ${version}`;
	}
	return undefined;
}

function Flags({
	item,
	choice,
	version,
	onChoose,
}: {
	item: SeriesItem;
	choice: Choice;
	version: string;
	onChoose: (choice: Choice) => void;
}) {
	const drop = (
		<Toggle
			pressed={choice.drop === true}
			onClick={() => onChoose({ drop: true })}
		>
			Drop
		</Toggle>
	);
	if (item.gone) {
		return (
			<div className="flex basis-full items-center gap-2">
				<p className="flex-1 text-muted-foreground">
					Deleted or renamed since you started.
				</p>
				{drop}
			</div>
		);
	}
	return (
		<div className="flex basis-full flex-col gap-1.5">
			<p className="text-muted-foreground">
				{item.changed === "differs" ? "Changed" : "May have changed"} in{" "}
				{version} since you started.
			</p>
			<div className="flex gap-2">
				<Toggle
					pressed={choice.side === "mine"}
					onClick={() => onChoose({ side: "mine" })}
				>
					Keep my edits
				</Toggle>
				<Toggle
					pressed={choice.side === "theirs"}
					onClick={() => onChoose({ side: "theirs" })}
				>
					Take theirs
				</Toggle>
			</div>
		</div>
	);
}

export function RebaseSeries({
	items,
	choices,
	version,
	typeNames,
	onChoose,
}: {
	items: readonly SeriesItem[];
	choices: Choices;
	version: string;
	typeNames: TypeNames;
	onChoose: (id: string, choice: Choice) => void;
}) {
	return (
		<ChangeList aria-label="Series" className="max-h-64">
			{items.map((item) => {
				const id = seriesId(item.key);
				const { type, attribute, component } = item.key;
				const label = `${typeNameOf(typeNames, type)} ${component} ${attribute}`;
				const dropped = seriesDropped(item, choices);
				const withCreate =
					item.outcome === "carried" && dropped && item.create !== undefined;
				const details = note(item, version);
				return (
					<li
						key={id}
						aria-label={label}
						className={cn(
							"flex flex-wrap items-center gap-2 px-3 py-2 text-sm",
							item.outcome === "flagged" && "bg-warning-accent/10",
							(item.outcome === "dropped" || withCreate) &&
								"text-muted-foreground",
						)}
					>
						<span className="shrink-0 font-mono">{label}</span>
						<span className="min-w-0 flex-1 break-words text-muted-foreground">
							{edited(item)}
							{details === undefined ? "" : ` · ${details}`}
						</span>
						{withCreate ? (
							<span className="ms-auto">dropped with its component</span>
						) : item.outcome === "carried" ? (
							<span className="ms-auto text-success">carries over</span>
						) : item.outcome === "dropped" ? (
							<span className="ms-auto">dropped</span>
						) : (
							<Flags
								item={item}
								choice={choices.get(id) ?? {}}
								version={version}
								onChoose={(choice) => onChoose(id, choice)}
							/>
						)}
					</li>
				);
			})}
		</ChangeList>
	);
}
