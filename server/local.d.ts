/** relay.exe가 묶는 부분(dist/local-main.js)의 타입. 루트 프로젝트가 서버 소스를 통째로 검사하지 않도록 손으로 적는다. */
export interface LocalServiceOptions { databaseUrl: string; port: number; build: string; retentionDays: number; holidayApiKey?: string | null; log?: boolean }
export interface LocalIdentity { token: string; deviceId: string; backendId: string }
export function migrateLocal(migratorUrl: string, folder: string): Promise<void>;
export function grantLocal(migratorUrl: string, role: string): Promise<void>;
export function inspectDatabase(databaseUrl: string): Promise<{ version: number; empty: boolean; relay: boolean; encoding: string }>;
export function createLocalDatabase(adminUrl: string, names: { database: string; migrator: string; app: string; migratorPassword: string; appPassword: string }): Promise<void>;
export function identifyLocal(options: LocalServiceOptions & { deviceName: string; platform: string; deviceId?: string }): Promise<LocalIdentity>;
export function startLocalService(options: LocalServiceOptions): Promise<{ port: number; close: () => Promise<void> }>;
