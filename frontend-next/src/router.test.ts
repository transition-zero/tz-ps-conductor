import { expect, test } from "vitest";
import { getRouter } from "./router";

test("/ resolves to the shell's index route", () => {
	const router = getRouter();

	expect(router.matchRoutes("/").at(-1)?.routeId).toBe("/_shell/");
});
