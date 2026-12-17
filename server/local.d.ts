import type { RelayEnvironment } from "@relay/core";
/** relay.exe가 묶는 부분(dist/local-main.js)의 타입. 루트 프로젝트가 서버 소스를 통째로 검사하지 않도록 손으로 적는다. */
export interface LocalServiceOptions { databaseUrl: string; port: number; build: string; retentionDays: number; holidayApiKey?: string | null; log?: boolean;
  /** 이 서비스를 띄운 relay의 환경과, 모든 응답에 실을 정체 */
  environment?: RelayEnvironment; headers?: Record<string, string>; stagingAllow?: Array<"push" | "external"> }
/** 스키마를 바꾸기 전에 이 DB의 시험 표식을 본다. 환경이 어긋나면 ENVIRONMENT_MISMATCH로 멈춘다. */
export function claimDatabase(databaseUrl: string, environment: RelayEnvironment, id?: string): Promise<void>;
export interface LocalIdentity { token: string; deviceId: string; backendId: string }
export function migrateLocal(migratorUrl: string, folder: string): Promise<void>;
export function grantLocal(migratorUrl: string, role: string): Promise<void>;
export function inspectDatabase(databaseUrl: string): Promise<{ version: number; empty: boolean; relay: boolean; encoding: string }>;
export function createLocalDatabase(adminUrl: string, names: { database: string; migrator: string; app: string; migratorPassword: string; appPassword: string }): Promise<void>;
export function identifyLocal(options: LocalServiceOptions & { deviceName: string; platform: string; deviceId?: string }): Promise<LocalIdentity>;
export function startLocalService(options: LocalServiceOptions): Promise<{ port: number; close: () => Promise<void> }>;
