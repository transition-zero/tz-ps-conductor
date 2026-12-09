export function saveFile(fileName: string, blob: Blob) {
	const url = URL.createObjectURL(blob);
	downloadFile(url, fileName);
	// Revoked after the click has handed the file over, as revoking at once can cancel it.
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Saves the file a URL serves through a plain link, so it streams to disk rather than through memory. */
export function downloadFile(url: string, fileName: string) {
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.append(link);
	link.click();
	link.remove();
}
