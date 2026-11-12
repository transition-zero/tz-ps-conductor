export type FileSource =
	| { kind: "chosen"; files: readonly File[] }
	| { kind: "dropped"; entries: readonly FileSystemEntry[] };

export interface CollectedFile {
	file: File;
	// Below the root, joined with "/".
	path: string;
}

export interface LeftOutFile {
	path: string;
	// "hidden" for a path with a part that starts with ".", else the lower-case
	// extension, "" for none.
	kind: string;
}

export interface CollectedFiles {
	// The one folder chosen or dropped; a drop of several items has none, so each
	// path keeps its top folder's name.
	root: string | undefined;
	files: CollectedFile[];
	leftOut: LeftOutFile[];
}

export interface CollectProgress {
	found: number;
	kept: number;
}

export interface CollectOptions {
	extensions: readonly string[];
	onProgress?: (progress: CollectProgress) => void;
}

const BATCH = 100;

function extensionOf(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

function nextTask(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

function readBatch(
	reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
	return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
	return new Promise((resolve, reject) => entry.file(resolve, reject));
}

class Collector {
	readonly files: CollectedFile[] = [];
	readonly leftOut: LeftOutFile[] = [];
	private readonly extensions: Set<string>;

	constructor(private readonly options: CollectOptions) {
		this.extensions = new Set(
			options.extensions.map((extension) => extension.toLowerCase()),
		);
	}

	add(file: File, path: string) {
		const extension = extensionOf(path);
		if (path.split("/").some((part) => part.startsWith("."))) {
			this.leftOut.push({ path, kind: "hidden" });
		} else if (this.extensions.has(extension)) {
			this.files.push({ file, path });
		} else {
			this.leftOut.push({ path, kind: extension });
		}
	}

	report() {
		this.options.onProgress?.({
			found: this.files.length + this.leftOut.length,
			kept: this.files.length,
		});
	}
}

async function collectChosen(files: readonly File[], collector: Collector) {
	for (const [index, file] of files.entries()) {
		const relative = file.webkitRelativePath || file.name;
		collector.add(file, relative.slice(relative.indexOf("/") + 1));
		if ((index + 1) % BATCH === 0) {
			collector.report();
			await nextTask();
		}
	}
	collector.report();
	return files[0]?.webkitRelativePath.split("/")[0] || undefined;
}

// A reader gives at most 100 entries a call, and an empty batch at the end.
async function walk(
	entry: FileSystemEntry,
	path: string,
	collector: Collector,
) {
	if (entry.isFile) {
		collector.add(await fileOf(entry as FileSystemFileEntry), path);
		return;
	}
	const reader = (entry as FileSystemDirectoryEntry).createReader();
	for (
		let batch = await readBatch(reader);
		batch.length > 0;
		batch = await readBatch(reader)
	) {
		for (const child of batch) {
			await walk(
				child,
				path === "" ? child.name : `${path}/${child.name}`,
				collector,
			);
		}
		collector.report();
	}
}

async function collectDropped(
	entries: readonly FileSystemEntry[],
	collector: Collector,
) {
	const [only] = entries;
	if (entries.length === 1 && only?.isDirectory) {
		await walk(only, "", collector);
		return only.name;
	}
	for (const entry of entries) {
		await walk(entry, entry.name, collector);
	}
	collector.report();
	return undefined;
}

export async function collectFiles(
	source: FileSource,
	options: CollectOptions,
): Promise<CollectedFiles> {
	const collector = new Collector(options);
	const root =
		source.kind === "chosen"
			? await collectChosen(source.files, collector)
			: await collectDropped(source.entries, collector);
	return { root, files: collector.files, leftOut: collector.leftOut };
}

// Most first; a tie keeps the order the kinds were met in.
export function countLeftOut(
	leftOut: readonly LeftOutFile[],
): { kind: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const { kind } of leftOut) {
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	return [...counts]
		.map(([kind, count]) => ({ kind, count }))
		.sort((a, b) => b.count - a.count);
}
