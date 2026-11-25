// Seeds a running server with what the workflow editor's raise-gas example needs: a
// project "Demo" and the network "short-of-supply", whose one gas generator is 70 MW
// short of a 100 MW load. Raising the gas by 20 MW a pass solves on the fifth pass.
// `--with-workflow` also stores the raise-gas and top-up-gas workflows reading that network, for trying
// runs without building it in the editor first; one stored before is pointed at it. Writes nothing that is already there, so it is safe
// against a server whose start-up already seeded a Demo project of its own.
//
//   node scripts/seed-demo.ts [--with-workflow]   (API defaults to http://127.0.0.1:8080/api)

const API = process.env.API ?? "http://127.0.0.1:8080/api";
const PROJECT = "Demo";
const NETWORK = process.env.NETWORK ?? "short-of-supply";
const TIMESTEPS = Array.from(
	{ length: 24 },
	(_, hour) => `2030-01-01T${String(hour).padStart(2, "0")}:00`,
);

async function call(
	method: string,
	path: string,
	body?: unknown,
	headers: Record<string, string> = {},
) {
	const response = await fetch(`${API}${path}`, {
		method,
		headers: { "Content-Type": "application/json", ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await response.text();
	return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

function expect(answer: { status: number; body: unknown }, ...ok: number[]) {
	if (!ok.includes(answer.status))
		throw new Error(`${answer.status}: ${JSON.stringify(answer.body)}`);
	return answer;
}

expect(await call("POST", "/projects", { name: PROJECT }), 201, 409);
console.log(`project ${PROJECT}`);

const created = await call("POST", `/projects/${PROJECT}/networks`, {
	name: NETWORK,
	framework: "pypsa",
	timesteps: TIMESTEPS,
	description: "One bus whose gas generator is too small for its load.",
});
expect(created, 201, 409);
if (created.status === 201) {
	expect(
		await call(
			"POST",
			`/projects/${PROJECT}/networks/${NETWORK}/components:batch`,
			{
				title: "A bus, its load and a small gas generator",
				operations: [
					{ op: "create", type: "buses", name: "bus", body: {} },
					{
						op: "create",
						type: "loads",
						name: "demand",
						body: { bus: "bus", p_set: 100 },
					},
					{
						op: "create",
						type: "generators",
						name: "gas",
						body: { bus: "bus", p_nom: 30, marginal_cost: 50, carrier: "gas" },
					},
				],
			},
			{ "If-Match": `"${created.body.version_id}"` },
		),
		200,
		201,
	);
}
console.log(`network ${PROJECT}/${NETWORK}`);

if (process.argv.includes("--with-workflow")) {
	const body = {
		title: "Raise gas until feasible",
		description:
			"Adds 20 MW of gas a pass until the network solves, then saves it.",
		workflow: {
			name: "raise-gas",
			variables: [
				{
					name: "base",
					type: "NetworkRef",
					framework: "pypsa",
					default: { project: PROJECT, name: NETWORK },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
				{
					kind: "loop_until",
					id: "raise-loop",
					max_passes: 10,
					on_limit: "stop",
					body: [
						{
							kind: "step",
							id: "solve",
							step: "workflow.solve",
							keywords: { on_infeasible: "continue" },
						},
						{
							kind: "finished_when",
							condition: { $output: "solve", attributes: ["is_feasible"] },
							value: { $output: "solve", attributes: ["network"] },
						},
						{
							kind: "step",
							id: "raise",
							step: "workflow.change",
							input: { $loop_input: {} },
							keywords: {
								component_type: "Generator",
								name: "gas",
								p_nom: { $add: 20 },
							},
						},
					],
				},
				{
					kind: "step",
					id: "save",
					step: "workflow.save",
					keywords: { as_new_version_of: { $var: "base" } },
				},
			],
		},
	};
	const topUp = {
		title: "Top up gas with a function",
		description:
			"Calls one function twice: for a head start, then in each pass of the loop.",
		workflow: {
			name: "top-up-gas",
			variables: body.workflow.variables,
			functions: [
				{
					id: "add-gas",
					name: "add-gas",
					parameters: [
						{ name: "net", type: "Network" },
						{ name: "mw", type: "float", default: 10 },
					],
					steps: [
						{
							kind: "step",
							id: "add-gas-change",
							step: "workflow.change",
							keywords: {
								component_type: "Generator",
								name: "gas",
								p_nom: { $add: { $param: "mw" } },
							},
						},
					],
					result: { $output: "add-gas-change" },
				},
			],
			steps: [
				{
					kind: "step",
					id: "load",
					step: "workflow.load",
					input: { $var: "base" },
				},
				{
					kind: "call",
					id: "head-start",
					function: "add-gas",
					arguments: { mw: 10 },
				},
				{
					kind: "loop_until",
					id: "top-up-loop",
					max_passes: 10,
					on_limit: "stop",
					body: [
						{
							kind: "step",
							id: "top-up-solve",
							step: "workflow.solve",
							keywords: { on_infeasible: "continue" },
						},
						{
							kind: "finished_when",
							condition: {
								$output: "top-up-solve",
								attributes: ["is_feasible"],
							},
							value: { $output: "top-up-solve", attributes: ["network"] },
						},
						{
							kind: "call",
							id: "top-up",
							function: "add-gas",
							input: { $loop_input: {} },
							arguments: { mw: 20 },
						},
					],
				},
				{
					kind: "step",
					id: "save",
					step: "workflow.save",
					keywords: { as_new_version_of: { $var: "base" } },
				},
			],
		},
	};
	for (const seed of [body, topUp]) {
		const name = seed.workflow.name;
		const stored = await call("POST", `/projects/${PROJECT}/workflows`, seed);
		expect(stored, 201, 409);
		if (stored.status === 409) {
			// One stored before reads the network it was given then, which a run has since
			// made feasible: point its input at this one, as a new version.
			const current = expect(
				await call("GET", `/projects/${PROJECT}/workflows/${name}`),
				200,
			);
			expect(
				await call("PUT", `/projects/${PROJECT}/workflows/${name}`, seed, {
					"If-Match": `"${(current.body as { version: { version_id: string } }).version.version_id}"`,
				}),
				200,
			);
		}
		console.log(`workflow ${name}, reading ${NETWORK}`);
	}
}

export {};
