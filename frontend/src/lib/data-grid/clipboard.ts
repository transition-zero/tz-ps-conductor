import { toast } from "sonner";

const quoted = (cell: string) =>
	/[\t\n\r"]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

export function toTsv(rows: readonly (readonly string[])[]): string {
	return rows.map((row) => row.map(quoted).join("\t")).join("\n");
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
			toast.error("Could not copy the cells.");
		}
	};
	if (navigator.clipboard === undefined) {
		failed();
		return;
	}
	navigator.clipboard.writeText(text).catch(failed);
}
