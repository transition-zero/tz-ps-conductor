import { expect, test } from "vitest";
import type { Problem } from "#/features/projects/problem";
import { component } from "#/test/fixtures";
import { mapBatchProblem } from "./batch-problem";
import { editField, emptyDraft, renameComponent } from "./draft";

const TOKENS = new Map([
	["Generator", "generators"],
	["Bus", "buses"],
]);

const SOURCES = [
	{ type: "buses", name: "ES3" },
	{ type: "generators", name: "ES1-ccgt" },
];

const DRAFT = renameComponent(
	editField(
		emptyDraft("v-8"),
		{ type: "generators", name: "ES1-ccgt" },
		"p_nom",
		-900,
		component("Generator", "ES1-ccgt", { p_nom: 900 }),
	),
	{ type: "buses", name: "ES3" },
	"ES3.north",
	component("Bus", "ES3"),
	[],
);

function problem(overrides: Partial<Problem>): Problem {
	return {
		type: "/problems/invalid-component-attributes",
		title: "Invalid",
		status: 422,
		detail: "operations[1]: the component's attributes are not valid",
		...overrides,
	};
}

test("an error at an operation's attribute marks that entry's cell with the server's message", () => {
	// Arrange
	const refused = problem({
		errors: [
			{
				location: "operations[1].p_nom",
				message: "Input should be greater than or equal to 0",
			},
		],
	});

	// Act
	const mapped = mapBatchProblem(refused, SOURCES, DRAFT, TOKENS);

	// Assert
	expect(mapped).toEqual({
		refusals: [
			{
				location: "operations[1].p_nom",
				entry: { type: "generators", name: "ES1-ccgt" },
				field: "p_nom",
				message: "Input should be greater than or equal to 0",
			},
		],
	});
});

test("a location by type and name finds the entry under its new name, the name holding dots", () => {
	// Arrange
	const refused = problem({
		type: "/problems/component-has-referrers",
		status: 409,
		detail: "a required reference names nothing",
		errors: [
			{ location: "Bus.ES3.north.carrier", message: "names no Carrier" },
			{ location: "Generator.ES2-ccgt.bus", message: "names no Bus" },
		],
	});

	// Act
	const mapped = mapBatchProblem(refused, SOURCES, DRAFT, TOKENS);

	// Assert
	expect(mapped.refusals).toEqual([
		{
			location: "Bus.ES3.north.carrier",
			entry: { type: "buses", name: "ES3" },
			field: "carrier",
			message: "names no Carrier",
		},
		{
			location: "Generator.ES2-ccgt.bus",
			entry: { type: "generators", name: "ES2-ccgt" },
			field: "bus",
			message: "names no Bus",
		},
	]);
});

test("a detail naming an operation, with no errors, marks the entry without a cell", () => {
	// Arrange
	const refused = problem({
		type: "/problems/component-not-found",
		status: 404,
		detail: "operations[0]: no Bus named ES3",
	});

	// Act
	const mapped = mapBatchProblem(refused, SOURCES, DRAFT, TOKENS);

	// Assert
	expect(mapped).toEqual({
		refusals: [
			{
				location: "operations[0]",
				entry: { type: "buses", name: "ES3" },
				field: undefined,
				message: "operations[0]: no Bus named ES3",
			},
		],
	});
});

test("the title's refusal goes to the title, and what names no entry to the form", () => {
	// Arrange
	const refused = problem({
		type: "/problems/validation-failed",
		detail: "the request is not valid",
		errors: [
			{
				location: "body.title",
				message: "String should have at least 1 character",
			},
			{ location: "body.operations.1", message: "a delete carries no body" },
			{ location: "header.if-match", message: "not a strong entity-tag" },
		],
	});

	// Act
	const mapped = mapBatchProblem(refused, SOURCES, DRAFT, TOKENS);

	// Assert
	expect(mapped).toEqual({
		title: "String should have at least 1 character",
		form: "not a strong entity-tag",
		refusals: [
			{
				location: "body.operations.1",
				entry: { type: "generators", name: "ES1-ccgt" },
				field: undefined,
				message: "a delete carries no body",
			},
		],
	});
});

test("a refusal that names nothing is the form's", () => {
	// Arrange
	const refused = problem({
		type: "/problems/precondition-failed",
		status: 412,
		detail: "the network is no longer at that version",
	});

	// Act
	const mapped = mapBatchProblem(refused, SOURCES, DRAFT, TOKENS);

	// Assert
	expect(mapped).toEqual({
		refusals: [],
		form: "the network is no longer at that version",
	});
});
