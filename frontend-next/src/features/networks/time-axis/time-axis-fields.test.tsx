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

test("starts on None and says a time axis can be added later", () => {
	renderWithQuery(<Harness />);

	const none = screen.getByRole("button", { name: "None" });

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
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	expect(screen.getByText("Timestep labels")).toBeInTheDocument();
	expect(screen.getByText("Up to 100,000 rows")).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Choose CSV" })).toBeEnabled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a one-column file with a header gives its steps and says the header was skipped", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(
		user,
		"good.csv",
		"step\n2027-01-01 00:00\n2027-01-01 01:00\n2027-01-01 02:00\n2027-01-01 03:00\n",
	);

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
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(user, "plain.csv", "winter peak\nsummer night\n");

	expect(await screen.findByRole("status")).toHaveTextContent(
		"2 steps · no header · no repeats",
	);
});

test("a repeated label is named by its rows and leaves nothing to create from", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");

	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 4 repeats t1 from row 2.",
	);
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a label holding the NUL character is named by its row and leaves nothing to create from", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(user, "nul.csv", "step\nt1\nt\u00002\nt3\n");

	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 3 holds a character that cannot be stored.",
	);
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a file of more than one column offers Column, and picking one reads its labels", async () => {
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

	await pick(user, "Column", "when");

	expect(screen.getByRole("status")).toHaveTextContent(
		"2 steps · header “when” skipped",
	);
	expect(timeAxisTimesteps(latest)).toEqual([
		"2027-01-01 00:00",
		"2027-01-01 01:00",
	]);
});

test("the preview shows the file's first 8 rows", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const rows = Array.from({ length: 12 }, (_, index) => `t${index + 1}`);

	await chooseFile(user, "long.csv", rows.join("\n"));

	await screen.findByRole("status");
	expect(screen.getByText("t8")).toBeInTheDocument();
	expect(screen.queryByText("t9")).toBeNull();
	expect(screen.getByText("First 8 of 12 rows")).toBeInTheDocument();
});

test("a file still being read leaves nothing to create from", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "slow.csv", { type: "text/csv" });
	file.text = () => new Promise(() => {});
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	await user.upload(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
		file,
	);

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
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const first = heldFile("a.csv", "a1\na2\n");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));
	await upload(user, first.file);
	await upload(user, new File(["b1\nb2\nb3\n"], "b.csv", { type: "text/csv" }));
	await screen.findByText(/3 steps/);

	await act(async () => first.release());

	expect(latest.file?.name).toBe("b.csv");
	expect(timeAxisTimesteps(latest)).toEqual(["b1", "b2", "b3"]);
});

test("a read that finishes after the mode changed keeps the mode", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const held = heldFile("a.csv", "a1\na2\n");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));
	await upload(user, held.file);
	await user.click(screen.getByRole("button", { name: "None" }));

	await act(async () => held.release());

	expect(latest.mode).toBe("none");
});

test("a file that cannot be read says so and leaves nothing to create from", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "broken.csv", { type: "text/csv" });
	file.text = () => Promise.reject(new Error("denied"));
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	await upload(user, file);

	expect(await screen.findByRole("status")).toHaveTextContent(
		"The file could not be read.",
	);
	expect(screen.getByRole("button", { name: "Change" })).toBeEnabled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("a file that cannot be parsed shows its row's problem", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(
		user,
		"bad.csv",
		'timestep\n2030-01-01T00:00\n"2030-01-01T01:00\n',
	);

	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 3: a quoted value is not closed.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("choosing the same file again after fixing it reads it again", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Row 4 repeats t1 from row 2.",
	);

	await upload(user, new File(["step\nt1\nt2\nt3\n"], "dup.csv"));

	expect(await screen.findByText(/4 steps/)).toBeInTheDocument();
	expect(
		screen.getByLabelText("Timestep labels file", { selector: "input" }),
	).toHaveValue("");
});

test("a problem with the file is announced on the visible Change button", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(user, "dup.csv", "step\nt1\nt2\nt1\n");

	const message = await screen.findByRole("status");
	const change = screen.getByRole("button", { name: "Change" });
	expect(change).toHaveAttribute("aria-invalid", "true");
	expect(change.getAttribute("aria-describedby")).toBe(
		message.querySelector("span")?.id,
	);
});

