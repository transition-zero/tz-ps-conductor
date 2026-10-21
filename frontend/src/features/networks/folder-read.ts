import { nameInUse, nextNewName } from "#/features/forms/names";
import { projectLabel } from "#/features/projects/reserved-project";
import type { CollectedFiles } from "#/lib/collect-files";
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
function capped(folders: readonly string[], stem: string): string {
	const join = (parts: readonly string[]) => parts.join(" - ");
	let name = join([...folders, stem]);
	for (let dropped = 1; name.length > NAME_CAP; dropped += 1) {
		if (dropped > folders.length) {
			const room = NAME_CAP - 1;
			const head = Math.ceil(room / 2);
			return `${stem.slice(0, head)}…${stem.slice(stem.length - (room - head))}`;
		}
		name = join(["…", ...folders.slice(dropped), stem]);
	}
	return name;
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

// Each file is named "<folders below the root> - <stem>", and the names are made free
// over the project's networks and the files before it, in the order of the list.
export function readFolder(
	collected: CollectedFiles,
	project: string,
	networks: readonly string[],
): FolderFile[] {
	const prefix = collected.root === undefined ? "" : `${collected.root}/`;
	const used: string[] = [];
	return [...collected.files]
		.sort((a, b) => comparePaths(a.path, b.path))
		.map(({ file, path }) => {
			const parts = path.split("/");
			const stem = (parts.at(-1) ?? "").replace(/\.[^.]*$/, "");
			const replaced = new Set<string>();
			const built = capped(
				parts.slice(0, -1).map((part) => cleaned(part, replaced)),
				cleaned(stem, replaced),
			);
			const warnings: string[] = [];
			if (replaced.size > 0) {
				warnings.push(replacedWords(replaced));
			}
			if (built.length < [...parts.slice(0, -1), stem].join(" - ").length) {
				warnings.push(`Shortened to ${NAME_CAP} characters or fewer.`);
			}
			const refusal = fileProblem(file);
			let name = built;
			if (refusal === undefined) {
				const taken = [...networks, ...used];
				const held = nameInUse(name, taken);
				if (held !== undefined) {
					name = nextNewName(name, taken);
					const where =
						nameInUse(held, networks) === undefined
							? "by another file"
							: `in ${projectLabel(project)}`;
					warnings.push(`${held} is taken ${where}. ${name} is free.`);
				}
				used.push(name);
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
