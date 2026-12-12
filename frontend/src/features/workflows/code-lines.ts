const STATEMENT = /^\s*[A-Za-z_][\w.]*( = [\w.]+\(|\()/;

/**
 * The lines of a generated module that make one step's call, first and last counted
 * from 0, found by the `id="<step id>"` keyword the generator writes on every call.
 * @example findStepLines(code, "solve") // [16, 16]
 */
export function findStepLines(
	code: string,
	id: string,
): [number, number] | undefined {
	const lines = code.split("\n");
	const at = lines.findIndex(
		(line) => line.includes(`id="${id}"`) || line.includes(`id='${id}'`),
	);
	if (at === -1) return undefined;
	let start = at;
	while (start > 0 && !STATEMENT.test(lines[start] ?? "")) start -= 1;
	if (start === at) return [start, at];
	let end = at;
	while (end < lines.length - 1 && (lines[end] ?? "").trim() !== ")") end += 1;
	return [start, end];
}
