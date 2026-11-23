import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import {
	iberia,
	uniqueName,
	writeConstraints,
	writeDerivedValues,
} from "./support/seed";
import { applyTheme, expectScreen, type Theme } from "./support/visual";

const networkUrl = (project: string, network: string) =>
	`/projects/${encodeURIComponent(project)}/networks/${encodeURIComponent(network)}`;

const WIND_SHARE = {
	name: "Wind share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)',
};

// Wraps at every width the dialog takes, and holds characters outside the Basic
// Multilingual Plane, which the textarea counts as two units each.
const LONG =
	'sum(Generator[carrier="wind"].p) + sum(Generator[name="🌞 solar 𝒳 farm"].p) + sum(Generator[carrier="gas"].p) + sum(Generator[carrier="hydro"].p) <= 0.9 * sum(Load.p_set) + 𝒳' as const;

async function openAddConstraint(page: Page) {
	await page.getByRole("button", { name: "Add constraint" }).click();
	const dialog = page.getByRole("dialog", { name: "Add constraint" });
	return { dialog, box: dialog.getByLabel("Expression") };
}

// Shows one layer of the field alone, in one ink, so the two can be compared pixel
// for pixel: the textarea's own text, or the overlay's.
async function showLayer(field: Locator, layer: "textarea" | "overlay") {
	await field.evaluate((wrapper, shown) => {
		const area = wrapper.querySelector("textarea") as HTMLElement;
		const overlay = wrapper.querySelector("[aria-hidden]") as HTMLElement;
		const ink = getComputedStyle(overlay).color;
		for (const span of overlay.querySelectorAll<HTMLElement>("[data-syntax]")) {
			span.style.color = "inherit";
		}
		for (const mark of overlay.querySelectorAll<HTMLElement>(
			"[data-testid=expression-underline]",
		)) {
			mark.style.textDecoration = "none";
		}
		overlay.style.visibility = shown === "overlay" ? "visible" : "hidden";
		area.style.color = shown === "textarea" ? ink : "transparent";
	}, layer);
	return field.screenshot({ animations: "disabled", caret: "hide" });
}

// The two layers anti-alias the same glyphs a little differently, by at most a quarter
// of the range; a glyph a pixel out of place differs at its edges by far more.
async function misplacedPixels(page: Page, one: Buffer, other: Buffer) {
	return page.evaluate(
		async ([first, second]) => {
			const read = async (base64: string) => {
				const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				const bitmap = await createImageBitmap(new Blob([bytes]));
				const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
				const context = canvas.getContext(
					"2d",
				) as OffscreenCanvasRenderingContext2D;
				context.drawImage(bitmap, 0, 0);
				return context.getImageData(0, 0, bitmap.width, bitmap.height);
			};
			const [a, b] = [
				await read(first as string),
				await read(second as string),
			];
			if (a.width !== b.width || a.height !== b.height) {
				return Number.POSITIVE_INFINITY;
			}
			let misplaced = 0;
			for (let at = 0; at < a.data.length; at += 4) {
				const gap = Math.max(
					Math.abs((a.data[at] ?? 0) - (b.data[at] ?? 0)),
					Math.abs((a.data[at + 1] ?? 0) - (b.data[at + 1] ?? 0)),
					Math.abs((a.data[at + 2] ?? 0) - (b.data[at + 2] ?? 0)),
				);
				if (gap > 100) {
					misplaced += 1;
				}
			}
			return misplaced;
		},
		[one.toString("base64"), other.toString("base64")],
	);
}

// The textarea's text has no layout to measure, so this measures the overlay's,
// which sits on it.
async function caretPoint(box: Locator, offset: number) {
	return box.evaluate((area, at) => {
		const overlay = area.parentElement?.querySelector("[aria-hidden]") as Node;
		const walker = document.createTreeWalker(overlay, NodeFilter.SHOW_TEXT);
		const range = document.createRange();
		let before = Math.max(at, 1);
		for (
			let node = walker.nextNode();
			node !== null;
			node = walker.nextNode()
		) {
			const length = node.textContent?.length ?? 0;
			if (before <= length) {
				range.setStart(node, before - 1);
				range.setEnd(node, before);
				break;
			}
			before -= length;
		}
		const char = range.getBoundingClientRect();
		const own = area.getBoundingClientRect();
		return {
			x: (at === 0 ? char.left : char.right) - own.left,
			y: (char.top + char.bottom) / 2 - own.top,
		};
	}, offset);
}

