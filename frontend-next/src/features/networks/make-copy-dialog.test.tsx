import type { NetworkCopy } from "@tz-ps-composer/sdk/generated/model/networkCopy";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { ProjectCreate } from "@tz-ps-composer/sdk/generated/model/projectCreate";
import {
	getCopyNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionResponseMock,
	getListAllNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
	getUpdateProjectMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { allProjectsQueryOptions } from "@/features/projects/utils";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

function network(project: string): NetworkSummary {
	return {
		project,
		name: "base",
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		version_id: "id2",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

const project = (name: string, daysAgo: number) =>
	getGetProjectResponseMock({
		name,
		network_count: 1,
		last_updated_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
	});

let sent: { from: string; data: NetworkCopy } | undefined;
let created: ProjectCreate[];

function home(source: string, projects: string[]) {
	server.use(
		getListProjectsMockHandler(
			page(projects.map((name, index) => project(name, index))),
		),
		getListAllNetworksMockHandler(page([network(source)])),
	);
}

beforeEach(() => {
	sent = undefined;
	created = [];
	home("gb", ["gb", "vn", "_unassigned"]);
	server.use(
		getListRunsMockHandler(page([])),
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
				getGetNetworkVersionResponseMock({
					version_id: "id1",
					version_number: 1,
					title: "Initial version",
				}),
			],
		}),
		getCopyNetworkMockHandler(async ({ request, params }) => {
			const data = await request.json();
			sent = { from: `${params.project}/${params.name}`, data };
			return getGetNetworkResponseMock({
				project: data.project,
				name: data.name,
			});
		}),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
				framework: "PyPSA",
				version_id: "id2",
			}),
		),
		getCreateProjectMockHandler(async ({ request }) => {
			const data = await request.json();
			created.push(data);
			return getGetProjectResponseMock({ name: data.name });
		}),
	);
});

async function openFromRow() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for base" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	await dialog.findByLabelText("Name");
	return { ...rendered, dialog };
}

test("a copy from a row proposes its project and name, and is made at the chosen version and opened", async () => {
	// Arrange
	const { dialog, router } = await openFromRow();
	expect(dialog.getByLabelText("Project")).toHaveTextContent("gb");
	expect(dialog.getByLabelText("Name")).toHaveValue("base · copy");
	const version = dialog.getByLabelText("From version");
	expect(version).toHaveTextContent("v2 · Current · Cheaper gas");
	expect(version).toHaveAccessibleDescription(
		"Copies that version's inputs. Drafts, results and History stay with the original.",
	);
	await userEvent.click(version);
	await userEvent.click(
		await screen.findByRole("option", { name: "v1 · Initial version" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(router.history.location.pathname).toBe(
			"/projects/gb/networks/base%20%C2%B7%20copy",
		),
	);
	expect(sent).toEqual({
		from: "gb/base",
		data: { project: "gb", name: "base · copy", version_id: "id1" },
	});
	expect(created).toEqual([]);
	expect(await screen.findByText("Copy saved")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Make a copy" })).toBeNull();
});

test("the project list leaves out Unassigned, and another project can be chosen", async () => {
	// Arrange
	const { dialog } = await openFromRow();
	await userEvent.click(dialog.getByLabelText("Project"));
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual(["gb", "vn"]);

	// Act
	await userEvent.click(screen.getByRole("option", { name: "vn" }));
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() => expect(sent?.data.project).toBe("vn"));
});

test("the store opens the same dialog from outside a row", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });

	// Act
	act(() => useMakeCopy.getState().open({ project: "gb", name: "base" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	expect(await dialog.findByLabelText("Name")).toHaveValue("base · copy");
});

test("opening another network over the first shows the second one's form", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });
	act(() => useMakeCopy.getState().open({ project: "vn", name: "peak" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	await dialog.findByLabelText("Name");
	act(() => useMakeCopy.getState().open({ project: "gb", name: "base" }));
	await userEvent.type(await dialog.findByLabelText("Name"), " edited");

	// Act
	act(() => useMakeCopy.getState().open({ project: "vn", name: "peak" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("Name")).toHaveValue("peak · copy"),
	);
	expect(dialog.getByLabelText("Project")).toHaveTextContent("vn");
});

test("a new project made before a copy that fails is read by Home, and the retry copies into it", async () => {
	// Arrange
	home("_unassigned", ["_unassigned"]);
	let projectReads = 0;
	let fail = true;
	server.use(
		getListProjectsMockHandler(() => {
			projectReads += 1;
			return page([project("_unassigned", 0)]);
		}),
		http.post("*/projects", async ({ request }) => {
			const data = (await request.json()) as ProjectCreate;
			created.push(data);
			return created.length === 1
				? HttpResponse.json(getGetProjectResponseMock({ name: data.name }), {
						status: 201,
					})
				: HttpResponse.json(
						{ status: 409, detail: "New Project 1 already exists." },
						{
							status: 409,
							headers: { "content-type": "application/problem+json" },
						},
					);
		}),
		http.post(
			"*/projects/_unassigned/networks/base\\:copy",
			async ({ request }) => {
				if (fail)
					return HttpResponse.json(
						{ status: 500, detail: "The copy could not be written." },
						{
							status: 500,
							headers: { "content-type": "application/problem+json" },
						},
					);
				const data = (await request.json()) as NetworkCopy;
				sent = { from: "_unassigned/base", data };
				return HttpResponse.json(
					getGetNetworkResponseMock({ project: data.project, name: data.name }),
					{ status: 201 },
				);
			},
		),
	);
	const { dialog } = await openFromRow();
	const readsBefore = projectReads;
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The copy could not be written.",
	);
	await waitFor(() => expect(projectReads).toBeGreaterThan(readsBefore));
	fail = false;

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() => expect(sent?.data.project).toBe("New Project 1"));
	expect(created).toEqual([
		{ name: "New Project 1" },
		{ name: "New Project 1" },
	]);
});

test("a project past the first page of 200 can still be chosen", async () => {
	// Arrange
	server.use(
		getListProjectsMockHandler(({ request }) => {
			const offset = Number(new URL(request.url).searchParams.get("offset"));
			const items =
				offset === 0
					? ["gb", ...Array.from({ length: 199 }, (_, i) => `p${i}`)]
					: ["zeta"];
			return {
				items: items.map((name, index) => project(name, index)),
				total: 201,
				limit: 200,
				offset,
			};
		}),
	);
	const { dialog } = await openFromRow();

	// Act
	await userEvent.click(dialog.getByLabelText("Project"));

	// Assert
	expect(await screen.findByRole("option", { name: "zeta" })).toBeVisible();
});

test("a copy of an Unassigned network with no other project proposes New Project 1 and creates it on submit", async () => {
	// Arrange
	home("_unassigned", ["_unassigned"]);
	const { dialog } = await openFromRow();
	expect(dialog.getByLabelText("Project")).toHaveTextContent("New Project 1");
	expect(created).toEqual([]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() =>
		expect(sent).toEqual({
			from: "_unassigned/base",
			data: {
				project: "New Project 1",
				name: "base · copy",
				version_id: "id2",
			},
		}),
	);
	expect(created).toEqual([{ name: "New Project 1" }]);
});

test("a copy of an Unassigned network proposes the project updated last", async () => {
	// Arrange
	home("_unassigned", ["_unassigned", "vn", "gb"]);

	// Act
	const { dialog } = await openFromRow();

	// Assert
	expect(dialog.getByLabelText("Project")).toHaveTextContent("vn");
});

test("a project can still be renamed after the copy dialog has been opened", async () => {
	// Arrange
	server.use(
		getUpdateProjectMockHandler(getGetProjectResponseMock({ name: "gb 2" })),
	);
	const { dialog } = await openFromRow();
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for gb" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Rename…" }),
	);
	const name = within(
		await screen.findByRole("dialog", { name: "Rename project" }),
	).getByLabelText("Name");
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "gb 2{Enter}");

	// Assert
	expect(await screen.findByText("Renamed to gb 2")).toBeVisible();
});

