import { cpSync } from "node:fs";
import path from "node:path";

const desktop = path.join(import.meta.dirname, "..");
const from = path.join(desktop, "src", "settings-window");
const to = path.join(desktop, "dist", "settings-window");

cpSync(from, to, {
	recursive: true,
	filter: (source) => !/\.c?ts$/.test(source),
});
