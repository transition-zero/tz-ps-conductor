import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { readProblem } from "#/features/forms/problem";
import { findVersion } from "#/features/versions/version-label";
import { plural } from "#/lib/format-number";
import { Alert } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { changeDetails } from "../change-details";
import { ChangeList, ChangeRow, referrersLabel } from "../change-list";
import { entryId, type IncomingField } from "../draft/draft";
import {
	applyRecordRebase,
	type Choice,
	type Rebase,
	type RebaseItem,
	unresolved,
} from "../draft/rebase";
import type { DraftRecord } from "../draft/record";
import { readDraftRecord, writeDraftRecord } from "../draft/store";
import { readIncomingFields } from "../incoming";
import { type TypeMaps, typeNameOf } from "../type-label";
import { readRebase } from "./read-rebase";
import { RebaseFlags } from "./rebase-flags";
import { RebaseSeries } from "./rebase-series";

function summary(rebase: Rebase): string {
	const count = (outcome: RebaseItem["outcome"]) =>
		[...rebase.items, ...rebase.series].filter(
			(item) => item.outcome === outcome,
		).length;
	const uncarried = rebase.series.filter(
		(item) => item.dropped === "axis-changed",
	).length;
	const parts = [
		count("carried") > 0 &&
			`${plural(count("carried"), "change carries", "changes carry")} over`,
		count("dropped") - uncarried > 0 &&
			`${plural(count("dropped") - uncarried, "is", "are")} no longer needed`,
		uncarried > 0 &&
			`${plural(uncarried, "series edit", "series edits")} could not be carried over`,
		count("flagged") > 0 && `${plural(count("flagged"), "needs", "need")} you`,
	].filter((part): part is string => part !== false);
	const last = parts.pop();
	return parts.length === 0 ? `${last}.` : `${parts.join(", ")}, and ${last}.`;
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
		return referrersLabel(item.entry.referrers.length);
	}
	return changeDetails(item.entry);
}

export function RebaseDialog({
	project,
	network,
	framework,
	draft,
	types: { names: typeNames, tokens },
	onClose,
	onRebased,
	onDiscard,
}: {
	project: string;
	network: string;
	framework: string;
	draft: DraftRecord;
	types: TypeMaps;
	onClose: () => void;
	onRebased: () => void;
	onDiscard: () => void;
}) {
	const queryClient = useQueryClient();
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	// `draft` is the one the rebase was planned on; a newer live draft is re-planned.
	const [read, setRead] = useState<
		{ draft: DraftRecord } & (
			| { rebase: Rebase; version: NetworkVersion | undefined }
			| { error: string }
		)
	>();
	const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(
		new Map(),
	);
	const [applying, setApplying] = useState(false);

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
					setChoices(new Map());
					setRead({
						draft,
						rebase,
						version: findVersion(versions?.items, rebase.target),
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

	const ready = read !== undefined && "rebase" in read ? read : undefined;
	const rebase = ready?.rebase;
	const version =
		ready?.version === undefined || !isHistoryKept
			? "the current version"
			: `v${ready.version.version_number}`;
	const planned = read?.draft === draft;
	const left = rebase === undefined ? 0 : unresolved(rebase, choices);

	const save = async () => {
		if (ready === undefined) {
			return;
		}
		setApplying(true);
		const renamed = ready.rebase.items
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
		const current = readDraftRecord(project, network);
		if (current !== ready.draft) {
			toast.error("Your draft changed in another tab, so check it again.");
			return;
		}
		const next = applyRecordRebase(
			ready.draft,
			ready.rebase,
			choices,
			incoming,
		);
		writeDraftRecord(project, network, next);
		if (next === undefined) {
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
			<DialogContent
				className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
				showCloseButton={!applying}
			>
				<DialogHeader>
					<DialogTitle>Re-apply your changes on {version}</DialogTitle>
					<DialogDescription>
						{rebase === undefined
							? read === undefined
								? `Reading ${network} as it is now…`
								: ""
							: `${
									!isHistoryKept
										? "The current version"
										: ready?.version === undefined
											? "A newer version"
											: `${version} “${ready.version.title}”`
								} was saved after you started. ${summary(rebase)}`}
					</DialogDescription>
				</DialogHeader>
				{read !== undefined && "error" in read && (
					<Alert variant="destructive">
						<p>{read.error}</p>
					</Alert>
				)}
				{rebase !== undefined && rebase.items.length > 0 && (
					<ChangeList aria-label="Changes" className="max-h-96">
						{rebase.items.map((item) => {
							const id = entryId(item.entry);
							const choice = choices.get(id) ?? {};
							return (
								<ChangeRow
									key={id}
									entry={item.entry}
									typeNames={typeNames}
									aria-label={`${item.entry.op} ${typeNameOf(typeNames, item.entry.type)} ${item.entry.name}`}
									className={cn(
										item.outcome === "flagged" && "bg-warning-accent/10",
										item.outcome === "dropped" && "text-muted-foreground",
									)}
									badgeClassName={cn(
										"w-14 shrink-0 text-center",
										item.outcome === "dropped" && "opacity-60",
									)}
									details={note(item, version)}
								>
									<Outcome item={item} />
									{item.outcome === "flagged" && (
										<RebaseFlags
											item={item}
											choice={choice}
											version={version}
											typeNames={typeNames}
											onChoose={(next) =>
												setChoices(new Map(choices).set(id, next))
											}
										/>
									)}
								</ChangeRow>
							);
						})}
					</ChangeList>
				)}
				{rebase !== undefined && rebase.series.length > 0 && (
					<RebaseSeries
						items={rebase.series}
						choices={choices}
						version={version}
						typeNames={typeNames}
						onChoose={(id, next) => setChoices(new Map(choices).set(id, next))}
					/>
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
