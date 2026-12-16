import type {
	ComponentDraft,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import { createContext, use } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import type { ExpressionNetwork } from "@/features/expressions/expression-editor";
import type { ExpressionPreviewSource } from "@/features/expressions/expression-reference";

export interface ConstraintCheckSource {
	network: ExpressionNetwork;
	// The draft's base with its component operations, so a draft behind the network is
	// checked where it applies; none without a draft.
	draft: ComponentDraft | undefined;
	// The list the draft leaves that a check sends, an expression's own place among them
	// given by `at`.
	constraints: readonly Constraint[];
	// The place of `row`'s expression in `constraints`; one not in it goes last.
	at: (row: DraftRow | undefined) => number;
	// The id (`tickId`) of the row each of `constraints` is, in the same order.
	keys: readonly string[];
	preview: ExpressionPreviewSource;
}

export const ConstraintCheckContext = createContext<
	ConstraintCheckSource | undefined
>(undefined);

export const useConstraintCheckContext = () => use(ConstraintCheckContext);
