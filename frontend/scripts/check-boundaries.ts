import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const LAYERS = ["ui", "sdk", "lib", "features", "routes", "test"] as const;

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
	sdk: ["sdk"],
	lib: ["lib", "ui", "sdk"],
	features: ["features", "lib", "ui", "sdk"],
	routes: ["routes", "features", "lib", "ui", "sdk", "app", "outside"],
	app: ["app", "routes", "lib", "ui", "sdk", "outside"],
	test: ["app", "routes", "features", "lib", "ui", "sdk", "outside"],
};

const SDK_HAND_WRITTEN = ["client.ts", "bundle-spec.ts", "spec.ts"];

const UI_CLI_DIRECTORIES = ["components", "hooks", "lib"];

const UI_DATA_FETCHING_PACKAGES = ["@tanstack/react-query"];

const GRID_PACKAGE = /^ag-(grid|charts)-/;
const GRID_WRAPPER = "lib/data-grid";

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

		const inGridWrapper = toPosix(relative(src, file)).startsWith(
			`${GRID_WRAPPER}/`,
		);

		if (STYLESHEET.test(file)) {
			for (const { specifier, line } of cssImports(file)) {
				if (GRID_PACKAGE.test(specifier) && !inGridWrapper) {
					report(
						"grid-import",
						file,
						`ag-grid-* and ag-charts-* are imported only in src/${GRID_WRAPPER}: ${specifier} (line ${line})`,
					);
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
				if (GRID_PACKAGE.test(specifier) && !inGridWrapper) {
					report(
						"grid-import",
						file,
						`ag-grid-* and ag-charts-* are imported only in src/${GRID_WRAPPER}: ${where}`,
					);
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
	const styles = join(root, "src/ui/styles.css");
	const css = readIfExists(styles).replace(/\/\*[\s\S]*?\*\//g, "");
	if (!/^\s*@import\s+["']shadcn\/tailwind\.css["']/m.test(css)) {
		report(
			"styles-import",
			styles,
			'must keep @import "shadcn/tailwind.css"; generated components use its utilities',
		);
	}

	const setup = join(root, "src/test/setup.ts");
	if (!existsSync(setup) || !listensWithUnhandledError(parse(setup))) {
		report(
			"msw-unhandled",
			setup,
			'MSW must listen with onUnhandledRequest: "error"',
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
	const path = join(root, "tsconfig.json");
	const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
	if (error) {
		throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
	}
	const paths: Record<string, string[]> = config?.compilerOptions?.paths ?? {};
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

function parse(file: string) {
	const kind = /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
	return ts.createSourceFile(
		file,
		readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
		kind,
	);
}

function references(source: ts.SourceFile): Reference[] {
	const found: Reference[] = [];
	const add = (node: ts.Node | undefined) => {
		if (node && ts.isStringLiteralLike(node)) {
			found.push({ specifier: node.text, line: lineOf(source, node) });
		}
	};

	const visit = (node: ts.Node) => {
		if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
			add(node.moduleSpecifier);
		} else if (
			ts.isImportEqualsDeclaration(node) &&
			ts.isExternalModuleReference(node.moduleReference)
		) {
			add(node.moduleReference.expression);
		} else if (
			ts.isImportTypeNode(node) &&
			ts.isLiteralTypeNode(node.argument)
		) {
			add(node.argument.literal);
		} else if (ts.isCallExpression(node) && takesModulePath(node)) {
			add(node.arguments[0]);
		} else if (ts.isCallExpression(node) && isImportMetaGlob(node)) {
			const [argument] = node.arguments;
			const patterns =
				argument && ts.isArrayLiteralExpression(argument)
					? argument.elements
					: [argument];
			for (const pattern of patterns) {
				add(pattern);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function isImportMetaGlob(call: ts.CallExpression) {
	const callee = call.expression;
	return (
		ts.isPropertyAccessExpression(callee) &&
		callee.name.text === "glob" &&
		ts.isMetaProperty(callee.expression) &&
		callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword
	);
}

function takesModulePath(call: ts.CallExpression) {
	const callee = call.expression;
	if (callee.kind === ts.SyntaxKind.ImportKeyword) {
		return true;
	}
	if (ts.isIdentifier(callee)) {
		return callee.text === "require";
	}
	return (
		ts.isPropertyAccessExpression(callee) &&
		ts.isIdentifier(callee.expression) &&
		callee.expression.text === "vi" &&
		VITEST_PATH_METHODS.has(callee.name.text)
	);
}

function requestName(node: ts.Node): string | undefined {
	if (ts.isIdentifier(node)) {
		return namesValue(node) ? node.text : undefined;
	}
	if (
		(ts.isPropertyAccessExpression(node) ||
			ts.isElementAccessExpression(node)) &&
		ts.isIdentifier(node.expression) &&
		GLOBAL_OBJECTS.includes(node.expression.text)
	) {
		if (ts.isPropertyAccessExpression(node)) {
			return node.name.text;
		}
		if (ts.isStringLiteralLike(node.argumentExpression)) {
			return node.argumentExpression.text;
		}
	}
	if (
		ts.isBindingElement(node) &&
		ts.isObjectBindingPattern(node.parent) &&
		destructuresGlobalObject(node.parent.parent)
	) {
		return propertyName(
			node.propertyName ?? (ts.isIdentifier(node.name) ? node.name : undefined),
		);
	}
	return undefined;
}

function destructuresGlobalObject(declaration: ts.Node) {
	return (
		ts.isVariableDeclaration(declaration) &&
		declaration.initializer !== undefined &&
		ts.isIdentifier(declaration.initializer) &&
		GLOBAL_OBJECTS.includes(declaration.initializer.text)
	);
}

// `{ fetch }` names a declared property and reads the variable, so it is a value.
function namesValue(identifier: ts.Identifier) {
	const parent = identifier.parent as ts.Node & {
		name?: ts.Node;
		propertyName?: ts.Node;
	};
	return (
		ts.isShorthandPropertyAssignment(parent) ||
		(parent.name !== identifier && parent.propertyName !== identifier)
	);
}

function requestGlobals(source: ts.SourceFile): Reference[] {
	const found: Reference[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isTypeNode(node)) {
			return;
		}
		const name = requestName(node);
		if (name !== undefined && UI_REQUEST_GLOBALS.includes(name)) {
			found.push({ specifier: name, line: lineOf(source, node) });
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

function listensWithUnhandledError(source: ts.SourceFile) {
	const listens: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			ts.isIdentifier(node.expression.expression) &&
			node.expression.expression.text === "server" &&
			node.expression.name.text === "listen"
		) {
			listens.push(node);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return listens.length > 0 && listens.every(setsUnhandledRequestToError);
}

function setsUnhandledRequestToError(listen: ts.CallExpression) {
	const [options] = listen.arguments;
	if (options === undefined || !ts.isObjectLiteralExpression(options)) {
		return false;
	}
	let effective: string | undefined;
	for (const property of options.properties) {
		if (ts.isSpreadAssignment(property)) {
			effective = undefined;
		} else if (propertyName(property.name) === "onUnhandledRequest") {
			effective =
				ts.isPropertyAssignment(property) &&
				ts.isStringLiteralLike(property.initializer)
					? property.initializer.text
					: undefined;
		}
	}
	return effective === "error";
}

function propertyName(name: ts.PropertyName | undefined) {
	return name !== undefined &&
		(ts.isIdentifier(name) || ts.isStringLiteralLike(name))
		? name.text
		: undefined;
}

function lineOf(source: ts.SourceFile, node: ts.Node) {
	return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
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
