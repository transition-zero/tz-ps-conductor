import {
	listPythonTokens,
	type PythonToken,
} from "@/features/workflows/python-tokens";

interface Statement {
	start: number;
	end: number;
	indent: number;
	// Each token with the count of brackets open before it.
	tokens: { token: PythonToken; depth: number }[];
}

const OPENING = /[([{]/g;
const CLOSING = /[)\]}]/g;

function listStatements(code: string): Statement[] {
	const statements: Statement[] = [];
	let current: Statement | undefined;
	let depth = 0;
	code.split("\n").forEach((line, index) => {
		const tokens = listPythonTokens(line).filter(
			(token) => token.kind !== "comment" && token.text.trim() !== "",
		);
		if (tokens.length === 0) return;
		if (current === undefined) {
			current = {
				start: index,
				end: index,
				indent: line.length - line.trimStart().length,
				tokens: [],
			};
			statements.push(current);
		}
		current.end = index;
		for (const token of tokens) {
			current.tokens.push({ token, depth });
			if (token.kind !== "plain") continue;
			depth +=
				(token.text.match(OPENING)?.length ?? 0) -
				(token.text.match(CLOSING)?.length ?? 0);
		}
		if (depth <= 0) {
			depth = 0;
			current = undefined;
		}
	});
	return statements;
}

const readString = (text: string) => text.slice(1, -1).replace(/\\(.)/g, "$1");

const NAME = /^[\p{L}\p{Nl}_]/u;

// A step's function may be named as a type is, so a call is a name and a bracket.
const isCall = (token: PythonToken, next: PythonToken | undefined) =>
	token.kind !== "keyword" &&
	NAME.test(token.text) &&
	next?.kind === "plain" &&
	next.text.startsWith("(");

// The step's own call is the statement's first; a call nested in its values is not.
function callsWithId(statement: Statement, id: string): boolean {
	const { tokens } = statement;
	const call = tokens.findIndex(({ token }, at) =>
		isCall(token, tokens[at + 1]?.token),
	);
	const opening = tokens[call + 1];
	if (call === -1 || opening === undefined) return false;
	const inside = opening.depth + 1;
	return tokens.slice(call + 2).some(({ token, depth }, at, rest) => {
		if (depth !== inside || token.kind !== "attribute" || token.text !== "id")
			return false;
		const [equals, value] = [rest[at + 1]?.token, rest[at + 2]?.token];
		return (
			equals?.text.trim() === "=" &&
			value?.kind === "string" &&
			readString(value.text) === id
		);
	});
}

const assigns = (statement: Statement, name: string) =>
	statement.tokens[0]?.token.text === name &&
	/^\s*=(?!=)/.test(statement.tokens[1]?.token.text ?? "");

const startsWith = (statement: Statement | undefined, keyword: string) =>
	statement?.tokens[0]?.token.kind === "keyword" &&
	statement.tokens[0].token.text === keyword;

// The generator writes a condition as an if and an else whose every branch ends by
// giving `<id>_output`, and no call names the condition's id.
function findCondition(
	statements: readonly Statement[],
	id: string,
): [number, number] | undefined {
	const output = `${id.replaceAll("-", "_")}_output`;
	const given = statements.findIndex((statement) => assigns(statement, output));
	const branch = statements[given];
	if (branch === undefined) return undefined;
	let at = given - 1;
	while (at >= 0 && (statements[at]?.indent ?? 0) >= branch.indent) at -= 1;
	const header = statements[at];
	if (header === undefined || !startsWith(header, "if")) return undefined;
	let end = at + 1;
	const isInside = (statement: Statement | undefined) =>
		statement !== undefined && statement.indent > header.indent;
	while (isInside(statements[end])) end += 1;
	const otherwise = statements[end];
	if (otherwise?.indent !== header.indent || !startsWith(otherwise, "else"))
		return undefined;
	end += 1;
	while (isInside(statements[end])) end += 1;
	const last = statements[end - 1];
	return last === undefined ? undefined : [header.start, last.end];
}

/**
 * The lines of a generated module that hold one node, first and last counted from 0:
 * the call whose own `id=` names it, or a condition's whole if and else. Undefined when
 * the code holds no such lines.
 * @example findStepLines(code, "solve") // [16, 16]
 */
export function findStepLines(
	code: string,
	id: string,
): [number, number] | undefined {
	const statements = listStatements(code);
	const call = statements.find((statement) => callsWithId(statement, id));
	if (call !== undefined) return [call.start, call.end];
	return findCondition(statements, id);
}
