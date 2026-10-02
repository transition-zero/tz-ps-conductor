import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import type { FieldReference } from "#/sdk/generated/model/fieldReference";
import { Badge } from "#/ui/components/badge";

// A reference names its target by `component_type`, but the route takes the
// `url_token`, and no rule turns one into the other: map through the type list.
export interface TypeTokens {
	framework: string;
	byType: ReadonlyMap<string, string>;
}

export function TypeLink({
	componentType,
	tokens,
	children = componentType,
}: {
	componentType: string;
	tokens: TypeTokens;
	children?: ReactNode;
}) {
	const urlToken = tokens.byType.get(componentType);
	if (urlToken === undefined) {
		return <span>{children}</span>;
	}
	return (
		<Link
			to="/frameworks/$framework/component-types/$type"
			params={{ framework: tokens.framework, type: urlToken }}
			className="text-primary hover:underline dark:text-foreground"
		>
			{children}
		</Link>
	);
}

export function FieldReferenceText({
	reference,
	tokens,
}: {
	reference: FieldReference;
	tokens: TypeTokens;
}) {
	return (
		<div className="flex flex-wrap items-center gap-1">
			<ReferenceTarget reference={reference} tokens={tokens} />
			{reference.also_catalogue && (
				<span className="text-muted-foreground">or a standard type</span>
			)}
			{reference.strength !== null && (
				<Badge variant="outline">{reference.strength}</Badge>
			)}
		</div>
	);
}

function ReferenceTarget({
	reference,
	tokens,
}: {
	reference: FieldReference;
	tokens: TypeTokens;
}) {
	if (reference.kind === "attribute") {
		return (
			<>
				<span>An attribute of</span>
				{reference.component_type !== null && (
					<TypeLink componentType={reference.component_type} tokens={tokens} />
				)}
			</>
		);
	}
	if (reference.type_from_field !== null) {
		return <span>A component of the type in {reference.type_from_field}</span>;
	}
	return (
		<>
			{reference.component_types.map((componentType, index) => (
				<Fragment key={componentType}>
					{index > 0 && <span className="text-muted-foreground">or</span>}
					<TypeLink componentType={componentType} tokens={tokens} />
				</Fragment>
			))}
		</>
	);
}

export function referenceText(reference: FieldReference): string {
	const target =
		reference.kind === "attribute"
			? `An attribute of ${reference.component_type ?? ""}`.trimEnd()
			: reference.type_from_field !== null
				? `A component of the type in ${reference.type_from_field}`
				: reference.component_types.join(" or ");
	return [
		target,
		reference.also_catalogue ? "or a standard type" : undefined,
		reference.strength === null ? undefined : `(${reference.strength})`,
	]
		.filter((part) => part !== undefined)
		.join(" ");
}
