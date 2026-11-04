import { toast } from "@transitionzero/ui/components/toast";

const quoted = (cell: string) =>
	/[\t\n\r"]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

export function toTsv(rows: readonly (readonly string[])[]): string {
	return rows.map((row) => row.map(quoted).join("\t")).join("\n");
}

// A quote opens a quoted cell only at the cell's start, as a spreadsheet reads it.
export function fromTsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let index = 0;
	while (index < text.length) {
		if (cell === "" && text[index] === '"') {
			index++;
			while (index < text.length) {
				if (text[index] === '"') {
					if (text[index + 1] !== '"') {
						break;
					}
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
		} else if (char === "\n" || char === "\r") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
			if (char === "\r" && text[index + 1] === "\n") {
				index++;
			}
		} else {
			cell += char;
		}
		index++;
	}
	if (cell !== "" || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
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

export function writeClipboard(text: string): void {
	const failed = () => {
		if (!copyByCommand(text)) {
			toast.add({ title: "Could not copy the cells.", type: "error" });
		}
	};
	if (navigator.clipboard === undefined) {
		failed();
		return;
	}
	navigator.clipboard.writeText(text).catch(failed);
}
