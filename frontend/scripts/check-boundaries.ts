import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type Node, type Program, parseSync, visitorKeys } from "oxc-parser";

const LAYERS = [
	"ui",
	"ui-toolkit",
	"sdk",
	"lib",
	"features",
	"routes",
	"test",
] as const;

type Layer = (typeof LAYERS)[number] | "app";

type Target = Layer | "outside" | "unknown";

export type Rule =
	| "layer"
	| "test-import"
	| "unknown-layer"
	| "sdk-hand-written"
	| "ui-layout"
	| "ui-data-fetching"
	| "grid-import"
	| "primitive-import"
	| "toast-import"
	| "chart-import"
	| "styles-import"
	| "msw-unhandled"
	| "react-is";

export interface Violation {
	rule: Rule;
	file: string;
	detail: string;
}

// `app` is the files directly in src/: main.tsx, router.tsx, routeTree.gen.ts.
// `test` is not listed as a target anywhere: only test files may import it.
const MAY_IMPORT: Record<Layer, readonly Target[]> = {
	ui: ["ui"],
	"ui-toolkit": ["ui-toolkit"],
	sdk: ["sdk"],
	lib: ["lib", "ui", "ui-toolkit", "sdk"],
	features: ["features", "lib", "ui", "ui-toolkit", "sdk"],
	routes: [
		"routes",
		"features",
		"lib",
		"ui",
		"ui-toolkit",
		"sdk",
		"app",
		"outside",
	],
	app: ["app", "routes", "lib", "ui", "ui-toolkit", "sdk", "outside"],
	test: [
		"app",
		"routes",
		"features",
		"lib",
		"ui",
		"ui-toolkit",
		"sdk",
		"outside",
	],
};

const SDK_HAND_WRITTEN = ["client.ts"];

const UI_CLI_DIRECTORIES = ["components", "hooks", "lib"];

const UI_DATA_FETCHING_PACKAGES = ["@tanstack/react-query"];

// A package imported only under its wrappers' directories. The old src/ui keeps the
// primitives until it is deleted, and the two run files name a Base UI type only. The
// toolkit's toast is Base UI's, so sonner is confined to the old code: the files below
// already call it, and the list only shrinks.
const CONFINED = [
	{
		rule: "grid-import",
		names: "ag-grid-* and ag-charts-*",
		package: /^ag-(grid|charts)-/,
		wrappers: ["lib/data-grid", "ui-toolkit"],
		except: [],
	},
	{
		rule: "chart-import",
		names: "uplot",
		package: /^uplot(\/|$)/,
		wrappers: ["lib/chart"],
		except: [],
	},
	{
		rule: "primitive-import",
		names: "@base-ui/react",
		package: /^@base-ui\/react(\/|$)/,
		wrappers: ["ui-toolkit", "ui"],
		except: [
			"features/runs/run-log-preview.tsx",
			"features/runs/run-status.tsx",
		],
	},
	{
		rule: "primitive-import",
		names: "cmdk and react-resizable-panels",
		package: /^(cmdk|react-resizable-panels)(\/|$)/,
		wrappers: ["ui-toolkit", "ui"],
		except: [],
	},
	{
		rule: "primitive-import",
		names: "lucide-react",
		package: /^lucide-react(\/|$)/,
		wrappers: ["ui-toolkit"],
		except: [],
	},
	{
		rule: "toast-import",
		names: "sonner",
		package: /^sonner(\/|$)/,
		wrappers: ["ui"],
		except: [
			"features/components/add/add-component-sheet.tsx",
			"features/components/component-type-grid-page.tsx",
			"features/components/delete/use-delete-components.ts",
			"features/components/draft/store.ts",
			"features/components/grid/bulk-edit.tsx",
			"features/components/import/import-dialog.tsx",
			"features/components/rebase/rebase-dialog.tsx",
			"features/components/save/save-dialog.tsx",
			"features/components/save/saved-toast.tsx",
			"features/forms/problem.ts",
			"features/networks/copy-network.tsx",
			"features/networks/delete-network-dialog.tsx",
			"features/networks/destination-project.tsx",
			"features/networks/edit-constraint-dialog.tsx",
			"features/networks/edit-time-axis-dialog.tsx",
			"features/networks/import-networks-dialog.tsx",
			"features/networks/latest-run.tsx",
			"features/networks/network-constraints.tsx",
			"features/networks/network-drop.tsx",
			"features/networks/network-page.tsx",
			"features/networks/new-network-dialog.tsx",
			"features/networks/run-network.tsx",
			"features/projects/delete-project-dialog.tsx",
			"features/projects/new-project-dialog.tsx",
			"features/runs/cancel-run.tsx",
			"features/runs/copy-button.tsx",
			"features/runs/download-results.tsx",
			"features/runs/solver-output.tsx",
			"features/series/copy-series-dialog.tsx",
			"features/series/import-sheet-dialog.tsx",
			"features/series/load-series-dialog.tsx",
			"features/series/series-draft-bar.tsx",
			"features/series/series-draft-store.ts",
			"features/series/series-sheet.tsx",
			"features/shell/window-drop.tsx",
			"features/versions/restore-dialog.tsx",
			"lib/data-grid/clipboard.ts",
			"lib/data-grid/data-grid.tsx",
			"lib/progress-toast.ts",
			"test/setup.ts",
		],
	},
] as const;

