import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	isCall,
	readWireFunctions,
	type WireFunction,
} from "@/test/demo/functions";

// An approximation of the module the fluent API writes, close enough to read beside
// the canvas. The real generator lives in the backend.

const FUNCTIONS: Record<string, string> = {
	"workflow.load": "load",
	"workflow.save": "save",
	"workflow.check": "check_predicate",
	"workflow.change": "update_component",
	"workflow.add_constraint": "add_constraint",
	"workflow.update_constraint": "update_constraint",
	"workflow.remove_constraint": "remove_constraint",
	"workflow.list_years": "list_years",
	"workflow.slice_year": "slice_year",
	"workflow.add_built_assets": "add_built_assets",
	"workflow.solve": "solve",
	"workflow.calculate": "calculate",
};

const TYPES: Record<string, string> = {
	NetworkRef: "NetworkRef",
	bool: "bool",
	int: "int",
	float: "float",
	str: "str",
};

const snake = (id: string) => id.replaceAll("-", "_");
const outputName = (id: string) => `${snake(id)}_output`;

function quote(text: string): string {
	return text.includes('"') ? `'${text}'` : `"${text}"`;
}

function python(value: unknown): string {
	if (value === null || value === undefined) return "None";
	if (typeof value === "boolean") return value ? "True" : "False";
	if (typeof value === "number") return String(value);
	if (typeof value === "string") return quote(value);
	if (Array.isArray(value)) return `[${value.map(python).join(", ")}]`;
	const held = value as Record<string, unknown>;
	if (typeof held.$var === "string") return held.$var;
	if (typeof held.$output === "string") {
		const attributes = Array.isArray(held.attributes) ? held.attributes : [];
		return [outputName(held.$output), ...attributes].join(".");
	}
	if ("$loop_input" in held) return "loop_input";
	if ("$loop_item" in held) return "item";
	if ("$pass_number" in held) return "current_pass.number";
	if (typeof held.$param === "string") return held.$param;
	if ("$set" in held) return `Set(${python(held.$set)})`;
	if ("$add" in held) return `Add(${python(held.$add)})`;
	if ("$scale" in held) return `Scale(${python(held.$scale)})`;
	if ("$not" in held) return `Not(${python(held.$not)})`;
	if ("$previous" in held) return `Previous(${python(held.$previous)})`;
	if (typeof held.$compare === "object" && held.$compare !== null) {
		const { left, operator, right } = held.$compare as Record<string, unknown>;
		return `${python(left)} ${String(operator)} ${python(right)}`;
	}
	if (typeof held.project === "string" && typeof held.name === "string")
		return `NetworkRef(project=${quote(held.project)}, name=${quote(held.name)})`;
	return `{${Object.entries(held)
		.map(([key, field]) => `${quote(key)}: ${python(field)}`)
		.join(", ")}}`;
}

// A float the server reads back writes as one, `10.0`, though JSON holds it as `10`.
function asFloat(value: unknown): string {
	return typeof value === "number" && Number.isInteger(value)
		? `${value}.0`
		: python(value);
}

function keyword(name: string, value: unknown): string {
	if (name === "on_infeasible" && typeof value === "string")
		return `${name}=OnInfeasible.${value.toUpperCase()}`;
	return `${name}=${python(value)}`;
}

function call(indent: string, target: string, name: string, args: string[]) {
	const flat = `${indent}${target}${name}(${args.join(", ")})`;
	if (flat.length <= 88) return [flat];
	return [
		`${indent}${target}${name}(`,
		...args.map((arg) => `${indent}    ${arg},`),
		`${indent})`,
	];
}

interface Writer {
	functions: string[][];
	used: Set<string>;
	calls: WireFunction[];
}

