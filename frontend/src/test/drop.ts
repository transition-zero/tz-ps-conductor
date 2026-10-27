import { File as NodeFile } from "node:buffer";

// jsdom has no DataTransfer. `fireEvent.drop(target, { dataTransfer: drop(...) })`
// hands this object to the handlers as `event.dataTransfer`.

export interface FakeDirectory {
	name: string;
	children: readonly (File | FakeDirectory)[];
}

// A browser reads a directory in batches of at most 100 entries a call.
const READ_BATCH = 100;

export function directory(
	name: string,
	children: readonly (File | FakeDirectory)[],
): FakeDirectory {
	return { name, children };
}

// Node's own File: the fetch MSW answers cannot read the bytes of jsdom's.
export function fakeFile(name: string, size?: number): File {
	const file = new NodeFile(["CDF\u0001"], name) as unknown as File;
	if (size !== undefined) {
		Object.defineProperty(file, "size", { value: size });
	}
	return file;
}

const unreadable = new WeakSet<File>();

// A file whose entry fails its read, as a browser's does for a file deleted after
// the drop.
export function unreadableFile(name: string): File {
	const file = fakeFile(name);
	unreadable.add(file);
	return file;
}

function isDirectory(item: File | FakeDirectory): item is FakeDirectory {
	return "children" in item;
}

function entryOf(item: File | FakeDirectory, parent: string): FileSystemEntry {
	const fullPath = `${parent}/${item.name}`;
	if (!isDirectory(item)) {
		return {
			isFile: true,
			isDirectory: false,
			name: item.name,
			fullPath,
			file: (
				success: (file: File) => void,
				failure: (error: DOMException) => void,
			) => {
				void Promise.resolve().then(() =>
					unreadable.has(item)
						? failure(
								new DOMException(
									"A requested file could not be found.",
									"NotFoundError",
								),
							)
						: success(item),
				);
			},
		} as unknown as FileSystemFileEntry;
	}
	return {
		isFile: false,
		isDirectory: true,
		name: item.name,
		fullPath,
		createReader: () => {
			let read = 0;
			return {
				readEntries: (success: (entries: FileSystemEntry[]) => void) => {
					const batch = item.children
						.slice(read, read + READ_BATCH)
						.map((child) => entryOf(child, fullPath));
					read += batch.length;
					void Promise.resolve().then(() => success(batch));
				},
			};
		},
	} as unknown as FileSystemDirectoryEntry;
}

// A dropped folder also shows in `files`, as an empty file of its name.
export function drop(...items: (File | FakeDirectory)[]) {
	return {
		types: ["Files"],
		files: items.map((item) =>
			isDirectory(item) ? fakeFile(item.name, 0) : item,
		),
		items: items.map((item) => ({
			kind: "file",
			type: "",
			getAsFile: () => (isDirectory(item) ? null : item),
			webkitGetAsEntry: () => entryOf(item, ""),
		})),
		dropEffect: "none",
		effectAllowed: "all",
	};
}

// What `<input webkitdirectory>` gives for a chosen folder: every file below it, each
// with its path from the folder's name.
export function chosenFolder(folder: FakeDirectory): File[] {
	const walk = (item: File | FakeDirectory, parent: string): File[] => {
		const path = `${parent}${item.name}`;
		if (isDirectory(item)) {
			return item.children.flatMap((child) => walk(child, `${path}/`));
		}
		Object.defineProperty(item, "webkitRelativePath", { value: path });
		return [item];
	};
	return walk(folder, "");
}

// The entries a drop of these items hands over.
export function droppedEntries(
	...items: (File | FakeDirectory)[]
): FileSystemEntry[] {
	return drop(...items).items.map((item) => item.webkitGetAsEntry());
}

export function textDrag(text = "Sandbox") {
	return {
		types: ["text/plain"],
		files: [],
		items: [
			{
				kind: "string",
				type: "text/plain",
				getAsFile: () => null,
				webkitGetAsEntry: () => null,
				getAsString: (callback: (value: string) => void) => callback(text),
			},
		],
		dropEffect: "none",
		effectAllowed: "all",
	};
}