const UI_REQUEST_GLOBALS = ["fetch", "XMLHttpRequest"];
const GLOBAL_OBJECTS = ["window", "globalThis", "self"];

const VITEST_PATH_METHODS = new Set([
	"mock",
	"doMock",
	"unmock",
	"doUnmock",
	"importActual",
	"importMock",
]);

const SOURCE = /\.[cm]?[jt]sx?$/;
const STYLESHEET = /\.css$/;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

interface Reference {
	specifier: string;
	line: number;
}

interface Source {
	program: Program;
	text: string;
}

type Enter = (
	node: Node,
	key: string | undefined,
	ancestors: readonly Node[],
) => boolean;

interface Alias {
	prefix: string;
	target: string;
	wildcard: boolean;
}

export function checkBoundaries(root: string): Violation[] {
	const src = join(root, "src");
	const aliases = readAliases(root);
	const violations: Violation[] = [];
	const report = (rule: Rule, file: string, detail: string) =>
		violations.push({ rule, file: toPosix(relative(root, file)), detail });

	for (const file of walk(src)) {
		const layer = layerOf(src, file);
		const segments = relative(src, file).split(sep);

		if (layer === "unknown") {
			report(
				"unknown-layer",
				file,
				`src/${segments[0]} is not a layer: ${LAYERS.join(", ")}`,
			);
			continue;
		}

		if (layer === "sdk" && segments[1] !== "generated") {
			const name = segments.slice(1).join("/");
			if (!SDK_HAND_WRITTEN.includes(name) && !TEST_FILE.test(name)) {
				report(
					"sdk-hand-written",
					file,
					`only ${SDK_HAND_WRITTEN.join(", ")} are hand-written in src/sdk; the rest is generated`,
				);
			}
		}

		if (layer === "ui" && !isUiCliPath(segments.slice(1))) {
			report(
				"ui-layout",
				file,
				`src/ui holds styles.css and flat ${UI_CLI_DIRECTORIES.join("/, ")}/ from the shadcn CLI`,
			);
		}

		const inside = toPosix(relative(src, file));
		const confinedHere = CONFINED.filter(
			({ wrappers, except }) =>
				!wrappers.some((wrapper) => inside.startsWith(`${wrapper}/`)) &&
				!(except as readonly string[]).includes(inside),
		);

		if (STYLESHEET.test(file)) {
			for (const { specifier, line } of cssImports(file)) {
				for (const {
					rule,
					names,
					package: pattern,
					wrappers,
				} of confinedHere) {
					if (pattern.test(specifier)) {
						report(
							rule,
							file,
							`${names} are imported only in ${wrappers.map((wrapper) => `src/${wrapper}`).join(", ")}: ${specifier} (line ${line})`,
						);
					}
				}
			}
			continue;
		}

		if (!SOURCE.test(file) || layer === "outside") {
			continue;
		}

		const isTest = TEST_FILE.test(file);
		const source = parse(file);

		for (const { specifier, line } of references(source)) {
			const where = `${specifier} (line ${line})`;
			const resolved = resolveSpecifier(specifier, file, root, aliases);

			if (resolved === undefined) {
				if (layer === "ui" && isPackage(specifier, UI_DATA_FETCHING_PACKAGES)) {
					report("ui-data-fetching", file, `ui fetches no data: ${where}`);
				}
				for (const {
					rule,
					names,
					package: pattern,
					wrappers,
				} of confinedHere) {
					if (pattern.test(specifier)) {
						report(
							rule,
							file,
							`${names} are imported only in ${wrappers.map((wrapper) => `src/${wrapper}`).join(", ")}: ${where}`,
						);
					}
				}
				continue;
			}

			const target = layerOf(src, resolved);
			if (target === "test") {
				if (layer !== "test" && !isTest) {
					report("test-import", file, `only tests import src/test: ${where}`);
				}
				continue;
			}
			if (!MAY_IMPORT[layer].includes(target)) {
				report(
					"layer",
					file,
					`${layer} may not import ${target === "outside" ? "outside src" : target}: ${where}`,
				);
			}
		}

		if (layer === "ui") {
			for (const { specifier, line } of requestGlobals(source)) {
				report(
					"ui-data-fetching",
					file,
					`ui fetches no data: ${specifier} (line ${line})`,
				);
			}
		}
	}

	checkInvariants(root, report);

	return violations.sort(
		(a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule),
	);
}

