import { fetchPreflightJson } from './preflight-json.js';

export const MONITORING_API_JOB = 'companion-api';
export const MONITORING_WORKER_JOB = 'companion-worker';
export const MONITORING_INVITATION_WORKER_JOB = 'companion-invitation-worker';
export const FOUNDATION_RULE_GROUP = 'companion-foundation';

// Alert names must match ops/prometheus/companion.rules.yml exactly.
export const FOUNDATION_ALERT_RULES = [
  'CompanionApiScrapeTargetDown',
  'CompanionWorkerScrapeTargetDown',
  'CompanionApiScrapeJobMissing',
  'CompanionWorkerScrapeJobMissing',
  'CompanionApiHighErrorRate',
  'CompanionDiagnosticQueueStalled',
] as const;

const MAX_EXPECTED_TARGETS = 1000;

export type MonitoringPreflightErrorKind = 'config' | 'transport' | 'protocol';

export class MonitoringPreflightError extends Error {
  constructor(readonly kind: MonitoringPreflightErrorKind, message: string) {
    super(message);
    this.name = 'MonitoringPreflightError';
  }
}

export interface MonitoringPreflightConfig {
  baseUrl: URL;
  apiExpectedTargets: number;
  workerExpectedTargets: number;
  verifyFoundationRules: boolean;
  /** When omitted, the optional invitation worker job is not checked. */
  invitationWorkerExpectedTargets?: number;
}

export interface JobTargetCounts {
  expected: number;
  observed: number;
  up: number;
}

export interface MonitoringPreflightReport {
  api: JobTargetCounts;
  worker: JobTargetCounts;
  /** Present only when the optional invitation worker job is checked. */
  invitationWorker?: JobTargetCounts;
  rules?: FoundationRulesReport;
}

export interface FoundationRulesReport {
  required: number;
  observed: number;
  healthy: number;
  groups: number;
  duplicates: number;
}

function isLoopbackLiteral(hostname: string): boolean {
  if (hostname === '[::1]') return true;
  const parts = hostname.split('.');
  return parts.length === 4
    && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function readExpectedTargets(value: string | undefined, setting: string): number {
  const count = Number(value);
  if (!Number.isInteger(count) || String(count) !== value || count < 1 || count > MAX_EXPECTED_TARGETS) {
    throw new MonitoringPreflightError('config', `Set ${setting} to an integer from 1 to ${MAX_EXPECTED_TARGETS}.`);
  }
  return count;
}

function readOptionalExpectedTargets(value: string | undefined, setting: string): number | undefined {
  return value === undefined ? undefined : readExpectedTargets(value, setting);
}

function readVerifyFoundationRules(value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new MonitoringPreflightError('config', 'Set PROMETHEUS_VERIFY_FOUNDATION_RULES to literal true or false.');
}

export function readMonitoringPreflightConfig(env: NodeJS.ProcessEnv): MonitoringPreflightConfig {
  const raw = env.PROMETHEUS_URL;
  if (raw === undefined || raw === '') {
    throw new MonitoringPreflightError('config', 'Set PROMETHEUS_URL to the collector base URL.');
  }
  let baseUrl: URL;
  try {
    baseUrl = new URL(raw);
  } catch {
    throw new MonitoringPreflightError('config', 'Set PROMETHEUS_URL to a valid collector base URL.');
  }
  const https = baseUrl.protocol === 'https:';
  const loopbackHttp = baseUrl.protocol === 'http:' && isLoopbackLiteral(baseUrl.hostname);
  if (!https && !loopbackHttp) {
    throw new MonitoringPreflightError('config', 'Set PROMETHEUS_URL to an HTTPS URL, or HTTP on a literal loopback address.');
  }
  if (baseUrl.username || baseUrl.password || /[?#]/.test(baseUrl.href)) {
    throw new MonitoringPreflightError('config', 'PROMETHEUS_URL must not contain credentials, a query, or a fragment.');
  }
  const invitationWorkerExpectedTargets = readOptionalExpectedTargets(
    env.PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS,
    'PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS',
  );
  const config: MonitoringPreflightConfig = {
    baseUrl,
    apiExpectedTargets: readExpectedTargets(env.PROMETHEUS_EXPECT_API_TARGETS, 'PROMETHEUS_EXPECT_API_TARGETS'),
    workerExpectedTargets: readExpectedTargets(env.PROMETHEUS_EXPECT_WORKER_TARGETS, 'PROMETHEUS_EXPECT_WORKER_TARGETS'),
    verifyFoundationRules: readVerifyFoundationRules(env.PROMETHEUS_VERIFY_FOUNDATION_RULES),
  };
  if (invitationWorkerExpectedTargets !== undefined) {
    config.invitationWorkerExpectedTargets = invitationWorkerExpectedTargets;
  }
  return config;
}

function targetsEndpoint(baseUrl: URL): URL {
  const endpoint = new URL(baseUrl.href);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/api/v1/targets';
  endpoint.search = 'state=active';
  endpoint.hash = '';
  return endpoint;
}

function rulesEndpoint(baseUrl: URL): URL {
  const endpoint = new URL(baseUrl.href);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/api/v1/rules';
  endpoint.search = 'type=alert';
  endpoint.hash = '';
  return endpoint;
}

interface ParsedTarget {
  job: string | undefined;
  health: string;
}

interface ParsedAlertRule {
  name: string;
  health: string;
  type: string;
}

interface ParsedRuleGroup {
  name: string;
  rules: ParsedAlertRule[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseActiveTargets(payload: unknown): ParsedTarget[] {
  if (!isRecord(payload) || payload.status !== 'success' || !isRecord(payload.data) || !Array.isArray(payload.data.activeTargets)) {
    throw new MonitoringPreflightError('protocol', 'The Prometheus targets response was malformed.');
  }
  return payload.data.activeTargets.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.labels) || typeof entry.health !== 'string') {
      throw new MonitoringPreflightError('protocol', 'The Prometheus targets response was malformed.');
    }
    if (entry.labels.job !== undefined && typeof entry.labels.job !== 'string') {
      throw new MonitoringPreflightError('protocol', 'The Prometheus targets response was malformed.');
    }
    return { job: entry.labels.job as string | undefined, health: entry.health };
  });
}