test("a taken name shows the server's refusal on the name field and keeps the dialog", async () => {
	// Arrange
	server.use(
		http.post("*/projects/gb/networks/base\\:copy", () =>
			HttpResponse.json(
				{ status: 409, detail: "gb already has a network named base · copy." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog } = await openFromRow();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb already has a network named base · copy.",
	);
	expect(dialog.getByLabelText("Name")).toBeInvalid();
});

test("a failed refetch of the projects keeps the form and what was typed", async () => {
	// Arrange
	const { dialog, queryClient } = await openFromRow();
	await userEvent.clear(dialog.getByLabelText("Name"));
	await userEvent.type(dialog.getByLabelText("Name"), "kept");
	server.use(
		http.get("*/projects", () =>
			HttpResponse.json({ status: 500, detail: "down" }, { status: 500 }),
		),
	);

	// Act
	await act(() =>
		queryClient.invalidateQueries({
			queryKey: allProjectsQueryOptions().queryKey,
		}),
	);
	await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

	// Assert
	expect(
		queryClient.getQueryState(allProjectsQueryOptions().queryKey)?.status,
	).toBe("error");
	expect(dialog.getByLabelText("Name")).toHaveValue("kept");
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("opening the same network at another version over a touched form proposes that version", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects" });
	act(() =>
		useMakeCopy
			.getState()
			.open({ project: "gb", name: "base", versionId: "id2" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Make a copy" }),
	);
	await userEvent.type(await dialog.findByLabelText("Name"), " edited");

	// Act
	act(() =>
		useMakeCopy
			.getState()
			.open({ project: "gb", name: "base", versionId: "id1" }),
	);

	// Assert
	await waitFor(() =>
		expect(dialog.getByLabelText("From version")).toHaveTextContent(
			"v1 · Initial version",
		),
	);
});

test("a taken name answered after the name changed shows the refusal, not on the new name", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		http.post("*/projects/gb/networks/base\\:copy", async () => {
			await answered;
			return HttpResponse.json(
				{ status: 409, detail: "gb already has a network named base · copy." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	const { dialog } = await openFromRow();
	const name = dialog.getByLabelText("Name");
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));
	await userEvent.clear(name);
	await userEvent.type(name, "renamed");

	// Act
	answer();

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb already has a network named base · copy.",
	);
	expect(name).toBeValid();
	expect(name).toHaveValue("renamed");
});

test("a version a run saved after the current one is listed above it, and the copy still proposes the current one", async () => {
	// Arrange
	server.use(
		getListNetworkVersionsMockHandler({
			items: [
				getGetNetworkVersionResponseMock({
					version_id: "id3",
					version_number: 3,
					title: "Solve results",
				}),
				getGetNetworkVersionResponseMock({
					version_id: "id2",
					version_number: 2,
					title: "Cheaper gas",
				}),
			],
		}),
	);
	const { dialog } = await openFromRow();
	expect(dialog.getByLabelText("From version")).toHaveTextContent(
		"v2 · Current · Cheaper gas",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Make a copy" }));

	// Assert
	await waitFor(() => expect(sent?.data.version_id).toBe("id2"));
});