function writeBlock(
	nodes: readonly WorkflowNode[],
	indent: string,
	start: string,
	writer: Writer,
	inPass: boolean,
): { lines: string[]; last: string } {
	const lines: string[] = [];
	let last = start;
	for (const node of nodes) {
		const held: unknown = node;
		if (isCall(held)) {
			const called = writer.calls.find((fn) => fn.id === held.function);
			const first = called?.parameters[0];
			const input =
				held.input === undefined || held.input === null
					? last
					: python(held.input);
			writer.used.add("run_function");
			const args = [
				snake(called?.name ?? held.function),
				...(first?.type === "Network" ? [input] : []),
				...Object.entries(held.arguments ?? {}).map(([key, value]) =>
					called?.parameters.find((parameter) => parameter.name === key)
						?.type === "float"
						? `${key}=${asFloat(value)}`
						: keyword(key, value),
				),
				`id=${quote(held.id)}`,
			];
			lines.push(
				...call(indent, `${outputName(held.id)} = `, "run_function", args),
			);
			last = outputName(held.id);
			continue;
		}
		if (node.kind === "step") {
			const name =
				FUNCTIONS[node.step] ?? node.step.split(".").at(-1) ?? "step";
			writer.used.add(name);
			const input =
				node.input === undefined || node.input === null
					? last
					: python(node.input);
			const args = [
				input,
				...Object.entries(node.keywords ?? {}).map(([key, value]) =>
					keyword(key, value),
				),
				`id=${quote(node.id)}`,
			];
			lines.push(...call(indent, `${outputName(node.id)} = `, name, args));
			last = outputName(node.id);
		} else if (node.kind === "loop_until" || node.kind === "for_each") {
			const pass = `${snake(node.id)}_pass`;
			writer.used.add(node.kind);
			const args = [
				pass,
				`start=${last}`,
				node.kind === "loop_until"
					? `max_passes=${python(node.max_passes)}`
					: `items=${python(node.items)}`,
				...(node.kind === "loop_until" && node.on_limit === "continue"
					? ["on_limit=OnLimit.CONTINUE"]
					: []),
				`id=${quote(node.id)}`,
			];
			lines.push(...call(indent, `${outputName(node.id)} = `, node.kind, args));
			last = outputName(node.id);
			const body = writeBlock(node.body, "    ", "loop_input", writer, true);
			const header =
				node.kind === "loop_until"
					? `def ${pass}(loop_input: Network) -> Finished[Network] | NextPass[Network]:`
					: `def ${pass}(loop_input: Network, item: int) -> Network:`;
			writer.functions.push([
				header,
				...body.lines,
				`    return ${node.kind === "loop_until" ? `NextPass(${body.last})` : body.last}`,
			]);
		} else if (node.kind === "condition") {
			lines.push(`${indent}if ${python(node.condition)}:`);
			const then = writeBlock(node.then, `${indent}    `, last, writer, inPass);
			lines.push(
				...then.lines,
				`${indent}    ${outputName(node.id)} = ${then.last}`,
			);
			lines.push(`${indent}else:`);
			const otherwise = writeBlock(
				node.otherwise,
				`${indent}    `,
				last,
				writer,
				inPass,
			);
			lines.push(
				...otherwise.lines,
				`${indent}    ${outputName(node.id)} = ${otherwise.last}`,
			);
			last = outputName(node.id);
		} else if (inPass && node.kind === "finished_when") {
			lines.push(`${indent}if ${python(node.condition)}:`);
			lines.push(`${indent}    return Finished(${python(node.value)})`);
		}
	}
	return { lines, last };
}

/** The Python module for a form, as the fluent API would write it. */
export function generateCode(form: WorkflowForm): string {
	const writer: Writer = {
		functions: [],
		used: new Set(),
		calls: readWireFunctions(form),
	};
	const main = writeBlock(form.steps, "    ", "None", writer, false);
	for (const held of writer.calls) {
		const first = held.parameters[0];
		const body = writeBlock(
			held.steps,
			"    ",
			first?.type === "Network" ? first.name : "None",
			writer,
			false,
		);
		const parameters = held.parameters.map((parameter) => {
			const type = TYPES[parameter.type] ?? parameter.type;
			return parameter.default === undefined
				? `${parameter.name}: ${type}`
				: `${parameter.name}: ${type} = ${parameter.type === "float" ? asFloat(parameter.default) : python(parameter.default)}`;
		});
		writer.functions.push([
			`def ${snake(held.name)}(${parameters.join(", ")}) -> Network:`,
			...(body.lines.length > 0 ? body.lines : ["    pass"]),
			`    return ${held.result == null ? body.last : python(held.result)}`,
		]);
	}
	const parameters = form.variables.map((variable) => {
		const held = TYPES[variable.type] ?? variable.type;
		const annotated =
			variable.framework === undefined
				? held
				: `Annotated[${held}, OfFramework(${quote(variable.framework)})]`;
		return variable.default === undefined
			? `${variable.name}: ${annotated}`
			: `${variable.name}: ${annotated} = ${python(variable.default)}`;
	});
	const steps = [...writer.used]
		.filter(
			(name) =>
				name !== "loop_until" && name !== "for_each" && name !== "run_function",
		)
		.sort();
	const flow = [
		"Finished",
		"NextPass",
		"OfFramework",
		...(writer.used.has("for_each") ? ["for_each"] : []),
		...(writer.used.has("loop_until") ? ["loop_until"] : []),
		...(writer.used.has("run_function") ? ["run_function"] : []),
	];
	return [
		`# ${snake(form.name)}.py, generated by tz_ps_workflow`,
		"from typing import Annotated",
		"",
		"from tz_ps_conductor import Network",
		"from tz_ps_models import NetworkRef",
		`from tz_ps_workflow import ${flow.join(", ")}`,
		"from tz_ps_workflow.steps import (",
		...["Add", "OnInfeasible", "Scale", "Set", ...steps].map(
			(name) => `    ${name},`,
		),
		")",
		"",
		"",
		`def ${snake(form.name)}(`,
		...parameters.map((parameter) => `    ${parameter},`),
		") -> None:",
		...(main.lines.length > 0 ? main.lines : ["    pass"]),
		...writer.functions.flatMap((lines) => ["", "", ...lines]),
		"",
	].join("\n");
}
