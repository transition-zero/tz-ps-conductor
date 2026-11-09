import { spawn } from "node:child_process";
import { startServer } from "./server.ts";

// Playwright's webServer: a fresh backend, and `vite preview` proxying /api to it.
// Arguments pass through to `vite preview`.
const backend = await startServer();
const preview = spawn(
	"pnpm",
	["exec", "vite", "preview", ...process.argv.slice(2)],
	{
		env: { ...process.env, VITE_API_PROXY_TARGET: backend.url },
		stdio: "inherit",
	},
);

// Killing the preview fires its "exit" too, so only the first call stops anything.
let stopping: Promise<void> | undefined;
const stop = (code: number) => {
	stopping ??= (async () => {
		preview.kill("SIGTERM");
		await backend.stop();
		process.exit(code);
	})();
};
process.once("SIGTERM", () => stop(0));
process.once("SIGINT", () => stop(0));
preview.once("exit", (code) => stop(code ?? 1));
