export function ingress(controller: object, id: string, name: string, args: unknown, text: string): { preview: string; total: number; cost: number } | undefined;
export function readArchive(lookup: (target: string) => string, args: object, estimate: (text: string) => number): { target: string; lines: { line: number; text: string }[]; nextOffset: number | null; nextColumn?: number };