async function lineCount(field: Locator) {
	return field.evaluate((wrapper) => {
		const range = document.createRange();
		range.selectNodeContents(wrapper.querySelector("[aria-hidden]") as Node);
		return new Set([...range.getClientRects()].map(({ top }) => top)).size;
	});
}

test.describe("the expression editor", () => {
	for (const theme of ["light", "dark"] as Theme[]) {
		for (const width of [1440, 480]) {
			test(`the overlay sits on the textarea's text over a wrapped line and a non-BMP character, ${theme} at ${width}px`, async ({
				page,
				request,
			}, testInfo) => {
				// Arrange
				const names = await iberia(request, {
					project: uniqueName(testInfo, "Iberia"),
					network: "Iberia 2035",
				});
				await page.setViewportSize({ width, height: 860 });
				await page.goto(networkUrl(names.project, names.network));
				await applyTheme(page, theme);
				const { dialog, box } = await openAddConstraint(page);
				const field = box.locator("..");

				// Act
				await box.fill(LONG);
				await dialog.getByRole("heading").first().click();
				const fromTextarea = await showLayer(field, "textarea");
				const fromOverlay = await showLayer(field, "overlay");

				// Assert
				expect(await lineCount(field)).toBeGreaterThan(2);
				expect(
					await misplacedPixels(page, fromTextarea, fromOverlay),
					"pixels of the overlay's text are not where the textarea's are",
				).toBe(0);
			});
		}
	}

	test("the At the cursor region follows the caret moved by the arrow keys and by a click", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const names = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2035",
		});
		await page.goto(networkUrl(names.project, names.network));
		const { dialog, box } = await openAddConstraint(page);
		const reading = dialog.getByRole("region", { name: "At the cursor" });
		const expression = "sum(Generator.p_nim) <= sum(Load.p_set)";
		await box.fill(expression);
		await expect(reading).not.toContainText("is not an attribute");

		// Act
		for (let step = 0; step < 24; step += 1) {
			await box.press("ArrowLeft");
		}

		// Assert
		await expect(reading).toContainText("is not an attribute");

		// Act
		for (let step = 0; step < 24; step += 1) {
			await box.press("ArrowRight");
		}

		// Assert
		await expect(reading).not.toContainText("is not an attribute");
		// The preview lands after a debounce and grows the centred dialog, which moves
		// the textarea under a click aimed before it.
		await expect(reading).toContainText("Matches 3 components");

		// Act
		await box.click({
			position: await caretPoint(box, expression.indexOf("p_nim") + 2),
		});

		// Assert
		await expect(reading).toContainText("is not an attribute");

		// Act
		await box.click({ position: await caretPoint(box, expression.length) });

		// Assert
		await expect(reading).not.toContainText("is not an attribute");
	});

	test.describe("in a warehouse of its own", () => {
		test.use({ isolatedServer: true });

		test("colours an expression in the editor and in the constraints and statistics lists @visual", async ({
			page,
			request,
		}) => {
			// Arrange
			const names = await iberia(request, {
				project: "Iberia",
				network: "Iberia 2035",
			});
			await writeConstraints(request, names.project, names.network, [
				WIND_SHARE,
			]);
			await writeDerivedValues(request, names.project, names.network, [
				{
					name: "Mean price",
					expression: "mean(Bus.marginal_price, over=time)",
					unit: "currency/MWh",
				},
			]);
			await page.goto(networkUrl(names.project, names.network));

			// Act
			const { box } = await openAddConstraint(page);
			await box.fill(
				'sum(Generator[carrier="wind"].p) >= 0.3 * sum(Load.p_set)',
			);

			// Assert
			await expect(
				box.locator("..").locator("[data-syntax=function]").first(),
			).toHaveText("sum");
			await expect(
				page.getByRole("dialog").getByText("Matches 3 components"),
			).toBeVisible();
			await expectScreen(page, "expression-editor");
			await page.keyboard.press("Escape");
			await expect(
				page
					.getByRole("region", { name: "Constraints" })
					.getByText("Wind share"),
			).toBeVisible();
			await expectScreen(page, "constraints-list");
			await page.goto(`${networkUrl(names.project, names.network)}/statistics`);
			await expect(
				page.getByRole("region", { name: "Custom statistics" }),
			).toContainText("Mean price");
			await expectScreen(page, "custom-statistics-list");
		});
	});

	test("a constraint card puts its figures and Edit on the name line, above the expression", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const names = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2035",
		});
		await writeConstraints(request, names.project, names.network, [WIND_SHARE]);

		// Act
		await page.goto(networkUrl(names.project, names.network));
		const card = page
			.getByRole("list", { name: "Constraints" })
			.getByRole("listitem")
			.first();
		await expect(card.getByText("Wind share")).toBeVisible();

		// Assert
		const box = async (locator: Locator) =>
			(await locator.boundingBox()) as NonNullable<
				Awaited<ReturnType<Locator["boundingBox"]>>
			>;
		const name = await box(card.getByText("Wind share"));
		const figures = await box(card.getByRole("term").first());
		const edit = await box(
			card.getByRole("button", { name: "Edit Wind share" }),
		);
		const expression = await box(card.locator("code"));
		const centre = (rect: { y: number; height: number }) =>
			rect.y + rect.height / 2;
		expect(Math.abs(centre(edit) - centre(name))).toBeLessThan(edit.height);
		expect(figures.y).toBeLessThan(expression.y);
		expect(edit.y + edit.height).toBeLessThanOrEqual(expression.y);
		expect(figures.x).toBeGreaterThan(name.x + name.width);
		expect(edit.x).toBeGreaterThan(figures.x);
	});

	test("undo after accepting a completion takes back that completion alone", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const names = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2035",
		});
		await page.goto(networkUrl(names.project, names.network));
		const { box } = await openAddConstraint(page);
		await box.click();
		await page.keyboard.type("sum(Li");
		await expect(box).toHaveValue("sum(Li)");
		await expect(page.getByRole("option", { name: "Link" })).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(box).toHaveValue("sum(Link)");

		// Act
		await page.keyboard.press("ControlOrMeta+z");

		// Assert
		await expect(box).toHaveValue("sum(Li)");
	});

	test("in a short window, the chosen completion scrolls into view, and closing the list brings the box back", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const names = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2035",
		});
		await page.goto(networkUrl(names.project, names.network));
		await page.setViewportSize({ width: 1280, height: 250 });
		const { box } = await openAddConstraint(page);
		await box.click();
		await page.keyboard.type("s");
		await expect(
			page.getByRole("listbox", { name: "Completions" }),
		).toBeVisible();

		// Act
		await page.keyboard.press("ArrowUp");

		// Assert
		await expect(page.getByRole("option", { selected: true })).toBeInViewport({
			ratio: 1,
		});

		// Act
		await page.keyboard.press("Escape");

		// Assert
		await expect(box).toBeFocused();
		await expect(box).toBeInViewport({ ratio: 1 });
	});

	test("accepting a function puts the caret between its brackets and shows its signature", async ({
		page,
		request,
	}, testInfo) => {
		// Arrange
		const names = await iberia(request, {
			project: uniqueName(testInfo, "Iberia"),
			network: "Iberia 2035",
		});
		await page.goto(networkUrl(names.project, names.network));
		const { box } = await openAddConstraint(page);
		await box.click();
		await page.keyboard.type("max(su");
		await expect(page.getByRole("option", { name: "sum" })).toBeVisible();

		// Act
		await page.keyboard.press("Enter");

		// Assert
		await expect(box).toHaveValue("max(sum())");
		await expect
			.poll(() =>
				box.evaluate((area: HTMLTextAreaElement) => area.selectionStart),
			)
			.toBe(8);
		await expect(
			page.getByRole("region", { name: "At the cursor" }),
		).toContainText("sum(value)");
	});
});
