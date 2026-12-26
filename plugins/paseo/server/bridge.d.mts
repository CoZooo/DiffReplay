export function tr(key:string, params?:Record<string,unknown>,lang?:string):string;
export function run(root: string, request: Record<string, unknown>): Promise<any>;
export function turnOnly():boolean;
export function recording(turnOnly?:boolean,lang?:"zh"|"en"):Promise<{turnOnly:boolean}>;
export function codexRoute(cwd:string): Promise<boolean>;
export function materializeAgent(): Promise<{server:string; skill:string}>;
export function materialize(): Promise<string>;
export function setup(backend:string, action:"enable"|"disable"|"status", lang?:"zh"|"en"): Promise<{active:boolean;managed:boolean;message:string;native?:boolean;nativeEnabled?:boolean;blocked?:boolean}>;
