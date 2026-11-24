import { afterEach, beforeEach, vi } from "vitest";

export interface Download {
	url: string | null;
	fileName: string | null;
	text: Promise<string>;
}

export function captureDownloads(): Download[] {
	const downloads: Download[] = [];
	const blobs = new Map<string, Blob>();
	const original = {
		createObjectURL: URL.createObjectURL,
		revokeObjectURL: URL.revokeObjectURL,
	};

	function onClick(event: MouseEvent) {
		const link = event.target;
		if (
			!(link instanceof HTMLAnchorElement) ||
			!link.hasAttribute("download")
		) {
			return;
		}
		event.preventDefault();
		const blob = blobs.get(link.href);
		downloads.push({
			url: link.getAttribute("href"),
			fileName: link.getAttribute("download"),
			text: blob === undefined ? Promise.resolve("") : blob.text(),
		});
	}

	beforeEach(() => {
		URL.createObjectURL = (blob: Blob) => {
			const url = `blob:download-${blobs.size}`;
			blobs.set(url, blob);
			return url;
		};
		URL.revokeObjectURL = () => {};
		vi.stubGlobal(
			"MouseEvent",
			class extends MouseEvent {
				constructor(type: string, init?: MouseEventInit) {
					super(type, { ...init, view: null });
				}
			},
		);
		document.addEventListener("click", onClick, true);
	});

	afterEach(() => {
		document.removeEventListener("click", onClick, true);
		vi.unstubAllGlobals();
		URL.createObjectURL = original.createObjectURL;
		URL.revokeObjectURL = original.revokeObjectURL;
		blobs.clear();
		downloads.length = 0;
	});

	return downloads;
}
