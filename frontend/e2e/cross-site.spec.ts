import { expect, test } from "@playwright/test";

const api = "http://127.0.0.1:8765";
const attacker = "http://attacker.localhost:4174";

// Chrome asks before a page reaches a loopback address, and without the grant it blocks
// these requests itself, so the server would never see them. Other browsers do not ask,
// and a user can grant it, so the server must refuse them on its own.
test.use({ permissions: ["local-network-access"] });

test("a page on another site can neither post a form nor upload a file to the server", async ({
	page,
	request,
}) => {
	// Arrange
	const project = `cross-site-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	expect(
		(await request.post("/api/projects", { data: { name: project } })).status(),
	).toBe(201);
	const importUrl = `${api}/api/projects/${project}/networks:import?name=uploaded&format=pypsa-netcdf`;
	await page.route(`${attacker}/**`, (route) =>
		route.fulfill({
			contentType: "text/html",
			body: `<!doctype html>
<form method="post" action="${api}/api/projects">
	<input name="name" value="${project}-form">
</form>
<script>
	window.upload = () => {
		const form = new FormData();
		form.append("file", new Blob(["not a network"]), "network.nc");
		return fetch(${JSON.stringify(importUrl)}, { method: "POST", mode: "no-cors", body: form });
	};
</script>`,
		}),
	);
	await page.goto(`${attacker}/`);

	// Act
	const uploaded = page.waitForResponse((response) =>
		response.url().startsWith(`${api}/api/projects/${project}/networks:import`),
	);
	await page.evaluate(() =>
		(window as unknown as { upload: () => Promise<unknown> }).upload(),
	);
	const posted = page.waitForResponse(`${api}/api/projects`);
	await page.locator("form").evaluate((form: HTMLFormElement) => form.submit());

	// Assert
	expect((await uploaded).status()).toBe(403);
	expect((await posted).status()).toBe(403);
	const networks = await request.get(`/api/projects/${project}/networks`);
	expect((await networks.json()).items).toEqual([]);
	const created = await request.get(`/api/projects/${project}-form`);
	expect(created.status()).toBe(404);
});
