export type Preset = "latest" | "paper-v1" | "experimental";
export type NodeInfo = { id: string; kind: string; complete: boolean; tokens: number };
export interface Decision {
  shouldNotify: boolean; urgent: boolean; mode: string; brakingMargin: number; candidateIds: string[];
  authorizedIds: string[]; authorizedSummaryIds: string[]; authorizedWorkIds: string[]; notice: string;
}
export class PolicyController {
  constructor(config: object);
  updateConfig(config: object): void;
  onLocalWorkPruned(pool:string, remaining:number, removed:number): void;
  onCompacted(observation: object): void;
  onSurfaceDelta(delta: number): void;
  onUserTurn(): void;
  onReuseObserved(distance: number, miss: boolean): void;
  registerOffload(): number;
  registerReread(step: number): void;
  getReuseTau(): number;
  getOffloadPrior(): number;
  onOffloadOutcome(read: boolean): void;
  decide(nodes: NodeInfo[], tokens: number): Decision;
}
export function deletionBoundaryError(decision: Decision, ids: string[]): string | null;
export function resolveModelConservatism(model: string): { lambda: number };
export function resolvePriceRates(model: string, explicit?: number[], cost?: object): number[];
export function resolvePricingCliff(model: string): number | undefined;
export function resolvePreset(name: string): Preset;
export const fidelityContract: string;
