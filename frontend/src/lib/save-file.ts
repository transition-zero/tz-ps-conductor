export function saveFile(fileName: string, blob: Blob) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.append(link);
	link.click();
	link.remove();
	// Revoked after the click has handed the file over, as revoking at once can cancel it.
	setTimeout(() => URL.revokeObjectURL(url), 0);
}
