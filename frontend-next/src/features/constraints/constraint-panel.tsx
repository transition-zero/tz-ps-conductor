import { useLingui } from "@lingui/react/macro";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useId, useRef } from "react";
import { BOXED } from "@/features/component-panel/constants";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { PanelRow } from "@/features/component-panel/panel-row";
import {
	ExpressionEditor,
	type ExpressionNetwork,
} from "@/features/expressions/expression-editor";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";

export function ConstraintPanel({
	network,
	constraint,
	headingId,
	onClose,
}: {
	network: ExpressionNetwork;
	constraint: Constraint;
	headingId: string;
	onClose: () => void;
}) {
	const { t } = useLingui();
	const ids = useId();
	const expression = useRef<HTMLTextAreaElement>(null);
	useEffect(() => expression.current?.focus(), []);
	return (
		<>
			<PanelHeader
				glyph="custom_constraint"
				title={constraint.name}
				typeName={t`Custom constraint`}
				headingId={headingId}
				onClose={onClose}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-4 px-4 pt-5 pb-20">
					<PanelRow
						id={`${ids}-name`}
						label={t`Name`}
						attribute="name"
						required
					>
						<InputGroup className={BOXED}>
							<InputGroupInput
								id={`${ids}-name`}
								value={constraint.name}
								readOnly
								className="px-3"
							/>
						</InputGroup>
					</PanelRow>
					<ExpressionEditor
						ref={expression}
						network={network}
						mode="constraint"
						label={t`Expression`}
						attribute="expression"
						required
						value={constraint.expression}
						readOnly
					/>
					<PanelRow
						id={`${ids}-description`}
						label={t`Description`}
						attribute="description"
					>
						<Textarea
							id={`${ids}-description`}
							value={constraint.description ?? ""}
							readOnly
							className="min-h-11.5 rounded-lg px-3 py-3"
						/>
					</PanelRow>
				</div>
			</ScrollArea>
		</>
	);
}
