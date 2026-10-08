import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/projects/problem";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Input } from "#/ui/components/input";
import { changeDetails, OP_BADGE, shownValue } from "../change-details";
import type { Draft, IncomingField } from "../draft/draft";
import {
	applyRebase,
	type Choice,
	entryId,
	type Rebase,
	type RebaseItem,
	unresolved,
} from "../draft/rebase";
import { readDraft, writeDraft } from "../draft/store";
import { readIncomingFields } from "../incoming";
import { readRebase } from "./read-rebase";

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

function summary(rebase: Rebase): string {
	const count = (outcome: RebaseItem["outcome"]) =>
		rebase.items.filter((item) => item.outcome === outcome).length;
	const parts = [
		count("carried") > 0 &&
			`${plural(count("carried"), "change carries", "changes carry")} over`,
		count("dropped") > 0 &&
			`${count("dropped")} ${count("dropped") === 1 ? "is" : "are"} no longer needed`,
		count("flagged") > 0 &&
			`${count("flagged")} ${count("flagged") === 1 ? "needs" : "need"} you`,
	].filter((part): part is string => part !== false);
	const last = parts.pop();
	return parts.length === 0 ? `${last}.` : `${parts.join(", ")}, and ${last}.`;
}

function Toggle({
	pressed,
	onClick,
	children,
}: {
	pressed: boolean;
	onClick: () => void;
	children: string;
}) {
	return (
		<Button
			variant={pressed ? "secondary" : "outline"}
			size="sm"
			aria-pressed={pressed}
			className={cn(pressed && "ring-2 ring-ring")}
			onClick={onClick}
		>
			{children}
		</Button>
	);
}

function Flags({
	item,
	choice,
	version,
	typeName,
	onChoose,
}: {
	item: RebaseItem;
	choice: Choice;
	version: string;
	typeName: (type: string) => string;
	onChoose: (choice: Choice) => void;
}) {
	const [name, setName] = useState(item.taken?.suggestion ?? "");
	const drop = (
		<Toggle
			pressed={choice.drop === true}
			onClick={() => onChoose({ drop: true })}
		>
			Drop
		</Toggle>
	);
	return (
		<div className="flex basis-full flex-col gap-2 ps-16">
			{item.conflicts.map((conflict) => {
				const chosen = choice.drop
					? undefined
					: choice.fields?.[conflict.field];
				const pick = (side: "mine" | "theirs") =>
					onChoose({
						...choice,
						drop: undefined,
						fields: { ...choice.fields, [conflict.field]: side },
					});
				return (
					<div key={conflict.field} className="flex flex-col gap-1.5">
						<p className="text-muted-foreground">
							<span className="font-mono text-foreground">
								{conflict.field}
							</span>
							: {version} has{" "}
							<strong className="text-foreground">
								{shownValue(conflict.theirs)}
							</strong>{" "}
							· you set{" "}
							<strong className="text-foreground">
								{shownValue(conflict.mine)}
							</strong>{" "}
							from {shownValue(conflict.before)}
						</p>
						<div className="flex gap-2">
							<Toggle pressed={chosen === "mine"} onClick={() => pick("mine")}>
								{`Keep mine (${shownValue(conflict.mine)})`}
							</Toggle>
							<Toggle
								pressed={chosen === "theirs"}
								onClick={() => pick("theirs")}
							>
								{`Take theirs (${shownValue(conflict.theirs)})`}
							</Toggle>
						</div>
					</div>
				);
			})}
			{item.gone && (
				<div className="flex items-center gap-2">
					<p className="flex-1 text-muted-foreground">
						Deleted or renamed since you started.
					</p>
					{drop}
				</div>
			)}
			{item.taken !== undefined && (
				<div className="flex flex-col gap-1.5">
					<p className="text-muted-foreground">
						{version} already has a {typeName(item.entry.type)} named{" "}
						<span className="font-mono text-foreground">{item.taken.name}</span>
						.
					</p>
					<div className="flex items-center gap-2">
						<Input
							aria-label={`New name for ${item.taken.name}`}
							className="h-8 max-w-56 font-mono"
							value={name}
							onChange={(event) => {
								setName(event.target.value);
								if (choice.rename !== undefined) {
									onChoose({ ...choice, rename: event.target.value.trim() });
								}
							}}
						/>
						<Toggle
							pressed={choice.rename !== undefined && !choice.drop}
							onClick={() =>
								onChoose({ ...choice, drop: undefined, rename: name.trim() })
							}
						>
							Use this name
						</Toggle>
						{drop}
					</div>
				</div>
			)}
			{item.grew !== undefined && (
				<div className="flex flex-col gap-1.5">
					<p className="text-muted-foreground">
						In {version} the cascade also takes{" "}
						<span className="font-mono text-foreground">
							{item.grew.added
								.map((key) => `${typeName(key.type)} ${key.name}`)
								.join(", ")}
						</span>
						.
					</p>
					<div className="flex gap-2">
						<Toggle
							pressed={choice.keep === true && !choice.drop}
							onClick={() => onChoose({ keep: true })}
						>
							Delete them too
						</Toggle>
						{drop}
					</div>
				</div>
			)}
		</div>
	);
}

function Outcome({ item }: { item: RebaseItem }) {
	if (item.outcome === "carried") {
		return <span className="ms-auto text-success">carries over</span>;
	}
	if (item.outcome === "dropped") {
		return <span className="ms-auto text-muted-foreground">dropped</span>;
	}
	return null;
}

function note(item: RebaseItem, version: string): string {
	if (item.dropped === "already-deleted") {
		return `already deleted in ${version}`;
	}
	if (item.dropped === "already-applied") {
		return `already so in ${version}`;
	}
	if (item.entry.op === "delete" && item.entry.cascade) {
		return `and ${plural(item.entry.referrers.length, "referrer", "referrers")}`;
	}
	return changeDetails(item.entry);
}

