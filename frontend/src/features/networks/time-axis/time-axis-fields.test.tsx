import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	defaultTimeAxis,
	type TimeAxisValue,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import {
	act,
	fireEvent,
	renderWithQuery,
	screen,
	userEvent,
	within,
} from "@/test/render";

let latest: TimeAxisValue;
let validity: boolean[];

function Harness({ initial }: { initial?: Partial<TimeAxisValue> }) {
	const [value, setValue] = useState({ ...defaultTimeAxis(), ...initial });
	latest = value;
	return (
		<TimeAxisFields
			value={value}
			onChange={setValue}
			onValidityChange={(isValid) => validity.push(isValid)}
		/>
	);
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-11-13T12:00:00Z"));
	validity = [];
});

afterEach(() => {
	vi.useRealTimers();
});

async function pick(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
	option: string,
) {
	await user.click(screen.getByRole("combobox", { name }));
	await user.click(await screen.findByRole("option", { name: option }));
}

async function define(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "Define" }));
}

test("None says a time axis can be added later and sends none", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const none = screen.getByRole("button", { name: "None" });

	// Act
	await user.click(none);

	// Assert
	expect(none).toHaveAttribute("aria-pressed", "true");
	expect(
		screen.getByText("No time axis for now. You can add one later."),
	).toBeInTheDocument();
	expect(validity.at(-1)).toBe(true);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

async function chooseFile(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
	text: string,
) {
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));
	await user.upload(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
		new File([text], name, { type: "text/csv" }),
	);
}

test("Upload CSV starts with the file card and nothing to create from", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	// Assert
	expect(screen.getByText("Timestep labels")).toBeInTheDocument();
	expect(screen.getByText("Up to 100,000 rows")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Choose CSV" })).toBeEnabled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a one-column file with a header gives its steps and says the header was skipped", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(
		user,
		"good.csv",
		"step\n2027-01-01 00:00\n2027-01-01 01:00\n2027-01-01 02:00\n2027-01-01 03:00\n",
	);

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"4 steps · header “step” skipped · no repeats",
	);
	expect(screen.getByText("good.csv")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Change" })).toBeEnabled();
	expect(screen.queryByRole("combobox", { name: "Column" })).toBeNull();
	expect(validity.at(-1)).toBe(true);
	expect(timeAxisTimesteps(latest)).toEqual([
		"2027-01-01 00:00",
		"2027-01-01 01:00",
		"2027-01-01 02:00",
		"2027-01-01 03:00",
	]);
});

test("a file with no header says so", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(user, "plain.csv", "winter peak\nsummer night\n");

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"2 steps · no header · no repeats",
	);
});

test("a repeated label is named by its rows and leaves nothing to create from", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 4 repeats t1 from row 2.",
	);
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a label holding the NUL character is named by its row and leaves nothing to create from", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(user, "nul.csv", "step\nt1\nt\u00002\nt3\n");

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 3 holds a character that cannot be stored.",
	);
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a file of more than one column offers Column, and picking one reads its labels", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	await chooseFile(
		user,
		"two.csv",
		"id,when\n1,2027-01-01 00:00\n2,2027-01-01 01:00\n",
	);
	expect(await screen.findByRole("status")).toHaveTextContent(
		"3 steps · no header",
	);

	// Act
	await pick(user, "Column", "when");

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"2 steps · header “when” skipped",
	);
	expect(timeAxisTimesteps(latest)).toEqual([
		"2027-01-01 00:00",
		"2027-01-01 01:00",
	]);
});

test("the preview shows the file's first 3 and last 3 rows, and how many it skips", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const rows = Array.from({ length: 12 }, (_, index) => `t${index + 1}`);

	// Act
	await chooseFile(user, "long.csv", rows.join("\n"));

	// Assert
	await screen.findByRole("status");
	expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
		"1t1",
		"2t2",
		"3t3",
		"⋯ 6 more rows",
		"10t10",
		"11t11",
		"12t12",
	]);
});

test("the preview shows a file of 6 rows or fewer whole", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const rows = Array.from({ length: 6 }, (_, index) => `t${index + 1}`);

	// Act
	await chooseFile(user, "short.csv", rows.join("\n"));

	// Assert
	await screen.findByRole("status");
	expect(screen.getAllByRole("row")).toHaveLength(6);
	expect(screen.queryByText(/more rows$/)).toBeNull();
});

test("a file still being read leaves nothing to create from", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "slow.csv", { type: "text/csv" });
	file.text = () => new Promise(() => {});
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	// Act
	await user.upload(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
		file,
	);

	// Assert
	expect(screen.getByText("slow.csv")).toBeInTheDocument();
	expect(validity.at(-1)).toBe(false);
});

function heldFile(name: string, text: string) {
	let release: () => void = () => {};
	const file = new File([text], name, { type: "text/csv" });
	file.text = () =>
		new Promise<string>((resolve) => {
			release = () => resolve(text);
		});
	return { file, release: () => release() };
}

async function upload(user: ReturnType<typeof userEvent.setup>, file: File) {
	await user.upload(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
		file,
	);
}

