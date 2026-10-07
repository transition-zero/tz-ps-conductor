import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import { problemSlug, readProblem } from "#/features/projects/problem";
import {
	editComponents,
	getListComponentsQueryKey,
	useEditComponents,
} from "#/sdk/generated/components/components";
import type { RemovedComponent } from "#/sdk/generated/model/removedComponent";
import type { WriteWarning } from "#/sdk/generated/model/writeWarning";
import {
	getGetNetworkQueryKey,
	getGetNetworkSeriesIndexQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "#/sdk/generated/registry/registry";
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
import { Label } from "#/ui/components/label";
import { Textarea } from "#/ui/components/textarea";
import { type BatchRefusal, mapBatchProblem } from "../draft/batch-problem";
import {
	type Draft,
	type DraftEntry,
	type EntryKey,
	findEntry,
	type IncomingField,
	revertEntry,
	toBatch,
} from "../draft/draft";
import { updateDraft, writeDraft } from "../draft/store";
import { useComponentsEditor } from "../editor-context";
import { suggestTitle } from "./suggest-title";

const NUMBER = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });

function shown(value: unknown): string {
	if (value === null || value === undefined) {
		return "default";
	}
	if (typeof value === "number") {
		return NUMBER.format(value);
	}
	return typeof value === "object" ? "curve" : String(value);
}

function details(entry: DraftEntry): string {
	switch (entry.op) {
		case "create":
			return `${Object.keys(entry.body).length} fields set`;
		case "delete":
			return "";
		case "update": {
			const fields = Object.entries(entry.patch)
				.filter(([field]) => field !== "name")
				.map(
					([field, value]) =>
						`${field} ${shown(entry.before[field])} → ${shown(value)}`,
				);
			const renamed =
				typeof entry.patch.name === "string"
					? [`renamed ${entry.name} → ${entry.patch.name} · references follow`]
					: [];
			return [...renamed, ...fields].join(" · ");
		}
	}
}

const OP_BADGE = {
	create: "bg-success/15 text-success",
	update: "bg-warning/20 text-warning",
	delete: "bg-destructive/15 text-destructive",
} as const;

type Outcome =
	| {
			kind: "refused";
			draft: Draft;
			refusals: BatchRefusal[];
			form?: string;
			title?: string;
	  }
	| { kind: "stale"; draft: Draft }
	| { kind: "failed"; draft: Draft; message: string; title?: string };

function Banner({ children }: { children: ReactNode }) {
	return (
		<div
			role="alert"
			className="flex flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
		>
			{children}
		</div>
	);
}

