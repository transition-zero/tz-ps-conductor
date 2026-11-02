import { expect, test } from "vitest";

const modules = import.meta.glob(
	["./generated/*/*.ts", "!./generated/model/**"],
	{ eager: true },
);
const exported = new Set(
	Object.values(modules).flatMap((module) => Object.keys(module as object)),
);

test.each([
	"update_component",
	"delete_network_version",
	"list_all_components",
	"get_component",
])("the generated SDK leaves out %s", (operationId) => {
	// Arrange
	const camel = operationId.replace(/_(\w)/g, (_, c: string) =>
		c.toUpperCase(),
	);
	const pascal = camel.charAt(0).toUpperCase() + camel.slice(1);
	const names = [
		camel,
		`get${pascal}Url`,
		`get${pascal}ResponseMock`,
		`get${pascal}MockHandler`,
	];

	// Act
	const present = names.filter((name) => exported.has(name));

	// Assert
	expect(present).toEqual([]);
});