test("a read that finishes after a newer file was chosen leaves the newer file's labels", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const first = heldFile("a.csv", "a1\na2\n");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));
	await upload(user, first.file);
	await upload(user, new File(["b1\nb2\nb3\n"], "b.csv", { type: "text/csv" }));
	await screen.findByText(/3 steps/);

	// Act
	await act(async () => first.release());

	// Assert
	expect(latest.file?.name).toBe("b.csv");
	expect(timeAxisTimesteps(latest)).toEqual(["b1", "b2", "b3"]);
});

test("a read that finishes after the mode changed keeps the mode", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const held = heldFile("a.csv", "a1\na2\n");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));
	await upload(user, held.file);
	await user.click(screen.getByRole("button", { name: "None" }));

	// Act
	await act(async () => held.release());

	// Assert
	expect(latest.mode).toBe("none");
});

test("a file that cannot be read says so and leaves nothing to create from", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "broken.csv", { type: "text/csv" });
	file.text = () => Promise.reject(new Error("denied"));
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	// Act
	await upload(user, file);

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"The file could not be read.",
	);
	expect(screen.getByRole("button", { name: "Change" })).toBeEnabled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a file that cannot be parsed shows its row's problem", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(
		user,
		"bad.csv",
		'timestep\n2030-01-01T00:00\n"2030-01-01T01:00\n',
	);

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 3: a quoted value is not closed.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("choosing the same file again after fixing it reads it again", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 4 repeats t1 from row 2.",
	);

	// Act
	await upload(user, new File(["step\nt1\nt2\nt3\n"], "dup.csv"));

	// Assert
	expect(await screen.findByText(/4 steps/)).toBeInTheDocument();
	expect(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
	).toHaveValue("");
});

test("a problem with the file is announced on the visible Change button", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");

	// Assert
	const message = await screen.findByRole("status");
	const change = screen.getByRole("button", { name: "Change" });
	expect(change).toHaveAttribute("aria-invalid", "true");
	expect(change.getAttribute("aria-describedby")).toBe(
		message.querySelector("span")?.id,
	);
});

test("a file over the size cap is refused without being read", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "huge.csv", { type: "text/csv" });
	Object.defineProperty(file, "size", { value: 16 * 1024 * 1024 + 1 });
	const text = vi.spyOn(file, "text");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	// Act
	await upload(user, file);

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"The file is over 16 MB; at most 100,000 rows.",
	);
	expect(text).not.toHaveBeenCalled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("an empty file says it holds no labels and draws no preview", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await chooseFile(user, "empty.csv", "");

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"The file holds no labels.",
	);
	expect(screen.queryByRole("table")).toBeNull();
});

test("starts on Define, next year for one year, hourly, and summarises it", () => {
	// Act
	renderWithQuery(<Harness />);

	// Assert
	expect(screen.getByRole("button", { name: "Define" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByLabelText("Starts")).toHaveValue("2027-01-01T00:00");
	expect(screen.getByRole("textbox", { name: "Length" })).toHaveValue("1");
	expect(
		screen.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^year(?!s)/);
	expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
		"Hourly",
	);
	expect(screen.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);
	expect(validity.at(-1)).toBe(true);
});

test("Define after None yields 8,760 hourly labels from 2027-01-01 00:00 to 2027-12-31 23:00", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "none" }} />);

	// Act
	await define(user);

	// Assert
	const labels = timeAxisTimesteps(latest);
	expect(labels).toHaveLength(8760);
	expect(labels?.[0]).toBe("2027-01-01 00:00");
	expect(labels?.at(-1)).toBe("2027-12-31 23:00");
});

test("the length unit is singular at 1 and plural otherwise", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });
	expect(unit).toHaveTextContent(/^year(?!s)/);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "2");

	// Assert
	expect(unit).toHaveTextContent(/^years/);
});

test("the length unit follows the number, so 01 is singular", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "01");

	// Assert
	expect(unit).toHaveTextContent(/^year(?!s)/);
});

test("the every unit follows the every number", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");
	const unit = screen.getByRole("combobox", { name: "Every unit" });
	expect(unit).toHaveTextContent(/^hour(?!s)/);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "3");

	// Assert
	expect(unit).toHaveTextContent(/^hours/);
});

test("each invalid field describes its own problem", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

	// Assert
	expect(screen.getByLabelText("Starts")).toHaveAccessibleDescription(
		"Enter the start.",
	);
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("Enter a whole number of at least 1.");
});

test("until starts from the last step of the length it replaces", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(
		<Harness
			initial={{
				mode: "define",
				start: "2027-03-01T00:00",
				length: "1",
				lengthUnit: "months",
			}}
		/>,
	);

	// Act
	await pick(user, "End", "until");

	// Assert
	expect(screen.getByLabelText("Until")).toHaveValue("2027-03-31T23:00");
});

test("an empty start is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Enter the start.");
	expect(screen.getByLabelText("Starts")).toBeInvalid();
	expect(screen.getByLabelText("Starts")).toHaveAccessibleDescription(
		"Enter the start.",
	);
	expect(validity.at(-1)).toBe(false);
	await user.click(screen.getByRole("button", { name: "None" }));
	expect(validity.at(-1)).toBe(true);
});

