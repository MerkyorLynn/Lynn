export type Candidate = {targetId:string; text:string; toolCallId:string; tokens:number; cardTokens:number; cardText:string; index:number};
export function selectCuts(entries: object[], options: object): Candidate[];
export function renderCut(cut: Candidate, backupPath: string, opts?: {recallEnabled: boolean}): Candidate | null;
export function cutSettings(env?: Record<string,string | undefined>): {keepRounds:number};
export function resolveStartTokens(window: number): number;