export function SaveVersionDialog({
	project,
	network,
	framework,
	draft,
	componentTypes,
	onClose,
	onRefused,
	onGoTo,
}: {
	project: string;
	network: string;
	framework: string;
	draft: Draft;
	// url token -> the type's singular name
	componentTypes: ReadonlyMap<string, string>;
	onClose: () => void;
	onRefused: (refusals: BatchRefusal[]) => void;
	onGoTo: (refusal: BatchRefusal) => void;
}) {
	const queryClient = useQueryClient();
	const { clearRefusal } = useComponentsEditor();
	const [title, setTitle] = useState(() => suggestTitle(draft, componentTypes));
	const [description, setDescription] = useState("");
	const [outcome, setOutcome] = useState<Outcome>();
	const [settling, setSettling] = useState(false);
	// isPending reaches React a tick after mutateAsync, so a second click can land first.
	const sending = useRef(false);
	const [expanded, setExpanded] = useState<string>();
	const save = useEditComponents({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				editComponents(project, name, data, {
					headers: { "If-Match": `"${draft.baseVersion}"` },
				}),
		},
	});
	const busy = save.isPending || settling;
	const { sources } = toBatch(draft, title, description);
	const refusals = outcome?.kind === "refused" ? outcome.refusals : [];
	const titleProblem = outcome?.kind === "stale" ? undefined : outcome?.title;
	const unchangedSinceRefusal =
		outcome !== undefined &&
		outcome.kind !== "failed" &&
		outcome.draft === draft;
	const typeName = (type: string) => componentTypes.get(type) ?? type;
	const tokens = new Map(
		[...componentTypes].map(([token, componentType]) => [componentType, token]),
	);

	const submit = async () => {
		if (sending.current) {
			return;
		}
		sending.current = true;
		try {
			await send();
		} finally {
			sending.current = false;
		}
	};

	const send = async () => {
		const { batch, sources: sent } = toBatch(draft, title.trim(), description);
		let written: Awaited<ReturnType<typeof editComponents>>;
		try {
			written = await save.mutateAsync({ project, name: network, data: batch });
		} catch (error) {
			const problem = readProblem(error);
			if (problem === undefined) {
				setOutcome({
					kind: "failed",
					draft,
					message: "Could not save the version. Try again.",
				});
				return;
			}
			const slug = problemSlug(problem);
			if (slug === "precondition-failed" || slug === "version-conflict") {
				setOutcome({ kind: "stale", draft });
				return;
			}
			const mapped = mapBatchProblem(problem, sent, draft, tokens);
			if (mapped.refusals.length === 0) {
				setOutcome({
					kind: "failed",
					draft,
					message: mapped.form ?? problem.detail,
					title: mapped.title,
				});
				return;
			}
			onRefused(mapped.refusals);
			setOutcome({
				kind: "refused",
				draft,
				refusals: mapped.refusals,
				form: mapped.form,
				title: mapped.title,
			});
			return;
		}
		setSettling(true);
		// Every type, not just those sent: a rename rewrites the saved references to it
		// in other types, and a cascade removes their components.
		await Promise.all(
			[
				getGetNetworkQueryKey(project, network),
				getListNetworkVersionsQueryKey(project, network),
				getListNetworksQueryKey(project),
				getGetNetworkSeriesIndexQueryKey(project, network),
				...[...componentTypes.keys()].map((type) =>
					getListComponentsQueryKey(project, network, type),
				),
			].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
		);
		writeDraft(project, network, undefined);
		const number = await queryClient
			.fetchQuery(getListNetworkVersionsQueryOptions(project, network))
			.then(
				(versions) =>
					versions.items.find(
						(version) => version.version_id === written.version_id,
					)?.version_number,
				() => undefined,
			);
		toastSaved(
			number,
			written.warnings,
			removedDifference(draft, written.removed, typeName),
		);
		setSettling(false);
		onClose();
	};

	const revert = async (key: EntryKey) => {
		const entry = findEntry(draft, key);
		const renamed = entry?.op === "update" && "name" in entry.patch;
		let incoming: IncomingField[] = [];
		try {
			incoming = renamed ? await incomingOf(key.type) : [];
		} catch (error) {
			toast.error(
				readProblem(error)?.detail ?? "Could not read what refers to it.",
			);
			return;
		}
		clearRefusal(key.type, key.name);
		updateDraft(project, network, draft.baseVersion, (current) =>
			revertEntry(current, key, incoming),
		);
	};

	const incomingOf = async (type: string): Promise<IncomingField[]> => {
		const description = await queryClient.fetchQuery(
			getGetFrameworkComponentTypeQueryOptions(framework, type),
		);
		return description.referenced_by.flatMap((reference) => {
			const holder = tokens.get(reference.component_type);
			return holder === undefined
				? []
				: [
						{
							type: holder,
							field: reference.field,
							portFamily: reference.port_family,
						},
					];
		});
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) {
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-xl" showCloseButton={!busy}>
				<DialogHeader>
					<DialogTitle>Save a new version</DialogTitle>
					<DialogDescription>
						{outcome === undefined
							? `${draft.entries.length === 1 ? "One change becomes" : `${draft.entries.length} changes become`} one version of ${network}.`
							: "Nothing was saved. Your draft is kept."}
					</DialogDescription>
				</DialogHeader>
				{outcome?.kind === "stale" && (
					<Banner>
						<p>
							{network} has a newer version than the one this draft started
							from. Save is refused until the draft is brought up to date.
						</p>
					</Banner>
				)}
				{outcome?.kind === "failed" && (
					<Banner>
						<p>{outcome.message}</p>
					</Banner>
				)}
				{outcome?.kind === "refused" && (
					<Banner>
						{outcome.refusals.map((refusal) => (
							<div key={`${refusal.location}-${refusal.message}`}>
								<p className="font-medium text-destructive">
									{/^operations\[\d+\]/.exec(refusal.location)?.[0] ??
										refusal.location}{" "}
									· {typeName(refusal.entry.type)} {refusal.entry.name}
								</p>
								<p className="font-mono text-xs">
									{refusal.field === undefined
										? refusal.message
										: `${refusal.field}: ${refusal.message}`}
								</p>
							</div>
						))}
						{outcome.form !== undefined && <p>{outcome.form}</p>}
					</Banner>
				)}
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="version-title">Title</Label>
					<Input
						id="version-title"
						value={title}
						disabled={busy}
						aria-invalid={titleProblem !== undefined}
						onChange={(event) => setTitle(event.target.value)}
					/>
					<p className="text-muted-foreground text-xs">
						{titleProblem ??
							"Suggested from your changes; overwrite it to say why."}
					</p>
				</div>
				<div className="flex flex-col gap-1.5">
					<div className="flex items-baseline justify-between">
						<Label htmlFor="version-description">Description</Label>
						<span className="text-muted-foreground text-xs">optional</span>
					</div>
					<Textarea
						id="version-description"
						value={description}
						disabled={busy}
						placeholder="What changed and why"
						onChange={(event) => setDescription(event.target.value)}
					/>
				</div>
				<section aria-label="Changes" className="flex flex-col gap-1.5">
					<h3 className="text-muted-foreground text-xs uppercase tracking-wide">
						Changes
					</h3>
					<ul className="max-h-64 divide-y overflow-auto rounded-md border">
						{sources.map((key) => {
							const entry = findEntry(draft, key);
							if (entry === undefined) {
								return null;
							}
							const id = `${key.type}/${key.name}`;
							const refused = refusals.filter(
								(refusal) =>
									refusal.entry.type === key.type &&
									refusal.entry.name === key.name,
							);
							return (
								<li
									key={`${key.type}/${key.name}`}
									className={cn(
										"flex flex-wrap items-center gap-2 px-3 py-2 text-sm",
										refused.length > 0 && "bg-destructive/10",
									)}
								>
									<span
										className={cn(
											"rounded px-1.5 py-0.5 font-medium text-xs",
											OP_BADGE[entry.op],
										)}
									>
										{entry.op}
									</span>
									<span className="shrink-0 font-mono">
										{typeName(key.type)} {key.name}
									</span>
									<span className="min-w-0 flex-1 truncate text-muted-foreground">
										{refused.length > 0 ? (
											<span className="text-destructive">
												{refused
													.map((refusal) => refusal.field ?? "change")
													.join(", ")}{" "}
												— refused
											</span>
										) : entry.op === "delete" && entry.cascade ? (
											<button
												type="button"
												aria-expanded={expanded === id}
												className="underline decoration-dotted underline-offset-2 hover:text-foreground"
												onClick={() =>
													setExpanded(expanded === id ? undefined : id)
												}
											>
												and {entry.referrers.length}{" "}
												{entry.referrers.length === 1
													? "referrer"
													: "referrers"}
											</button>
										) : (
											details(entry)
										)}
									</span>
									{refused[0] !== undefined && (
										<Button
											variant="link"
											size="sm"
											className="h-auto p-0 dark:text-foreground"
											onClick={() =>
												refused[0] !== undefined && onGoTo(refused[0])
											}
										>
											Go to cell
										</Button>
									)}
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={`Revert ${typeName(key.type)} ${key.name}`}
										title="Revert"
										disabled={busy}
										onClick={() => void revert(key)}
									>
										<ArrowCounterClockwiseIcon />
									</Button>
									{entry.op === "delete" && expanded === id && (
										<ul
											aria-label={`Referrers of ${typeName(key.type)} ${key.name}`}
											className="basis-full ps-14 font-mono text-muted-foreground text-xs"
										>
											{entry.referrers.map((referrer) => (
												<li key={`${referrer.type}/${referrer.name}`}>
													{typeName(referrer.type)} {referrer.name}
												</li>
											))}
										</ul>
									)}
								</li>
							);
						})}
					</ul>
				</section>
				<DialogFooter>
					<Button variant="outline" disabled={busy} onClick={onClose}>
						Keep editing
					</Button>
					<Button
						disabled={busy || title.trim() === "" || unchangedSinceRefusal}
						onClick={() => void submit()}
					>
						Save version
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// What the save removed against what the draft's previews listed: a cascade the
// draft changed after its preview can take more or fewer.
function removedDifference(
	draft: Draft,
	removed: readonly RemovedComponent[],
	typeName: (type: string) => string,
): string[] {
	const id = ({ type, name }: EntryKey) => `${type}/${name}`;
	const previewed = draft.entries.flatMap((entry) =>
		entry.op !== "delete"
			? []
			: [entry, ...(entry.cascade ? entry.referrers : [])],
	);
	const previewedIds = new Set(previewed.map(id));
	const removedIds = new Set(removed.map(id));
	const label = (components: readonly EntryKey[]) =>
		components.map(({ type, name }) => `${typeName(type)} ${name}`).join(", ");
	const extra = removed.filter((component) => !previewedIds.has(id(component)));
	const missing = previewed.filter(
		(component) => !removedIds.has(id(component)),
	);
	return [
		...(extra.length > 0 ? [`Also removed: ${label(extra)}.`] : []),
		...(missing.length > 0 ? [`Not removed: ${label(missing)}.`] : []),
	];
}

function toastSaved(
	versionNumber: number | undefined,
	warnings: readonly WriteWarning[],
	removed: readonly string[],
) {
	const saved =
		versionNumber === undefined
			? "Saved a new version"
			: `Saved v${versionNumber}`;
	if (warnings.length === 0 && removed.length === 0) {
		toast.success(`${saved}.`);
		return;
	}
	toast.success(
		warnings.length === 0
			? `${saved}.`
			: `${saved} · ${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"}.`,
		{
			duration: 15_000,
			description: (
				<div className="flex flex-col gap-1">
					{removed.map((line) => (
						<p key={line}>{line}</p>
					))}
					{warnings.length > 0 && (
						<ul className="list-disc ps-4">
							{warnings.map((warning) => (
								<li key={`${warning.location}-${warning.message}`}>
									{warning.location}: {warning.message}
								</li>
							))}
						</ul>
					)}
				</div>
			),
		},
	);
}
