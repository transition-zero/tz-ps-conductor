import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND = resolve(fileURLToPath(import.meta.url), "../..");
const GRAMMAR = resolve(FRONTEND, "../contracts/grammar");
const OUTPUT = join(FRONTEND, "src/lib/expressions/generated");

const scratch = mkdtempSync(join(tmpdir(), "expression-grammar-"));
try {
	execFileSync(
		"antlr-ng",
		[
			"-Dlanguage=TypeScript",
			"--generate-listener",
			"false",
			"-o",
			scratch,
			"Expression.g4",
		],
		{ cwd: GRAMMAR, stdio: "inherit" },
	);
	rmSync(OUTPUT, { recursive: true, force: true });
	mkdirSync(OUTPUT, { recursive: true });
	for (const name of readdirSync(scratch).filter((file) =>
		file.endsWith(".ts"),
	)) {
		const source = readFileSync(join(scratch, name), "utf8");
		// tsconfig's strict options would fail the generated code; skipLibCheck covers
		// only declaration files.
		writeFileSync(join(OUTPUT, name), `// @ts-nocheck\n${source}`);
	}
	for (const table of ["messages.json", "functions.json"]) {
		copyFileSync(join(GRAMMAR, table), join(OUTPUT, table));
	}
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
console.log(`wrote ${OUTPUT}`);