function checkInvariants(
	root: string,
	report: (rule: Rule, file: string, detail: string) => void,
) {
	for (const styles of ["src/ui/styles.css", "src/ui-toolkit/styles.css"]) {
		const css = readIfExists(join(root, styles)).replace(
			/\/\*[\s\S]*?\*\//g,
			"",
		);
		if (!/^\s*@import\s+["']shadcn\/tailwind\.css["']/m.test(css)) {
			report(
				"styles-import",
				join(root, styles),
				'must keep @import "shadcn/tailwind.css"; generated components use its utilities',
			);
		}
	}

	const setup = join(root, "src/test/setup.ts");
	if (!existsSync(setup) || !listensWithUnhandledError(parse(setup))) {
		report(
			"msw-unhandled",
			setup,
			'MSW must listen with onUnhandledFrame: "error"',
		);
	}

	const manifest = join(root, "package.json");
	const pkg = JSON.parse(readIfExists(manifest) || "{}");
	const deps: Record<string, string> = {
		...pkg.dependencies,
		...pkg.devDependencies,
	};
	const reactIsMajor = major(deps["react-is"]);
	if (
		deps.recharts !== undefined &&
		(reactIsMajor === undefined || reactIsMajor !== major(deps.react))
	) {
		report(
			"react-is",
			manifest,
			`recharts needs react-is at React's major version (react ${deps.react}, react-is ${deps["react-is"] ?? "missing"})`,
		);
	}
}

function layerOf(src: string, file: string): Target {
	const rel = relative(src, file);
	if (rel.startsWith("..") || rel === "") {
		return "outside";
	}
	const segments = rel.split(sep);
	const first = segments[0] as Layer;
	if ((LAYERS as readonly string[]).includes(first)) {
		return first;
	}
	return segments.length === 1 ? "app" : "unknown";
}

function isUiCliPath(segments: string[]) {
	if (segments.length === 1) {
		return segments[0] === "styles.css";
	}
	const [directory] = segments;
	return (
		segments.length === 2 &&
		directory !== undefined &&
		UI_CLI_DIRECTORIES.includes(directory)
	);
}

function readAliases(root: string): Alias[] {
	const config = readJsonc(join(root, "tsconfig.json")) as
		| { compilerOptions?: { paths?: Record<string, string[]> } }
		| undefined;
	const paths = config?.compilerOptions?.paths ?? {};
	return Object.entries(paths).flatMap(([key, [first]]) => {
		if (first === undefined) {
			return [];
		}
		const wildcard = key.endsWith("*");
		return [
			{
				prefix: wildcard ? key.slice(0, -1) : key,
				target: resolve(root, wildcard ? first.slice(0, -1) : first),
				wildcard,
			},
		];
	});
}

// JSONC's comments and trailing commas are legal in a JavaScript expression. The
// newline keeps a closing line comment from swallowing the parenthesis.
function readJsonc(file: string): unknown {
	const { program, errors } = parseSync(
		file,
		`(${readFileSync(file, "utf8")}\n)`,
		{ lang: "js", preserveParens: false },
	);
	const [statement] = program.body;
	if (
		errors.length > 0 ||
		program.body.length !== 1 ||
		statement?.type !== "ExpressionStatement"
	) {
		throw new Error(`${file}: ${errors[0]?.message ?? "not JSON"}`);
	}
	return jsonValue(statement.expression, file);
}

function jsonValue(node: Node | null, file: string): unknown {
	switch (node?.type) {
		case "Literal":
			return node.value;
		case "ArrayExpression":
			return node.elements.map((element) => jsonValue(element, file));
		case "ObjectExpression":
			return Object.fromEntries(
				node.properties.map((property) => {
					const name =
						property.type === "Property" ? propertyName(property) : undefined;
					if (property.type !== "Property" || name === undefined) {
						throw new Error(`${file}: not JSON`);
					}
					return [name, jsonValue(property.value, file)];
				}),
			);
		default:
			throw new Error(`${file}: not JSON`);
	}
}

function resolveSpecifier(
	specifier: string,
	from: string,
	root: string,
	aliases: Alias[],
): string | undefined {
	if (specifier.startsWith("./") || specifier.startsWith("../")) {
		return resolve(dirname(from), specifier);
	}
	if (specifier.startsWith("/")) {
		return join(root, specifier);
	}
	for (const { prefix, target, wildcard } of aliases) {
		if (wildcard ? specifier.startsWith(prefix) : specifier === prefix) {
			return join(target, specifier.slice(prefix.length));
		}
	}
	return undefined;
}

function isPackage(specifier: string, packages: string[]) {
	return packages.some(
		(name) => specifier === name || specifier.startsWith(`${name}/`),
	);
}

function parse(file: string): Source {
	const text = readFileSync(file, "utf8");
	const { program, errors } = parseSync(file, text, {
		lang: /x$/.test(file) ? "tsx" : "ts",
	});
	if (errors.length > 0) {
		throw new Error(`${file}: ${errors[0]?.message}`);
	}
	return { program, text };
}

function traverse(
	node: Node,
	enter: Enter,
	key?: string,
	ancestors: Node[] = [],
) {
	if (!enter(node, key, ancestors)) {
		return;
	}
	ancestors.push(node);
	for (const childKey of visitorKeys[node.type] ?? []) {
		const child = (node as unknown as Record<string, unknown>)[childKey];
		for (const each of Array.isArray(child) ? child : [child]) {
			if (isNode(each)) {
				traverse(each, enter, childKey, ancestors);
			}
		}
	}
	ancestors.pop();
}

function isNode(value: unknown): value is Node {
	return typeof value === "object" && value !== null && "type" in value;
}

function references({ program, text }: Source): Reference[] {
	const found: Reference[] = [];
	const add = (node: Node | null | undefined) => {
		const specifier = stringValue(node);
		if (node && specifier !== undefined) {
			found.push({ specifier, line: lineOf(text, node) });
		}
	};

	traverse(program, (node) => {
		switch (node.type) {
			case "ImportDeclaration":
			case "ExportNamedDeclaration":
			case "ExportAllDeclaration":
			case "ImportExpression":
			case "TSImportType":
				add(node.source);
				break;
			case "TSExternalModuleReference":
				add(node.expression);
				break;
			case "CallExpression":
				if (takesModulePath(node.callee)) {
					add(node.arguments[0]);
				} else if (isImportMetaGlob(node.callee)) {
					const [argument] = node.arguments;
					const patterns =
						argument?.type === "ArrayExpression"
							? argument.elements
							: [argument];
					for (const pattern of patterns) {
						add(pattern);
					}
				}
				break;
		}
		return true;
	});
	return found;
}

function isImportMetaGlob(callee: Node) {
	return (
		callee.type === "MemberExpression" &&
		!callee.computed &&
		callee.property.type === "Identifier" &&
		callee.property.name === "glob" &&
		callee.object.type === "MetaProperty" &&
		callee.object.meta.name === "import"
	);
}

function takesModulePath(callee: Node) {
	if (callee.type === "Identifier") {
		return callee.name === "require";
	}
	return (
		callee.type === "MemberExpression" &&
		!callee.computed &&
		callee.object.type === "Identifier" &&
		callee.object.name === "vi" &&
		callee.property.type === "Identifier" &&
		VITEST_PATH_METHODS.has(callee.property.name)
	);
}

function requestName(
	node: Node,
	key: string | undefined,
	ancestors: readonly Node[],
): string | undefined {
	if (node.type === "Identifier") {
		return namesValue(key, ancestors) ? node.name : undefined;
	}
	if (
		node.type === "MemberExpression" &&
		node.object.type === "Identifier" &&
		GLOBAL_OBJECTS.includes(node.object.name)
	) {
		if (node.computed) {
			return stringValue(node.property);
		}
		return node.property.type === "Identifier" ? node.property.name : undefined;
	}
	const pattern = ancestors.at(-1);
	const declarator = ancestors.at(-2);
	if (
		node.type === "Property" &&
		pattern?.type === "ObjectPattern" &&
		declarator?.type === "VariableDeclarator" &&
		declarator.init?.type === "Identifier" &&
		GLOBAL_OBJECTS.includes(declarator.init.name)
	) {
		return propertyName(node);
	}
	return undefined;
}

// An identifier under one of these keys declares or names something; it reads no value.
const NAMING_KEYS: Record<string, readonly string[]> = {
	VariableDeclarator: ["id"],
	FunctionDeclaration: ["id", "params"],
	FunctionExpression: ["id", "params"],
	ArrowFunctionExpression: ["params"],
	ClassDeclaration: ["id"],
	ClassExpression: ["id"],
	CatchClause: ["param"],
	ArrayPattern: ["elements"],
	AssignmentPattern: ["left"],
	RestElement: ["argument"],
	ImportSpecifier: ["imported", "local"],
	ImportDefaultSpecifier: ["local"],
	ImportNamespaceSpecifier: ["local"],
	ExportSpecifier: ["local", "exported"],
	ExportAllDeclaration: ["exported"],
	LabeledStatement: ["label"],
	BreakStatement: ["label"],
	ContinueStatement: ["label"],
	MetaProperty: ["meta", "property"],
	TSEnumMember: ["id"],
	TSModuleDeclaration: ["id"],
	TSImportEqualsDeclaration: ["id"],
	TSParameterProperty: ["parameter"],
};

const KEYED_MEMBERS = new Set([
	"MemberExpression",
	"Property",
	"MethodDefinition",
	"PropertyDefinition",
	"AccessorProperty",
]);

// `{ fetch }` in an object literal names a property and reads the variable: its
// `value` is a value, while in a pattern the same `value` is a binding.
function namesValue(key: string | undefined, ancestors: readonly Node[]) {
	const parent = ancestors.at(-1);
	if (parent === undefined || key === undefined) {
		return true;
	}
	if (
		KEYED_MEMBERS.has(parent.type) &&
		"computed" in parent &&
		!parent.computed &&
		(key === "key" || key === "property")
	) {
		return false;
	}
	if (
		parent.type === "Property" &&
		ancestors.at(-2)?.type === "ObjectPattern"
	) {
		return key !== "value";
	}
	return !NAMING_KEYS[parent.type]?.includes(key);
}

// The TypeScript nodes that carry a runtime value. Every other `TS*` node is a type.
const TS_VALUE_NODES = new Set([
	"TSAsExpression",
	"TSSatisfiesExpression",
	"TSNonNullExpression",
	"TSTypeAssertion",
	"TSInstantiationExpression",
	"TSEnumDeclaration",
	"TSEnumBody",
	"TSEnumMember",
	"TSModuleDeclaration",
	"TSModuleBlock",
	"TSExportAssignment",
	"TSParameterProperty",
]);

function requestGlobals({ program, text }: Source): Reference[] {
	const found: Reference[] = [];
	traverse(program, (node, key, ancestors) => {
		if (node.type.startsWith("TS") && !TS_VALUE_NODES.has(node.type)) {
			return false;
		}
		const name = requestName(node, key, ancestors);
		if (name !== undefined && UI_REQUEST_GLOBALS.includes(name)) {
			found.push({ specifier: name, line: lineOf(text, node) });
			return false;
		}
		return true;
	});
	return found;
}

function listensWithUnhandledError({ program }: Source) {
	const options: (Node | undefined)[] = [];
	traverse(program, (node) => {
		if (
			node.type === "CallExpression" &&
			node.callee.type === "MemberExpression" &&
			!node.callee.computed &&
			node.callee.object.type === "Identifier" &&
			node.callee.object.name === "server" &&
			node.callee.property.type === "Identifier" &&
			node.callee.property.name === "listen"
		) {
			options.push(node.arguments[0]);
		}
		return true;
	});
	return options.length > 0 && options.every(setsUnhandledFrameToError);
}

function setsUnhandledFrameToError(options: Node | undefined) {
	if (options?.type !== "ObjectExpression") {
		return false;
	}
	let effective: string | undefined;
	for (const property of options.properties) {
		if (property.type === "SpreadElement") {
			effective = undefined;
		} else if (propertyName(property) === "onUnhandledFrame") {
			effective =
				property.method || property.shorthand
					? undefined
					: stringValue(property.value);
		}
	}
	return effective === "error";
}

function propertyName(property: Extract<Node, { type: "Property" }>) {
	if (property.computed) {
		return undefined;
	}
	return property.key.type === "Identifier"
		? property.key.name
		: stringValue(property.key);
}

function stringValue(node: Node | null | undefined) {
	if (node?.type === "Literal") {
		return typeof node.value === "string" ? node.value : undefined;
	}
	if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked ?? undefined;
	}
	return undefined;
}

function lineOf(text: string, node: Node) {
	return text.slice(0, node.start).split("\n").length;
}

function walk(dir: string): string[] {
	if (!existsSync(dir)) {
		return [];
	}
	return readdirSync(dir, { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

function cssImports(file: string): Reference[] {
	const css = readFileSync(file, "utf8").replace(
		/\/\*[\s\S]*?\*\//g,
		(comment) => comment.replace(/[^\n]/g, " "),
	);
	return [...css.matchAll(CSS_IMPORT)].map((match) => ({
		specifier: match[1] ?? "",
		line: css.slice(0, match.index).split("\n").length,
	}));
}

function readIfExists(file: string) {
	return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function major(range: string | undefined) {
	return range?.match(/\d+/)?.[0];
}

function toPosix(path: string) {
	return path.split(sep).join("/");
}

if (
	process.argv[1] !== undefined &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
	const violations = checkBoundaries(root);
	for (const { rule, file, detail } of violations) {
		console.error(`${file}  [${rule}]  ${detail}`);
	}
	if (violations.length > 0) {
		console.error(
			`\n${violations.length} boundary violation(s). The rules are in frontend/CLAUDE.md.`,
		);
		process.exit(1);
	}
	console.log("Layer boundaries hold.");
}