test("a custom step of 0 is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "0");

	// Assert
	expect(screen.getByRole("textbox", { name: "Every" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Every" }),
	).toHaveAccessibleDescription("Enter a whole number of hours of at least 1.");
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter a whole number of hours of at least 1.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("End switches the length for an Until date, and back", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "End", "until");

	// Assert
	expect(screen.getByLabelText("Starts")).toBeInTheDocument();
	expect(screen.getByLabelText("Until")).toHaveValue("2027-12-31T23:00");
	expect(
		screen.queryByRole("textbox", { name: "Length" }),
	).not.toBeInTheDocument();
	expect(screen.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);

	// Act
	await pick(user, "End", "for");

	// Assert
	expect(screen.queryByLabelText("Until")).not.toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Length" })).toHaveValue("1");
});

test("an end date before the start is refused in the summary line", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "End", "until");

	// Act
	fireEvent.change(screen.getByLabelText("Until"), {
		target: { value: "2026-06-01T00:00" },
	});

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"The end date is before the start.",
	);
	expect(screen.getByLabelText("Until")).toBeInvalid();
	expect(screen.getByLabelText("Until")).toHaveAccessibleDescription(
		"The end date is before the start.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("over 100,000 steps the summary turns red and the field reports invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "20");

	// Assert
	const status = screen.getByRole("status");
	expect(status).toHaveTextContent("over the 100,000 limit");
	expect(status).toHaveTextContent(/^175,\d{3} steps/);
	expect(
		within(status)
			.getByText(/over the 100,000 limit/)
			.closest("span.text-destructive"),
	).not.toBeNull();
	expect(screen.getByRole("textbox", { name: "Length" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("At most 100,000 steps.");
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toEqual([]);
});

test("a length of 0 is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter a whole number of at least 1.",
	);
	expect(screen.getByRole("textbox", { name: "Length" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("Enter a whole number of at least 1.");
	expect(validity.at(-1)).toBe(false);
});

test("a daily step takes a date, not a time", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "Step", "Daily");

	// Assert
	expect(screen.getByLabelText("Starts")).toHaveAttribute("type", "date");
	expect(screen.getByLabelText("Starts")).toHaveValue("2027-01-01");
	expect(screen.getByRole("status")).toHaveTextContent(
		"365 steps · 2027-01-01 00:00 to 2027-12-31 00:00",
	);
});

test("Custom adds an every field, and minutes offer only 1, 5, 10, 15, 20 and 30", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "Step", "Custom");
	await pick(user, "Every unit", "minute");

	// Assert
	expect(screen.getByText("every")).toBeInTheDocument();
	await user.click(screen.getByRole("combobox", { name: "Every" }));
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"1",
		"5",
		"10",
		"15",
		"20",
		"30",
	]);
});

test("a length of hours or minutes is offered only for a step that small", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Daily");

	// Act
	await user.click(screen.getByRole("combobox", { name: "Length unit" }));
	const options = await screen.findAllByRole("option");

	// Assert
	expect(options.map((option) => option.textContent)).toEqual([
		"day",
		"week",
		"month",
		"year",
	]);
});

test("a month step from the 31st notes that short months use their last day", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(
		<Harness initial={{ mode: "define", start: "2027-01-31T00:00" }} />,
	);

	// Act
	await pick(user, "Step", "Monthly");

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"Months without day 31 use their last day.",
	);
});

test("the preview names one skipped row in the singular", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const rows = Array.from({ length: 7 }, (_, index) => `t${index + 1}`);

	// Act
	await chooseFile(user, "seven.csv", rows.join("\n"));

	// Assert
	await screen.findByRole("status");
	expect(screen.getByText("⋯ 1 more row")).toBeInTheDocument();
});

test("a file with a header previews the header, then its first 3 and last 3 labels", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const rows = [
		"when",
		...Array.from(
			{ length: 12 },
			(_, hour) => `2027-01-01T${String(hour).padStart(2, "0")}:00`,
		),
	];

	// Act
	await chooseFile(user, "headed.csv", rows.join("\n"));

	// Assert
	await screen.findByRole("status");
	expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
		"1when",
		"22027-01-01T00:00",
		"32027-01-01T01:00",
		"42027-01-01T02:00",
		"⋯ 6 more rows",
		"112027-01-01T09:00",
		"122027-01-01T10:00",
		"132027-01-01T11:00",
	]);
});

test("a file whose labels are refused still previews its header apart", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const hours = Array.from(
		{ length: 6 },
		(_, hour) => `2027-01-01T${String(hour).padStart(2, "0")}:00`,
	);
	const rows = ["timestep", ...hours, hours[5]];

	// Act
	await chooseFile(user, "repeated.csv", rows.join("\n"));

	// Assert
	await screen.findByRole("status");
	expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
		"1timestep",
		"22027-01-01T00:00",
		"32027-01-01T01:00",
		"42027-01-01T02:00",
		"⋯ 1 more row",
		"62027-01-01T04:00",
		"72027-01-01T05:00",
		"82027-01-01T05:00",
	]);
});
