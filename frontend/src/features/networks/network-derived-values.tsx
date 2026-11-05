import { PencilSimpleIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { ifMatch } from "#/features/series/series-write";
import type { DerivedValue } from "#/sdk/generated/model/derivedValue";
import type { Network } from "#/sdk/generated/model/network";
import { useWriteNetworkDerivedValues } from "#/sdk/generated/networks/networks";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { DeleteListedDialog } from "./delete-listed-dialog";
import { DerivedValueDialog } from "./derived-value-dialog";

export function NetworkDerivedValues({ network }: { network: Network }) {
	const derivedValues = network.derived_values ?? [];
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<DerivedValue | undefined>(undefined);
	const [deleting, setDeleting] = useState<DerivedValue | undefined>(undefined);
	const write = useWriteNetworkDerivedValues({
		request: { headers: ifMatch(network.version_id) },
	});

	return (
		<PageSection
			title="Derived values"
			actions={
				<Button variant="outline" size="sm" onClick={() => setAdding(true)}>
					<PlusIcon data-icon="inline-start" />
					Add derived value
				</Button>
			}
		>
			{derivedValues.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No derived values. A derived value is a formula over a solve's
					results, such as a capacity factor.
				</p>
			) : (
				<ul aria-label="Derived values" className="divide-y rounded-lg border">
					{derivedValues.map((derived) => (
						<li
							key={derived.name}
							className="flex items-start gap-3 px-3 py-2 text-sm"
						>
							<div className="flex min-w-0 grow flex-col gap-1">
								<span className="flex items-baseline gap-2">
									<span className="font-medium">{derived.name}</span>
									{derived.unit !== undefined && derived.unit !== "" && (
										<span className="text-muted-foreground text-xs">
											{derived.unit}
										</span>
									)}
								</span>
								<code className="whitespace-pre-wrap break-words font-mono text-xs">
									{derived.expression}
								</code>
								{derived.description !== undefined &&
									derived.description !== "" && (
										<span className="text-muted-foreground">
											{derived.description}
										</span>
									)}
							</div>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`Edit ${derived.name}`}
								onClick={() => setEditing(derived)}
							>
								<PencilSimpleIcon />
							</Button>
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label={`Delete ${derived.name}`}
								onClick={() => setDeleting(derived)}
							>
								<TrashIcon />
							</Button>
						</li>
					))}
				</ul>
			)}
			<DerivedValueDialog
				network={network}
				open={adding}
				onOpenChange={setAdding}
			/>
			<DerivedValueDialog
				network={network}
				editing={editing}
				open={editing !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setEditing(undefined);
					}
				}}
			/>
			<DeleteListedDialog
				network={network}
				name={deleting?.name}
				noun="derived value"
				write={(name) =>
					write.mutateAsync({
						project: network.project,
						name: network.name,
						data: {
							derived_values: derivedValues.filter((one) => one.name !== name),
						},
					})
				}
				onClose={() => setDeleting(undefined)}
			/>
		</PageSection>
	);
}
