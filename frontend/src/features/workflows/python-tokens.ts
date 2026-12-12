import { PYTHON_KEYWORDS } from "@/features/workflows/constants";

export type PythonTokenKind =
	| "comment"
	| "string"
	| "number"
	| "keyword"
	| "type"
	| "function"
	| "attribute"
	| "plain";

export interface PythonToken {
	text: string;
	kind: PythonTokenKind;
}

const KEYWORDS: ReadonlySet<string> = new Set([
	...PYTHON_KEYWORDS,
	"False",
	"None",
	"True",
]);

const BUILT_IN_TYPES = new Set(["bool", "float", "int", "list", "str"]);

const PIECE =
	/(#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)|([\p{L}\p{Nl}_][\p{L}\p{N}\p{Mn}\p{Mc}\p{Pc}]*)/giu;

/** Reads one line at a time, so a string that spans lines is not coloured; the generator writes none. */
export function listPythonTokens(line: string): PythonToken[] {
	const tokens: PythonToken[] = [];
	let at = 0;
	for (const match of line.matchAll(PIECE)) {
		if (match.index > at)
			tokens.push({ text: line.slice(at, match.index), kind: "plain" });
		const end = match.index + match[0].length;
		tokens.push({ text: match[0], kind: readKind(match, line.slice(end)) });
		at = end;
	}
	if (at < line.length) tokens.push({ text: line.slice(at), kind: "plain" });
	return tokens;
}

function readKind(match: RegExpMatchArray, rest: string): PythonTokenKind {
	if (match[1] !== undefined) return "comment";
	if (match[2] !== undefined) return "string";
	if (match[3] !== undefined) return "number";
	const word = match[0];
	if (KEYWORDS.has(word)) return "keyword";
	if (/^\p{Lu}/u.test(word) || BUILT_IN_TYPES.has(word)) return "type";
	if (rest.startsWith("(")) return "function";
	if (/^=(?!=)/.test(rest)) return "attribute";
	return "plain";
}
