import { nameInUse, nextNewName } from "#/features/forms/names";
import { projectLabel } from "#/features/projects/reserved-project";
import type { CollectedFiles, LeftOutFile } from "#/lib/collect-files";
import { fileProblem } from "./network-import";

export const NETWORK_FILE_EXTENSIONS = [".nc"];

// No limit exists on the wire, but the git store's paths carry the name, and deep
// folders make long ones. A name the person types is not capped.
export const NAME_CAP = 100;

export interface FolderFile {
	// The path shown, from the chosen folder's own name; unique in a read.
	shown: string;
	folders: string[];
	file: File;
	name: string;
	warnings: string[];
	// Why the app will not send it; the row cannot be selected.
	refusal: string | undefined;
}

function isControl(character: string): boolean {
	const code = character.charCodeAt(0);
	return code < 0x20 || code === 0x7f;
}

function isRefused(character: string): boolean {
	return /[/?#]/.test(character) || isControl(character);
}

function cleaned(part: string, replaced: Set<string>): string {
	return [...part]
		.map((character) => {
			if (!isRefused(character)) {
				return character;
			}
			replaced.add(character);
			return "_";
		})
		.join("");
}

function listed(words: readonly string[]): string {
	return words.length < 2
		? words.join("")
		: `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

function replacedWords(replaced: ReadonlySet<string>): string {
	const shown = [...replaced].filter((character) => !isControl(character));
	const words =
		shown.length < replaced.size ? [...shown, "control characters"] : shown;
	return `Replaced ${listed(words)} with _.`;
}

// Leading folders go first, then the middle of the stem.
function capped(folders: readonly string[], stem: string, cap: number): string {
	const join = (parts: readonly string[]) => parts.join(" - ");
	let name = join([...folders, stem]);
	for (let dropped = 1; name.length > cap; dropped += 1) {
		if (dropped > folders.length) {
			const room = cap - 1;
			const head = Math.ceil(room / 2);
			return `${stem.slice(0, head)}…${stem.slice(stem.length - (room - head))}`;
		}
		name = join(["…", ...folders.slice(dropped), stem]);
	}
	return name;
}

// The number after a taken name counts against the cap, so the name before it is
// shortened to make room.
function freeName(
	folders: readonly string[],
	stem: string,
	taken: readonly string[],
): { base: string; name: string } {
	for (let room = NAME_CAP; ; ) {
		const base = capped(folders, stem, room).trim();
		const name =
			room < NAME_CAP && nameInUse(base, taken) === undefined
				? base
				: nextNewName(base, taken);
		if (name.length <= NAME_CAP) {
			return { base, name };
		}
		room = NAME_CAP - (name.length - base.length);
	}
}

function comparePaths(a: string, b: string): number {
	const left = a.split("/");
	const right = b.split("/");
	for (let index = 0; ; index += 1) {
		const leftFile = index === left.length - 1;
		const rightFile = index === right.length - 1;
		if (leftFile !== rightFile) {
			return leftFile ? -1 : 1;
		}
		const order = (left[index] ?? "").localeCompare(right[index] ?? "");
		if (order !== 0 || leftFile) {
			return order;
		}
	}
}

function prefixOf(collected: CollectedFiles): string {
	return collected.root === undefined ? "" : `${collected.root}/`;
}

// Each file is named "<folders below the root> - <stem>", and the names are made free
// over the project's networks, the names of rows already `listed`, and the files
// before it, in the order of the list.
export function readFolder(
	collected: CollectedFiles,
	project: string,
	networks: readonly string[],
	listed: readonly string[] = [],
): FolderFile[] {
	const prefix = prefixOf(collected);
	const used = [...listed];
	return [...collected.files]
		.sort((a, b) => comparePaths(a.path, b.path))
		.map(({ file, path }) => {
			const parts = path.split("/");
			const stem = (parts.at(-1) ?? "").replace(/\.[^.]*$/, "");
			const replaced = new Set<string>();
			const folders = parts.slice(0, -1).map((part) => cleaned(part, replaced));
			const cleanStem = cleaned(stem, replaced);
			let base = capped(folders, cleanStem, NAME_CAP).trim();
			let name = base;
			let taken: string | undefined;
			const refusal = fileProblem(file);
			if (refusal === undefined) {
				const names = [...networks, ...used];
				const held = nameInUse(name, names);
				if (held !== undefined) {
					({ base, name } = freeName(folders, cleanStem, names));
					const where =
						nameInUse(held, networks) === undefined
							? "by another file"
							: `in ${projectLabel(project)}`;
					taken = `${held} is taken ${where}. ${name} is free.`;
				}
				used.push(name);
			}
			const warnings: string[] = [];
			if (replaced.size > 0) {
				warnings.push(replacedWords(replaced));
			}
			const whole = [...parts.slice(0, -1), stem].join(" - ").trim();
			if (base.length < whole.length) {
				warnings.push(`Shortened to ${NAME_CAP} characters or fewer.`);
			}
			if (taken !== undefined) {
				warnings.push(taken);
			}
			const shown = `${prefix}${path}`;
			return {
				shown,
				folders: shown.split("/").slice(0, -1),
				file,
				name,
				warnings,
				refusal,
			};
		});
}

export interface FolderList {
	rows: FolderFile[];
	// Each by its shown path.
	leftOut: LeftOutFile[];
}

// A further read joins the list, leaving out each path already in it. `names` are the
// rows' names as they stand.
export function addToFolder(
	list: FolderList,
	collected: CollectedFiles,
	project: string,
	networks: readonly string[],
	names: readonly string[],
): FolderList & { added: FolderFile[] } {
	const prefix = prefixOf(collected);
	const listed = new Set(list.rows.map((row) => row.shown));
	const added = readFolder(
		{
			...collected,
			files: collected.files.filter(
				({ path }) => !listed.has(`${prefix}${path}`),
			),
		},
		project,
		networks,
		names,
	);
	const leftOut = new Set(list.leftOut.map((left) => left.path));
	return {
		rows: [...list.rows, ...added].sort((a, b) =>
			comparePaths(a.shown, b.shown),
		),
		leftOut: [
			...list.leftOut,
			...shownLeftOut(collected).filter((left) => !leftOut.has(left.path)),
		],
		added,
	};
}

// The left-out files, each by its path from the folder chosen or dropped.
export function shownLeftOut(collected: CollectedFiles): LeftOutFile[] {
	const prefix = prefixOf(collected);
	return collected.leftOut.map((left) => ({
		...left,
		path: `${prefix}${left.path}`,
	}));
}
