import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useRef, useState } from "react";
import { MAX_IMPORT_BYTES } from "@/features/networks/constants";
import { NetworkDestinationFields } from "@/features/networks/network-destination-fields";
import {
	NewNetworkFieldsInfo,
	NewNetworkFieldsProblem,
} from "@/features/networks/new-network-fields";
import {
	type QueuedFile,
	useImportQueue,
} from "@/features/networks/use-import-queue";
import type { NewNetworkFieldsState } from "@/features/networks/use-new-network-fields";
import {
	fileSizeWords,
	findImportFormat,
	queueNames,
	queuePosition,
	stemOf,
} from "@/features/networks/utils";
import { frameworkToken } from "@/features/product-tips/framework-token";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { DialogFooter } from "@/ui/dialog";
import {
	CircleAlertIcon,
	FileIcon,
	InfoIcon,
	Loader2Icon,
	PlusIcon,
	XIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

export function ImportQueue({
	fields,
	onBusyChange,
	onFiles,
	onDone,
}: {
	fields: NewNetworkFieldsState;
	onBusyChange: (busy: boolean) => void;
	onFiles: (files: File[]) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { destination } = fields;
	const rows = useImportQueue((state) => state.rows);
	const sending = useImportQueue((state) => state.sending);
	const ended = useImportQueue((state) => state.ended);
	const stopping = useImportQueue((state) => state.stopping);
	const kept = useImportQueue((state) => state.kept);
	const [starting, setStarting] = useState(false);
	const [problem, setProblem] = useState<string>();
	const fileInput = useRef<HTMLInputElement>(null);

	const names = queueNames(
		rows,
		kept?.project === destination.values.project
			? [...destination.networkNames, ...kept.names]
			: destination.networkNames,
	);
	const framework = destination.values.framework;
	const format = findImportFormat(
		capabilities.data,
		framework,
		rows[0]?.file.name ?? "",
	);
	const tooBig = rows.filter((row) => row.file.size > MAX_IMPORT_BYTES);
	const busy = sending || starting;
	const ready =
		destination.ready &&
		destination.networksSettled &&
		tooBig.length === 0 &&
		!busy;
	const size = fileSizeWords(
		rows.reduce((total, row) => total + row.file.size, 0),
	);
	const at = i18n.number(queuePosition(rows));
	const total = i18n.number(rows.length);
	const sendingWords = t`Sending ${at} of ${total}`;

	const send = async () => {
		setProblem(undefined);
		setStarting(true);
		onBusyChange(true);
		try {
			const project = await destination.ensureProject(setProblem);
			if (project === undefined) return;
			if (format === undefined) {
				setProblem(t`This server does not import ${framework} files.`);
				return;
			}
			void useImportQueue.getState().send({
				project,
				framework: frameworkToken(framework),
				format: format.format,
				names: new Map(rows.map((row, i) => [row.file, names[i] ?? ""])),
				queryClient,
			});
		} finally {
			setStarting(false);
			onBusyChange(false);
		}
	};

	const tooBigNames = tooBig.map((row) => row.file.name).join(", ");
	const others = rows.length - tooBig.length;
	const shownProblem = problem ?? destination.loadProblem;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (ready) void send();
			}}
			className="grid gap-4"
		>
			{ended !== undefined && !sending && (
				<ImportQueueEnded
					stopped={ended.stopped}
					sent={ended.sent}
					notSent={rows.filter((row) => row.status === "not-sent").length}
					refused={rows.filter((row) => row.status === "refused").length}
				/>
			)}
			<div className="overflow-hidden rounded-lg border bg-background">
				<div className="flex items-center gap-3 border-b py-1 ps-3.5 pe-2 text-xs text-foreground-secondary">
					{sending ? (
						<>
							<span className="flex-1 py-1.5 font-semibold">
								{sendingWords}
							</span>
							<span className="w-32.5">{t`Becomes network`}</span>
							<span className="w-24 text-end">{t`Status`}</span>
						</>
					) : (
						<>
							<span className="flex-1 font-semibold">
								{plural(rows.length, {
									one: `# file · ${size}`,
									other: `# files · ${size}`,
								})}
							</span>
							<span className="w-37.5">{t`Becomes network`}</span>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="text-foreground-secondary"
								disabled={starting}
								onClick={() => fileInput.current?.click()}
							>
								<PlusIcon />
								{t`Add files`}
							</Button>
						</>
					)}
				</div>
				<ScrollArea className="max-h-72">
					<ul className="contain-inline-size">
						{rows.map((row, i) => (
							<ImportQueueRow
								key={`${row.file.name}-${row.file.size}-${row.file.lastModified}`}
								row={row}
								name={names[i] ?? ""}
								format={format?.title}
								sending={sending}
								locked={starting}
							/>
						))}
					</ul>
				</ScrollArea>
				<input
					ref={fileInput}
					type="file"
					accept=".nc"
					multiple
					hidden
					onChange={(event) => {
						onFiles(Array.from(event.target.files ?? []));
						event.target.value = "";
					}}
				/>
			</div>
			<NetworkDestinationFields destination={destination} disabled={busy} />
			{shownProblem !== undefined && (
				<NewNetworkFieldsProblem>{shownProblem}</NewNetworkFieldsProblem>
			)}
			{tooBig.length > 0 ? (
				<NewNetworkFieldsProblem>
					{plural(others, {
						one: `Remove ${tooBigNames} to import the other # file.`,
						other: `Remove ${tooBigNames} to import the other # files.`,
					})}
				</NewNetworkFieldsProblem>
			) : sending ? (
				<NewNetworkFieldsInfo>
					{t`Sent files are already importing; follow them in the import tray. Stop lets the file uploading finish and sends no more.`}
				</NewNetworkFieldsInfo>
			) : (
				ended === undefined && (
					<NewNetworkFieldsInfo>
						{t`Each file becomes its own network, named after the file. Framework, snapshots and time axis come from each file.`}
					</NewNetworkFieldsInfo>
				)
			)}
			<DialogFooter>
				{sending ? (
					<Button
						type="button"
						variant="outline"
						size="lg"
						disabled={stopping}
						onClick={() => useImportQueue.getState().stop()}
					>
						{stopping ? t`Stopping after this file` : t`Stop`}
					</Button>
				) : (
					<Button
						type="button"
						variant="outline"
						size="lg"
						disabled={starting}
						onClick={onDone}
					>
						{ended === undefined ? t`Cancel` : t`Close`}
					</Button>
				)}
				{sending ? (
					<Button type="button" size="lg" disabled>
						<Loader2Icon className="animate-spin" />
						{sendingWords}
					</Button>
				) : (
					<Button type="submit" size="lg" disabled={!ready}>
						{plural(rows.length, {
							one: "Import # network",
							other: "Import # networks",
						})}
					</Button>
				)}
			</DialogFooter>
		</form>
	);
}

