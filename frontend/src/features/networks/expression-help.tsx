import { InfoIcon } from "@phosphor-icons/react";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "#/ui/components/hover-card";

const COMPLETION_KEY = "Ctrl+Space, or Alt+Space, lists the names you can use.";

interface Help {
	shape: string;
	examples: readonly string[];
}

/** What a modeller can write, by framework and by what the expression is for. A framework
 * this map does not name falls back to the forms, which every framework shares. */
const HELP: Record<string, Record<ExpressionMode, Help>> = {
	pypsa: {
		constraint: {
			shape: "A quantity, a comparison, then a number or another quantity.",
			examples: [
				"sum(Generator.p_nom) <= 200",
				'Generator[carrier="gas"].p_nom >= 110',
				"sum(Generator.p) <= sum(Load.p_set)",
			],
		},
		derived: {
			shape: "A quantity, or a reading of one over time or over components.",
			examples: [
				"mean(Bus.marginal_price, over=time)",
				"sum(Generator.p_nom_opt)",
			],
		},
	},
	calliope: {
		constraint: {
			shape: "A quantity, a comparison, then a number or another quantity.",
			examples: ["sum(Tech.flow_out) <= 60000", "TechNode.flow_cap_max >= 100"],
		},
		derived: {
			shape: "A quantity, or a reading of one over time or over components.",
			examples: ["sum(TechNode.flow_cap_max)"],
		},
	},
};

const SHARED: Help = {
	shape: "A quantity, a comparison, then a number or another quantity.",
	examples: [],
};

/** The icon beside an expression field's label, which says what the field takes. */
export function ExpressionHelp({
	framework,
	mode = "constraint",
}: {
	framework: string;
	mode?: ExpressionMode;
}) {
	const held = HELP[framework.toLowerCase()]?.[mode] ?? SHARED;
	return (
		<HoverCard>
			<HoverCardTrigger
				render={
					<button
						type="button"
						aria-label="What an expression can hold"
						className="text-muted-foreground hover:text-foreground"
					>
						<InfoIcon aria-hidden="true" className="size-4" />
					</button>
				}
			/>
			<HoverCardContent align="start" className="w-80">
				<p className="text-sm">{held.shape}</p>
				{held.examples.length > 0 && (
					<ul className="mt-2 grid gap-1 font-mono text-xs">
						{held.examples.map((example) => (
							<li key={example}>{example}</li>
						))}
					</ul>
				)}
				<p className="mt-2 text-muted-foreground text-xs">{COMPLETION_KEY}</p>
			</HoverCardContent>
		</HoverCard>
	);
}