test("a file over the size cap is refused without being read", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);
	const file = new File(["t1"], "huge.csv", { type: "text/csv" });
	Object.defineProperty(file, "size", { value: 16 * 1024 * 1024 + 1 });
	const text = vi.spyOn(file, "text");
	await user.click(screen.getByRole("button", { name: "Upload CSV" }));

	await upload(user, file);

	expect(screen.getByRole("status")).toHaveTextContent(
		"The file is over 16 MB; at most 100,000 rows.",
	);
	expect(text).not.toHaveBeenCalled();
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("an empty file says it holds no labels and draws no preview", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await chooseFile(user, "empty.csv", "");

	expect(await screen.findByRole("status")).toHaveTextContent(
		"The file holds no labels.",
	);
	expect(screen.queryByRole("table")).toBeNull();
});

test("Define starts on next year for one year, hourly, and summarises it", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await define(user);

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

test("hourly for 2027 yields 8,760 labels from 2027-01-01 00:00 to 2027-12-31 23:00", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	await define(user);

	const labels = timeAxisTimesteps(latest);
	expect(labels).toHaveLength(8760);
	expect(labels?.[0]).toBe("2027-01-01 00:00");
	expect(labels?.at(-1)).toBe("2027-12-31 23:00");
});

test("the length unit is singular at 1 and plural otherwise", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });
	expect(unit).toHaveTextContent(/^year(?!s)/);

	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "2");

	expect(unit).toHaveTextContent(/^years/);
});

test("the length unit follows the number, so 01 is singular", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });

	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "01");

	expect(unit).toHaveTextContent(/^year(?!s)/);
});

test("the every unit follows the every number", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");
	const unit = screen.getByRole("combobox", { name: "Every unit" });
	expect(unit).toHaveTextContent(/^hour(?!s)/);

	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "3");

	expect(unit).toHaveTextContent(/^hours/);
});

test("each invalid field describes its own problem", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

	expect(screen.getByLabelText("Starts")).toHaveAccessibleDescription(
		"Enter the start.",
	);
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("Enter a whole number of at least 1.");
});

test("until a date starts from the last step of the length it replaces", async () => {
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

	await pick(user, "Length unit", "until a date");

	expect(screen.getByLabelText("Until")).toHaveValue("2027-03-31T23:00");
});

test("an empty start is refused and reported invalid", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });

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
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");

	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "0");

	expect(screen.getByRole("textbox", { name: "Every" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Every" }),
	).toHaveAccessibleDescription("Enter a whole number of hours of at least 1.");
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter a whole number of hours of at least 1.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("until a date splits Starts and Until onto two rows and Use a length goes back", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	await pick(user, "Length unit", "until a date");

	expect(screen.getByLabelText("Starts")).toBeInTheDocument();
	expect(screen.getByLabelText("Until")).toHaveValue("2027-12-31T23:00");
	expect(
		screen.queryByRole("textbox", { name: "Length" }),
	).not.toBeInTheDocument();
	expect(screen.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);

	await user.click(screen.getByRole("button", { name: "Use a length" }));

	expect(screen.queryByLabelText("Until")).not.toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Length" })).toHaveValue("1");
});

test("an end date before the start is refused in the summary line", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Length unit", "until a date");

	fireEvent.change(screen.getByLabelText("Until"), {
		target: { value: "2026-06-01T00:00" },
	});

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
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "20");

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
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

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
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	await pick(user, "Step", "Daily");

	expect(screen.getByLabelText("Starts")).toHaveAttribute("type", "date");
	expect(screen.getByLabelText("Starts")).toHaveValue("2027-01-01");
	expect(screen.getByRole("status")).toHaveTextContent(
		"365 steps · 2027-01-01 00:00 to 2027-12-31 00:00",
	);
});

test("Custom adds an every field, and minutes offer only 1, 5, 10, 15, 20 and 30", async () => {
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	await pick(user, "Step", "Custom");
	await pick(user, "Every unit", "minute");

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
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Daily");

	await user.click(screen.getByRole("combobox", { name: "Length unit" }));
	const options = await screen.findAllByRole("option");

	expect(options.map((option) => option.textContent)).toEqual([
		"day",
		"week",
		"month",
		"year",
		"until a date",
	]);
});

test("a month step from the 31st notes that short months use their last day", async () => {
	const user = userEvent.setup();
	renderWithQuery(
		<Harness initial={{ mode: "define", start: "2027-01-31T00:00" }} />,
	);

	await pick(user, "Step", "Monthly");

	expect(screen.getByRole("status")).toHaveTextContent(
		"Months without day 31 use their last day.",
	);
});