export function RebaseDialog({
	project,
	network,
	framework,
	draft,
	typeNames,
	onClose,
	onRebased,
	onDiscard,
}: {
	project: string;
	network: string;
	framework: string;
	draft: Draft;
	// url token -> type name
	typeNames: ReadonlyMap<string, string>;
	onClose: () => void;
	onRebased: () => void;
	onDiscard: () => void;
}) {
	const queryClient = useQueryClient();
	// `draft` is the one the rebase was planned on; a newer live draft is re-planned.
	const [read, setRead] = useState<
		{ draft: Draft } & (
			| { rebase: Rebase; version: NetworkVersion | undefined }
			| { error: string }
		)
	>();
	const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(
		new Map(),
	);
	const [applying, setApplying] = useState(false);
	const typeName = (type: string) => typeNames.get(type) ?? type;

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			try {
				const rebase = await readRebase(
					queryClient,
					{ project, network },
					draft,
				);
				const versions = await queryClient
					.fetchQuery({
						...getListNetworkVersionsQueryOptions(project, network),
						staleTime: 0,
					})
					.catch(() => undefined);
				if (!cancelled) {
					setRead({
						draft,
						rebase,
						version: versions?.items.find(
							(version) => version.version_id === rebase.target,
						),
					});
				}
			} catch (error) {
				if (!cancelled) {
					setRead({
						draft,
						error:
							readProblem(error)?.detail ??
							"Could not read the current version.",
					});
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [queryClient, project, network, draft]);

	const rebase =
		read !== undefined && "rebase" in read ? read.rebase : undefined;
	const version =
		read !== undefined && "rebase" in read && read.version !== undefined
			? `v${read.version.version_number}`
			: "the current version";
	const planned = read?.draft === draft;
	const left = rebase === undefined ? 0 : unresolved(rebase, choices);

	const save = async () => {
		if (read === undefined || rebase === undefined) {
			return;
		}
		setApplying(true);
		const tokens = new Map(
			[...typeNames].map(([token, componentType]) => [componentType, token]),
		);
		const renamed = rebase.items
			.filter(
				(item) =>
					item.taken !== undefined &&
					choices.get(entryId(item.entry))?.rename !== undefined,
			)
			.map((item) => item.entry.type);
		let incoming: Map<string, IncomingField[]>;
		try {
			incoming = new Map(
				await Promise.all(
					[...new Set(renamed)].map(
						async (type): Promise<[string, IncomingField[]]> => [
							type,
							await readIncomingFields(queryClient, framework, type, tokens),
						],
					),
				),
			);
		} catch (error) {
			toast.error(
				readProblem(error)?.detail ?? "Could not re-apply your changes.",
			);
			return;
		} finally {
			setApplying(false);
		}
		if (readDraft(project, network) !== read.draft) {
			toast.error("Your draft changed in another tab, so check it again.");
			return;
		}
		const next = applyRebase(read.draft, rebase, choices, incoming);
		writeDraft(project, network, next);
		if (next.entries.length === 0) {
			toast.success("Nothing is left to save.");
			onClose();
			return;
		}
		onRebased();
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !applying) {
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-2xl" showCloseButton={!applying}>
				<DialogHeader>
					<DialogTitle>Re-apply your changes on {version}</DialogTitle>
					<DialogDescription>
						{rebase === undefined
							? read === undefined
								? `Reading ${network} as it is now…`
								: ""
							: `${
									read !== undefined && "rebase" in read && read.version
										? `${version} “${read.version.title}”`
										: "A newer version"
								} was saved after you started. ${summary(rebase)}`}
					</DialogDescription>
				</DialogHeader>
				{read !== undefined && "error" in read && (
					<p
						role="alert"
						className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
					>
						{read.error}
					</p>
				)}
				{rebase !== undefined && (
					<ul
						aria-label="Changes"
						className="max-h-96 divide-y overflow-auto rounded-md border"
					>
						{rebase.items.map((item) => {
							const id = entryId(item.entry);
							const choice = choices.get(id) ?? {};
							return (
								<li
									key={id}
									aria-label={`${item.entry.op} ${typeName(item.entry.type)} ${item.entry.name}`}
									className={cn(
										"flex flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2 text-sm",
										item.outcome === "flagged" && "bg-warning/10",
										item.outcome === "dropped" && "text-muted-foreground",
									)}
								>
									<span
										className={cn(
											"w-14 shrink-0 rounded px-1.5 py-0.5 text-center font-medium text-xs",
											OP_BADGE[item.entry.op],
											item.outcome === "dropped" && "opacity-60",
										)}
									>
										{item.entry.op}
									</span>
									<span className="shrink-0 font-mono">
										{typeName(item.entry.type)} {item.entry.name}
									</span>
									<span className="min-w-0 flex-1 truncate text-muted-foreground">
										{note(item, version)}
									</span>
									<Outcome item={item} />
									{item.outcome === "flagged" && (
										<Flags
											item={item}
											choice={choice}
											version={version}
											typeName={typeName}
											onChoose={(next) =>
												setChoices(new Map(choices).set(id, next))
											}
										/>
									)}
								</li>
							);
						})}
					</ul>
				)}
				<DialogFooter>
					<Button variant="outline" disabled={applying} onClick={onDiscard}>
						Discard draft
					</Button>
					<Button variant="outline" disabled={applying} onClick={onClose}>
						Keep editing
					</Button>
					<Button
						disabled={rebase === undefined || !planned || left > 0 || applying}
						onClick={() => void save()}
					>
						{left > 0 ? `Save version… (${left} to resolve)` : "Save version…"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
