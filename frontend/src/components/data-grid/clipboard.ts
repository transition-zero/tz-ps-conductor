const quoted = (cell: string) =>
	/[\t\n\r]|^"/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

/**
 * Writes rows as tab-separated text. A last row of one empty cell ends with a line
 * break, as a spreadsheet's copy does, since `fromTsv` reads a bare closing line
 * break as no row.
 */
export function toTsv(rows: readonly (readonly string[])[]): string {
	const text = rows.map((row) => row.map(quoted).join("\t")).join("\n");
	const last = rows.at(-1);
	return last?.length === 1 && last[0] === "" ? `${text}\n` : text;
}

// The copy command needs no clipboard permission, only the key press that is still
// the user's activation; a copy listener puts the text on, in place of a selection.
function copyByCommand(text: string): boolean {
	const put = (event: ClipboardEvent) => {
		event.clipboardData?.setData("text/plain", text);
		event.preventDefault();
	};
	document.addEventListener("copy", put);
	try {
		return document.execCommand?.("copy") ?? false;
	} catch {
		return false;
	} finally {
		document.removeEventListener("copy", put);
	}
}

export async function writeClipboard(text: string): Promise<boolean> {
	if (navigator.clipboard === undefined) return copyByCommand(text);
	try {
		await navigator.clipboard.writeText(text);
		return true;
	} catch {
		return copyByCommand(text);
	}
}

/**
 * Reads tab-separated text into rows. A quote opens a quoted cell only at the
 * cell's start, as a spreadsheet reads it.
 */
export function fromTsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	// A quoted cell may be empty, and still a cell.
	let started = false;
	let index = 0;
	while (index < text.length) {
		if (!started && text[index] === '"') {
			started = true;
			index++;
			while (index < text.length) {
				if (text[index] === '"') {
					if (text[index + 1] !== '"') break;
					index++;
				}
				cell += text[index];
				index++;
			}
			index++;
			continue;
		}
		const char = text[index];
		if (char === "\t") {
			row.push(cell);
			cell = "";
			started = false;
		} else if (char === "\n" || char === "\r") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
			started = false;
			if (char === "\r" && text[index + 1] === "\n") index++;
		} else {
			cell += char;
			started = true;
		}
		index++;
	}
	if (started || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}