function parseRuleGroups(payload: unknown): ParsedRuleGroup[] {
  const malformed = () => new MonitoringPreflightError('protocol', 'The Prometheus rules response was malformed.');
  if (!isRecord(payload) || payload.status !== 'success' || !isRecord(payload.data) || !Array.isArray(payload.data.groups)) {
    throw malformed();
  }
  return payload.data.groups.map((group) => {
    if (!isRecord(group) || typeof group.name !== 'string' || !Array.isArray(group.rules)) {
      throw malformed();
    }
    return {
      name: group.name,
      rules: group.rules.map((rule) => {
        if (!isRecord(rule) || typeof rule.name !== 'string' || typeof rule.health !== 'string' || typeof rule.type !== 'string') {
          throw malformed();
        }
        return { name: rule.name, health: rule.health, type: rule.type };
      }),
    };
  });
}

const REQUIRED_RULE_NAMES: ReadonlySet<string> = new Set(FOUNDATION_ALERT_RULES);

function evaluateFoundationRules(groups: ParsedRuleGroup[]): FoundationRulesReport {
  const matching = groups.filter((group) => group.name === FOUNDATION_RULE_GROUP);
  const seen = new Map<string, { count: number; ok: boolean }>();
  for (const group of matching) {
    for (const rule of group.rules) {
      if (rule.type !== 'alerting' || !REQUIRED_RULE_NAMES.has(rule.name)) continue;
      const entry = seen.get(rule.name) ?? { count: 0, ok: true };
      entry.count += 1;
      if (rule.health !== 'ok') entry.ok = false;
      seen.set(rule.name, entry);
    }
  }
  const entries = [...seen.values()];
  return {
    required: FOUNDATION_ALERT_RULES.length,
    observed: seen.size,
    healthy: entries.filter((entry) => entry.count === 1 && entry.ok).length,
    groups: matching.length,
    duplicates: entries.filter((entry) => entry.count > 1).length,
  };
}

export function foundationRulesPassed(report: FoundationRulesReport): boolean {
  return report.groups === 1
    && report.observed === report.required
    && report.duplicates === 0
    && report.healthy === report.observed;
}

export async function runMonitoringPreflight(
  config: MonitoringPreflightConfig,
  request?: typeof fetch,
): Promise<MonitoringPreflightReport> {
  let payload: unknown;
  try {
    payload = await fetchPreflightJson(targetsEndpoint(config.baseUrl), request);
  } catch {
    throw new MonitoringPreflightError('transport', 'The Prometheus API did not return a usable response.');
  }

  const targets = parseActiveTargets(payload);
  const report: MonitoringPreflightReport = {
    api: { expected: config.apiExpectedTargets, observed: 0, up: 0 },
    worker: { expected: config.workerExpectedTargets, observed: 0, up: 0 },
  };
  if (config.invitationWorkerExpectedTargets !== undefined) {
    report.invitationWorker = { expected: config.invitationWorkerExpectedTargets, observed: 0, up: 0 };
  }
  for (const target of targets) {
    const counts = target.job === MONITORING_API_JOB
      ? report.api
      : target.job === MONITORING_WORKER_JOB
        ? report.worker
        : target.job === MONITORING_INVITATION_WORKER_JOB
          ? report.invitationWorker
          : undefined;
    if (counts === undefined) continue;
    counts.observed += 1;
    if (target.health === 'up') counts.up += 1;
  }

  if (config.verifyFoundationRules) {
    let rulesPayload: unknown;
    try {
      rulesPayload = await fetchPreflightJson(rulesEndpoint(config.baseUrl), request);
    } catch {
      throw new MonitoringPreflightError('transport', 'The Prometheus API did not return a usable response.');
    }
    report.rules = evaluateFoundationRules(parseRuleGroups(rulesPayload));
  }
  return report;
}

export function monitoringTargetsPassed(report: MonitoringPreflightReport): boolean {
  const counts = [report.api, report.worker];
  if (report.invitationWorker !== undefined) counts.push(report.invitationWorker);
  return counts.every(
    (entry) => entry.observed === entry.expected && entry.up === entry.observed,
  );
}

export function monitoringPreflightPassed(report: MonitoringPreflightReport): boolean {
  const rulesPassed = report.rules === undefined || foundationRulesPassed(report.rules);
  return monitoringTargetsPassed(report) && rulesPassed;
}
