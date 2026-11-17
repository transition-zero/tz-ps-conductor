import {
	FileIcon,
	FolderOpenIcon,
	SpinnerIcon,
	WarningIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NetworkFileFormat } from "@tz-ps-composer/sdk/generated/model/networkFileFormat";
import { getListNetworksQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import {
	importableOf,
	networkFileFormatsQueryOptions,
} from "#/features/capabilities/capabilities";
import { FieldControl } from "#/features/forms/field-message";
import { nameInUse, nameRefusal } from "#/features/forms/names";
import { projectLabel } from "#/features/projects/reserved-project";
import {
	type CollectedFiles,
	type CollectProgress,
	collectFiles,
	countLeftOut,
	type FileSource,
	type LeftOutFile,
} from "#/lib/collect-files";
import { plural } from "#/lib/format-number";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { CheckTree } from "#/ui/components/check-tree";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { type FileDrop, useFileDrop } from "#/ui/hooks/use-file-drop";
import { formatSize } from "#/ui/lib/format-size";
import { startFolderImport } from "./folder-imports";
import {
	addToFolder,
	type FolderFile,
	type FolderList,
	readFolder,
	shownLeftOut,
} from "./folder-read";
import { FormatSelect, FormatsNotRead } from "./format-select";
import {
	chooseFolderToImport,
	closeImportNetworks,
	openImportNetworks,
	registerFolderPicker,
	useImportNetworksOpening,
} from "./import-networks-opener";
import { ProgressList } from "./import-progress-list";
import {
	CANNOT_IMPORT,
	extensionWords,
	fileExtensions,
	formatsOf,
	preselectFormat,
} from "./network-import";

// The one host of the Import networks dialog, with the folder input that
// `chooseFolderToImport` opens.
export function ImportNetworksHost() {
	const opening = useImportNetworksOpening();
	const input = useRef<HTMLInputElement | null>(null);
	const choosingFor = useRef<string | undefined>(undefined);
	// Only the review list takes a drop.
	const receive = useRef<((drop: FileDrop) => void) | undefined>(undefined);
	const drop = useFileDrop((dropped) => receive.current?.(dropped));

	useEffect(
		() =>
			registerFolderPicker((project) => {
				choosingFor.current = project;
				input.current?.click();
			}),
		[],
	);

	return (
		<>
			<input
				ref={(node) => {
					input.current = node;
					// Not in React's input props; a chosen folder's files come with their paths.
					node?.setAttribute("webkitdirectory", "");
				}}
				type="file"
				multiple
				hidden
				aria-label="Folder to import"
				onChange={(event) => {
					const project = choosingFor.current;
					const files = Array.from(event.target.files ?? []);
					event.target.value = "";
					if (project !== undefined) {
						openImportNetworks(project, { kind: "chosen", files });
					}
				}}
			/>
			<Dialog
				open={opening !== undefined}
				onOpenChange={(next) => {
					if (!next) {
						closeImportNetworks();
					}
				}}
			>
				<DialogContent className="sm:max-w-3xl" {...drop.targetProps}>
					{opening !== undefined &&
						("run" in opening ? (
							<ProgressList key={opening.key} id={opening.run} />
						) : (
							<ImportNetworks
								key={opening.key}
								project={opening.project}
								source={opening.source}
								receive={receive}
							/>
						))}
				</DialogContent>
			</Dialog>
		</>
	);
}

function rootOf(source: FileSource): string | undefined {
	if (source.kind === "chosen") {
		return source.files[0]?.webkitRelativePath.split("/")[0] || undefined;
	}
	const [only] = source.entries;
	return source.entries.length === 1 && only?.isDirectory
		? only.name
		: undefined;
}

type Receiver = RefObject<((drop: FileDrop) => void) | undefined>;

interface ImportProps {
	project: string;
	source: FileSource;
	receive: Receiver;
}

function ImportNetworks(props: ImportProps) {
	const formats = useQuery(networkFileFormatsQueryOptions());
	// A folder import collects by file extension, so it only ever offers the importable
	// formats; a format the server cannot import must not draw a file in. The array must
	// keep its identity between renders: ImportFiles reads the whole folder again when it
	// changes, and a drag over the dialog renders the host again.
	const importable = useMemo(
		() => importableOf(formats.data ?? []),
		[formats.data],
	);
	if (formats.data === undefined && formats.isError) {
		return (
			<CannotReadFormats
				project={props.project}
				isRetrying={formats.isFetching}
				onRetry={() => void formats.refetch()}
			/>
		);
	}
	if (formats.data === undefined) {
		return (
			<Reading
				project={props.project}
				root={rootOf(props.source)}
				progress={undefined}
				formats={[]}
			/>
		);
	}
	if (importable.length === 0) {
		return <CannotImport project={props.project} />;
	}
	return <ImportFiles {...props} formats={importable} />;
}

function ImportFiles({
	project,
	source,
	receive,
	formats,
}: ImportProps & { formats: readonly NetworkFileFormat[] }) {
	const queryClient = useQueryClient();
	const [progress, setProgress] = useState<CollectProgress | undefined>();
	const [collected, setCollected] = useState<CollectedFiles | undefined>();
	const [failed, setFailed] = useState<Error | undefined>();

	useEffect(() => {
		let current = true;
		void collectFiles(source, {
			extensions: fileExtensions(formats),
			onProgress: (next) => current && setProgress(next),
		})
			.then((read) => current && setCollected(read))
			.catch((error: Error) => current && setFailed(error));
		return () => {
			current = false;
		};
	}, [source, formats]);

	const listed = useQuery(getListNetworksQueryOptions(project));

	if (failed !== undefined) {
		return (
			<CouldNotRead project={project} root={rootOf(source)} error={failed} />
		);
	}
	if (collected === undefined || listed.isPending) {
		return (
			<Reading
				project={project}
				root={rootOf(source)}
				progress={progress}
				formats={formats}
			/>
		);
	}
	if (collected.files.length === 0) {
		return (
			<NoFiles project={project} collected={collected} formats={formats} />
		);
	}
	return (
		<ReviewList
			project={project}
			collected={collected}
			formats={formats}
			networks={listed.data?.items.map((network) => network.name) ?? []}
			receive={receive}
			onImport={(files, format) =>
				startFolderImport(queryClient, project, format, files)
			}
		/>
	);
}

function Title({ project }: { project: string }) {
	return (
		<DialogTitle>Import networks into {projectLabel(project)}</DialogTitle>
	);
}

function Footer({ children }: { children: ReactNode }) {
	return <DialogFooter className="items-center">{children}</DialogFooter>;
}

function CancelButton() {
	return (
		<Button type="button" variant="outline" onClick={closeImportNetworks}>
			Cancel
		</Button>
	);
}

function Path({ children }: { children: ReactNode }) {
	return <code className="font-mono text-[0.85em]">{children}</code>;
}

function Reading({
	project,
	root,
	progress,
	formats,
}: {
	project: string;
	root: string | undefined;
	progress: CollectProgress | undefined;
	formats: readonly NetworkFileFormat[];
}) {
	return (
		<>
			<DialogHeader>
				<Title project={project} />
			</DialogHeader>
			<output className="flex items-center gap-3 rounded-lg border bg-muted/40 p-4">
				<SpinnerIcon aria-hidden className="size-4 animate-spin" />
				<span>
					Reading {root === undefined ? "the files" : <Path>{root}/</Path>}.
					{progress !== undefined &&
						` ${plural(progress.found, "file")} found, ${progress.kept} of them ${extensionWords(formats)} files.`}
				</span>
			</output>
			<Footer>
				<CancelButton />
			</Footer>
		</>
	);
}

function leftOutWords(leftOut: readonly LeftOutFile[]): string {
	return countLeftOut(leftOut)
		.map(({ kind, count }) =>
			kind === "hidden"
				? `${count} hidden`
				: kind === ""
					? `${count} with no extension`
					: `${count} ${kind}`,
		)
		.join(", ");
}

function NoFiles({
	project,
	collected: { root, leftOut },
	formats,
}: {
	project: string;
	collected: CollectedFiles;
	formats: readonly NetworkFileFormat[];
}) {
	const words = extensionWords(formats);
	return (
		<>
			<DialogHeader>
				<Title project={project} />
			</DialogHeader>
			<div className="grid justify-items-center gap-2 rounded-lg border border-dashed px-4 py-10 text-center">
				<span className="mb-1 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
					<FolderOpenIcon aria-hidden className="size-4" />
				</span>
				<p className="font-medium">
					{root === undefined ? (
						`The folder holds no ${words} files.`
					) : (
						<>
							<Path>{root}/</Path> holds no {words} files.
						</>
					)}
				</p>
				{leftOut.length > 0 && (
					<p className="text-muted-foreground">
						{plural(leftOut.length, "file")} left out: {leftOutWords(leftOut)}.
					</p>
				)}
			</div>
			<Footer>
				<CancelButton />
				<ChooseAnotherFolder project={project} />
			</Footer>
		</>
	);
}

function CannotImport({ project }: { project: string }) {
	return (
		<>
			<DialogHeader>
				<Title project={project} />
			</DialogHeader>
			<Alert className="text-warning">
				<WarningIcon className="text-warning-accent" />
				<AlertTitle>{CANNOT_IMPORT}</AlertTitle>
			</Alert>
			<Footer>
				<CancelButton />
			</Footer>
		</>
	);
}

function CannotReadFormats({
	project,
	isRetrying,
	onRetry,
}: {
	project: string;
	isRetrying: boolean;
	onRetry: () => void;
}) {
	return (
		<>
			<DialogHeader>
				<Title project={project} />
			</DialogHeader>
			<FormatsNotRead isRetrying={isRetrying} onRetry={onRetry} />
			<Footer>
				<CancelButton />
			</Footer>
		</>
	);
}

function CouldNotRead({
	project,
	root,
	error,
}: {
	project: string;
	root: string | undefined;
	error: Error;
}) {
	return (
		<>
			<DialogHeader>
				<Title project={project} />
			</DialogHeader>
			<Alert variant="destructive">
				<AlertTitle>
					Could not read{" "}
					{root === undefined ? "the files" : <Path>{root}/</Path>}.
				</AlertTitle>
				<AlertDescription>{error.message}</AlertDescription>
			</Alert>
			<Footer>
				<CancelButton />
				<ChooseAnotherFolder project={project} />
			</Footer>
		</>
	);
}

function ChooseAnotherFolder({ project }: { project: string }) {
	return (
		<Button type="button" onClick={() => chooseFolderToImport(project)}>
			<FolderOpenIcon aria-hidden />
			Choose another folder
		</Button>
	);
}

function ReviewList({
	project,
	collected,
	formats,
	networks,
	receive,
	onImport,
}: {
	project: string;
	collected: CollectedFiles;
	formats: readonly NetworkFileFormat[];
	networks: readonly string[];
	receive: Receiver;
	onImport: (
		files: { shown: string; name: string; file: File }[],
		format: string,
	) => void;
}) {
	const { root } = collected;
	// Named once, over the networks listed when the read ended.
	const [{ rows, leftOut }, setList] = useState<FolderList>(() => ({
		rows: readFolder(collected, project, networks),
		leftOut: shownLeftOut(collected),
	}));
	const offered = formats.filter((format) =>
		rows.some((row) => formatsOf(row.file, [format]).length > 0),
	);
	const [chosenFormat, setFormat] = useState<string | undefined>();
	const format = offered.find(
		(each) => each.format === (chosenFormat ?? preselectFormat(offered)),
	);
	const [selected, setSelected] = useState<ReadonlySet<string>>(
		() =>
			new Set(
				rows.filter((row) => row.refusal === undefined).map((row) => row.shown),
			),
	);
	const [typed, setTyped] = useState<ReadonlyMap<string, string>>(new Map());
	const [showLeftOut, setShowLeftOut] = useState(false);

	const nameOf = (row: FolderFile) => typed.get(row.shown) ?? row.name;

	// Drops read concurrently, so each merges into the list as it stands when its
	// read ends, not as it stood when the drop began.
	const latest = useRef({ list: { rows, leftOut }, typed });
	const [reading, setReading] = useState(0);

	const addDrop = async ({ entries }: FileDrop) => {
		setReading((count) => count + 1);
		try {
			await merge(entries);
		} catch (error) {
			toast.error(
				`Could not read the dropped files. ${(error as Error).message}`,
			);
		} finally {
			setReading((count) => count - 1);
		}
	};

	const merge = async (entries: FileDrop["entries"]) => {
		const read = await collectFiles(
			{ kind: "dropped", entries },
			{ extensions: fileExtensions(formats) },
		);
		const { list, typed: typedNow } = latest.current;
		const next = addToFolder(
			list,
			read,
			project,
			networks,
			list.rows.map((row) => typedNow.get(row.shown) ?? row.name),
		);
		latest.current.list = { rows: next.rows, leftOut: next.leftOut };
		setList(latest.current.list);
		setSelected(
			(current) =>
				new Set([
					...current,
					...next.added
						.filter((row) => row.refusal === undefined)
						.map((row) => row.shown),
				]),
		);
	};

	useEffect(() => {
		latest.current.typed = typed;
		receive.current = (dropped) => void addDrop(dropped);
		return () => {
			receive.current = undefined;
		};
	});
	const inRoot =
		root !== undefined && rows.every((row) => row.shown.startsWith(`${root}/`));
	const formatRefusal = (row: FolderFile): string | undefined =>
		format === undefined || formatsOf(row.file, [format]).length > 0
			? undefined
			: `${row.shown.split("/").at(-1)} is not a ${format.title} file.`;
	const refusalOf = (row: FolderFile) => row.refusal ?? formatRefusal(row);
	const shownSelected = new Set(
		rows
			.filter((row) => selected.has(row.shown) && refusalOf(row) === undefined)
			.map((row) => row.shown),
	);
	const chosen = rows.filter((row) => shownSelected.has(row.shown));
	const problemOf = (row: FolderFile): string | undefined => {
		const name = nameOf(row);
		const others = chosen.filter((other) => other !== row).map(nameOf);
		const held = nameInUse(name, others);
		return (
			nameRefusal(name, networks, "network") ??
			(held === undefined
				? undefined
				: `Another selected file has the name ${held}.`)
		);
	};
	const blocked =
		reading > 0 ||
		chosen.length === 0 ||
		format === undefined ||
		chosen.some((row) => problemOf(row) !== undefined);
	const bytes = chosen.reduce((sum, row) => sum + row.file.size, 0);

	return (
		<>
			<DialogHeader>
				<Title project={project} />
				<DialogDescription>
					Each file you select becomes a new network.{" "}
					{plural(rows.length, `${extensionWords(formats)} file`)} found
					{inRoot && (
						<>
							{" "}
							in <Path>{root}/</Path>
						</>
					)}
					.
				</DialogDescription>
			</DialogHeader>
			<Field className="max-w-80">
				<FieldLabel htmlFor="import-networks-format">Format</FieldLabel>
				<FormatSelect
					id="import-networks-format"
					formats={offered}
					value={format?.format}
					onChange={setFormat}
				/>
			</Field>
			<CheckTree
				items={rows}
				id={(row) => row.shown}
				folders={(row) => row.folders}
				label={(row) => row.shown}
				disabled={(row) => refusalOf(row) !== undefined}
				selected={shownSelected}
				onSelectedChange={(next) =>
					setSelected(
						new Set([
							...next,
							...rows
								.filter((row) => formatRefusal(row) !== undefined)
								.map((row) => row.shown)
								.filter((shown) => selected.has(shown)),
						]),
					)
				}
				className="max-h-[min(22rem,45vh)]"
				header={
					<div className="sticky top-0 z-10 flex gap-3 border-b bg-popover px-3 py-2 text-muted-foreground text-xs">
						<span className="flex-1">File</span>
						<span className="w-80">Network name</span>
						<span className="w-18 text-right">Size</span>
					</div>
				}
			>
				{(row) => {
					const on = shownSelected.has(row.shown);
					const name = nameOf(row);
					return (
						<div className="flex items-start gap-3">
							<span className="flex min-w-0 flex-1 items-center gap-2 pt-1.5">
								<FileIcon
									aria-hidden
									className="size-4 shrink-0 text-muted-foreground"
								/>
								<span className="truncate">{row.shown.split("/").at(-1)}</span>
							</span>
							<div className="w-80">
								<FieldControl
									error={refusalOf(row) ?? (on ? problemOf(row) : undefined)}
									warning={
										on && !typed.has(row.shown) && row.warnings.length > 0
											? row.warnings.join(" ")
											: undefined
									}
									value={on ? name : undefined}
								>
									<Input
										aria-label={`Network name for ${row.shown}`}
										value={name}
										disabled={!on}
										onChange={(event) =>
											setTyped(
												new Map(typed).set(row.shown, event.target.value),
											)
										}
									/>
								</FieldControl>
							</div>
							<span className="w-18 pt-2 text-right text-muted-foreground text-xs">
								{formatSize(row.file.size)}
							</span>
						</div>
					);
				}}
			</CheckTree>
			{leftOut.length > 0 && (
				<div className="grid gap-1 px-3 text-muted-foreground text-xs">
					<p>
						{plural(leftOut.length, "other file")} left out:{" "}
						{leftOutWords(leftOut)}.{" "}
						<Button
							type="button"
							variant="link"
							size="sm"
							className="h-auto p-0 text-xs"
							aria-expanded={showLeftOut}
							onClick={() => setShowLeftOut(!showLeftOut)}
						>
							{showLeftOut ? "Hide" : "Show"}
						</Button>
					</p>
					{showLeftOut && (
						<ul className="max-h-32 overflow-y-auto font-mono">
							{leftOut.map((left) => (
								<li key={left.path}>{left.path}</li>
							))}
						</ul>
					)}
				</div>
			)}
			<Footer>
				<span className="me-auto text-muted-foreground">
					{plural(chosen.length, "network")}, {formatSize(bytes)}
				</span>
				<CancelButton />
				<Button
					type="button"
					disabled={blocked}
					onClick={() =>
						format !== undefined &&
						onImport(
							chosen.map((row) => ({
								shown: row.shown,
								name: nameOf(row).trim(),
								file: row.file,
							})),
							format.format,
						)
					}
				>
					Import {plural(chosen.length, "network")}
				</Button>
			</Footer>
		</>
	);
}
