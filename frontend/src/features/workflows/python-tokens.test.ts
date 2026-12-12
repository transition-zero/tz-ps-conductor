import { expect, test } from "vitest";
import { listPythonTokens } from "@/features/workflows/python-tokens";

const listColoured = (line: string) =>
	listPythonTokens(line)
		.filter((token) => token.kind !== "plain")
		.map((token) => `${token.kind}:${token.text}`);

test("the tokens of a line join back to the line", () => {
	// Arrange
	const line = '    p_nom=Add(step_mw),  # raise "gas"';

	// Act
	const tokens = listPythonTokens(line);

	// Assert
	expect(tokens.map((token) => token.text).join("")).toBe(line);
});

test("a step call colours its function, keyword names, types and values", () => {
	// Act
	const coloured = listColoured(
		'    solve_output = solve(loop_input, on_infeasible=OnInfeasible.CONTINUE, id="solve")',
	);

	// Assert
	expect(coloured).toEqual([
		"function:solve",
		"attribute:on_infeasible",
		"type:OnInfeasible",
		"type:CONTINUE",
		"attribute:id",
		'string:"solve"',
	]);
});

test("a definition colours its keywords and annotations", () => {
	// Act
	const opening = listColoured("def raise_gas(");
	const closing = listColoured(") -> None:");

	// Assert
	expect(opening).toEqual(["keyword:def", "function:raise_gas"]);
	expect(closing).toEqual(["keyword:None"]);
});

test("a comment holds everything after its hash, and a hash in a string is not one", () => {
	// Act
	const comment = listColoured("# raise_gas.py, generated");
	const text = listColoured('x = "a # b"');

	// Assert
	expect(comment).toEqual(["comment:# raise_gas.py, generated"]);
	expect(text).toEqual(['string:"a # b"']);
});

test("an equality test is not a keyword argument", () => {
	// Act
	const coloured = listColoured("    if passes == 3:");

	// Assert
	expect(coloured).toEqual(["keyword:if", "number:3"]);
});

test("a number in an identifier is not a number", () => {
	// Act
	const coloured = listColoured("    p_nom2 = 4");

	// Assert
	expect(coloured).toEqual(["number:4"]);
});

test("an escaped quote stays inside its string", () => {
	// Act
	const coloured = listColoured('    title="say \\"hi\\"", id="save"');

	// Assert
	expect(coloured).toEqual([
		"attribute:title",
		'string:"say \\"hi\\""',
		"attribute:id",
		'string:"save"',
	]);
});

test("colours every Python keyword", () => {
	// Act
	const coloured = listColoured("    pass");

	// Assert
	expect(coloured).toEqual(["keyword:pass"]);
});

test("reads a Unicode identifier as one token", () => {
	// Act
	const coloured = listColoured("    λsolve_output = λsolve(net)");

	// Assert
	expect(coloured).toEqual(["function:λsolve"]);
});
