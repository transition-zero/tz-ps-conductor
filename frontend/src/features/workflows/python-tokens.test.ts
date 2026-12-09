import { expect, test } from "vitest";
import { listPythonTokens } from "@/features/workflows/python-tokens";

function listColoured(line: string) {
	return listPythonTokens(line)
		.filter((token) => token.kind !== "plain")
		.map((token) => `${token.kind}:${token.text}`);
}

test("the tokens of a line join back to the line", () => {
	const line = '    p_nom=Add(step_mw),  # raise "gas"';

	const tokens = listPythonTokens(line);

	expect(tokens.map((token) => token.text).join("")).toBe(line);
});

test("a step call colours its function, keyword names, types and values", () => {
	const coloured = listColoured(
		'    out = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, name="gas", mw=20.5)',
	);

	expect(coloured).toEqual([
		"function:solve",
		"attribute:on_infeasible",
		"type:OnInfeasible",
		"type:CONTINUE",
		"attribute:name",
		'string:"gas"',
		"attribute:mw",
		"number:20.5",
	]);
});

test("a definition colours its keywords and annotations", () => {
	const coloured = listColoured(
		"def raise_gas(base: NetworkRef, max_passes: int = 10) -> None:",
	);

	expect(coloured).toEqual([
		"keyword:def",
		"function:raise_gas",
		"type:NetworkRef",
		"type:int",
		"number:10",
		"keyword:None",
	]);
});

test("a comment holds everything after its hash, and a hash in a string is not one", () => {
	expect(listColoured("# raise_gas.py, generated")).toEqual([
		"comment:# raise_gas.py, generated",
	]);
	expect(listColoured('x = "a # b"')).toEqual(['string:"a # b"']);
});

test("an equality test is not a keyword argument", () => {
	expect(listColoured("    if passes == 3:")).toEqual([
		"keyword:if",
		"number:3",
	]);
});
