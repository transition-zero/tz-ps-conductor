import { plural } from "#/lib/format-number";
import type { FillMethod } from "./fill";

export interface UploadChoices {
	fill: FillMethod;
	constant: string;
	ignoreOffAxis: boolean;
}

const FILL_WORDS: Record<Exclude<FillMethod, "refuse" | "constant">, string> = {
	forward: "forward fill",
	back: "back fill",
	linear: "linear interpolation",
};

export function ignoredWords(count: number): string {
	return `${plural(count, "row")} off the axis ignored`;
}

export function uploadedFrom(
	file: File | undefined,
	{ fill, constant }: Pick<UploadChoices, "fill" | "constant">,
	filled: number,
	ignored: number,
): string {
	if (file === undefined) {
		return "";
	}
	const details: string[] = [];
	if (filled > 0 && fill !== "refuse") {
		const method =
			fill === "constant" ? `constant ${constant.trim()}` : FILL_WORDS[fill];
		details.push(`${method}, ${plural(filled, "value")} filled`);
	}
	if (ignored > 0) {
		details.push(ignoredWords(ignored));
	}
	return `Uploaded from ${[file.name, ...details].join("; ")}.`;
}
