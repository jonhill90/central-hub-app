import type { IncomingMessage, Server } from 'node:http'

type Env = Record<string, string | undefined>
interface Req { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } }

export function internalUpstream(raw: unknown): URL | null
export function parseLiveScreens(raw: string | undefined): Map<string, URL>
export function authConfig(env: Env, readFile?: (file: string) => string): { mode: 'open' } | { mode: 'broken' } | { mode: 'local'; key: Buffer } | { mode: 'oidc'; key: Buffer; origins: string[] }
export function unseal(value: string | undefined, key: Buffer, now?: number): Record<string, unknown> | null
export function authorize(req: Req | IncomingMessage, env: Env, needsOrigin: boolean, readFile?: (file: string) => string): { status?: number; expires?: number }
export function rewriteLocation(value: string, id: string, upstream: URL): string
export function route(url?: string): null | { id: null; path?: undefined } | { id: string; path: string }
export function createFrontDoor(options: { inner: { host: string; port: number }; env?: Env; screens?: Map<string, URL> }): Server & { destroyAll(): void }
export function main(nextServer?: string, env?: Env): Promise<void>