function ImportQueueEnded({
	stopped,
	sent,
	notSent,
	refused,
}: {
	stopped: boolean;
	sent: number;
	notSent: number;
	refused: number;
}) {
	const { t } = useLingui();
	const importing =
		sent === 0
			? ""
			: plural(sent, {
					one: "# file is importing in the tray.",
					other: "# files are importing in the tray.",
				});
	const notSentWords =
		notSent === 0
			? ""
			: plural(notSent, {
					one: "The # below was not sent.",
					other: "The # below were not sent.",
				});
	const refusedWords = plural(refused, {
		one: "The server did not take the # below. Import sends it again.",
		other: "The server did not take the # below. Import sends them again.",
	});
	return (
		<>
			{stopped && (
				<p
					role="status"
					className="flex items-start gap-2.5 rounded-sm border border-border-strong bg-muted px-3 py-2.5"
				>
					<InfoIcon className="mt-0.5 size-4 shrink-0" />
					<span>
						{[t`Stopped.`, importing, notSentWords].filter(Boolean).join(" ")}
					</span>
				</p>
			)}
			{refused > 0 && (
				<p
					role="alert"
					className="flex items-start gap-2.5 rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-destructive"
				>
					<CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
					<span>
						{[stopped ? "" : importing, refusedWords].filter(Boolean).join(" ")}
					</span>
				</p>
			)}
		</>
	);
}

function ImportQueueRow({
	row,
	name,
	format,
	sending,
	locked,
}: {
	row: QueuedFile;
	name: string;
	format?: string;
	sending: boolean;
	locked: boolean;
}) {
	const { t } = useLingui();
	const { file, status } = row;
	const fileName = file.name;
	const size = fileSizeWords(file.size);
	const tooBig = file.size > MAX_IMPORT_BYTES;
	const bad = tooBig || status === "refused";
	const stem = stemOf(file);
	const meta = tooBig
		? t`${size} · Over 1 GiB, the most the server takes`
		: status === "refused"
			? (row.reason ?? "")
			: status === "not-sent"
				? t`${size} · Not sent`
				: format
					? `${size} · ${format}`
					: size;
	return (
		<li
			aria-label={fileName}
			className={cn(
				"flex items-center gap-3 border-b py-2 ps-3.5 pe-2 last:border-b-0",
				bad && "bg-destructive/5",
			)}
		>
			<span
				className={cn(
					"flex size-8 shrink-0 items-center justify-center rounded-md",
					bad
						? "bg-destructive/10 text-destructive"
						: "bg-primary/10 text-primary",
				)}
			>
				<FileIcon className="size-4" />
			</span>
			<span className="min-w-0 flex-1">
				<span className="block truncate font-semibold">{fileName}</span>
				<span
					className={cn(
						"block text-xs",
						bad ? "font-medium text-destructive" : "text-foreground-secondary",
					)}
				>
					{meta}
				</span>
			</span>
			<span className={cn("shrink-0", sending ? "w-32.5" : "w-37.5")}>
				<span
					className={cn(
						"block truncate",
						tooBig && "text-foreground-secondary line-through",
						!sending && name !== stem && "font-semibold",
					)}
				>
					{name}
				</span>
				{!sending && name !== stem && (
					<span className="block truncate text-xs text-foreground-secondary">
						{t`${stem} is taken`}
					</span>
				)}
			</span>
			{sending ? (
				<span
					className={cn(
						"w-24 shrink-0 text-end",
						status === "uploading" && "font-medium",
						status === "waiting" && "text-foreground-secondary",
					)}
				>
					{status === "sent"
						? t`Sent`
						: status === "uploading"
							? t`Uploading`
							: status === "refused"
								? t`Refused`
								: t`Waiting`}
				</span>
			) : (
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label={t`Remove ${fileName}`}
					className="text-muted-foreground"
					disabled={locked}
					onClick={() => useImportQueue.getState().remove(file)}
				>
					<XIcon className="size-3.5" />
				</Button>
			)}
		</li>
	);
}
