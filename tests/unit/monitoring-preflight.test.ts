import { describe, expect, it } from 'vitest';

import {
  FOUNDATION_ALERT_RULES,
  MonitoringPreflightError,
  foundationRulesPassed,
  monitoringPreflightPassed,
  monitoringTargetsPassed,
  readMonitoringPreflightConfig,
  runMonitoringPreflight,
} from '../../src/platform/monitoring-preflight.js';

const ENV = {
  PROMETHEUS_URL: 'https://collector.internal.example/prometheus',
  PROMETHEUS_EXPECT_API_TARGETS: '2',
  PROMETHEUS_EXPECT_WORKER_TARGETS: '1',
};

const RULES_ENV = { ...ENV, PROMETHEUS_VERIFY_FOUNDATION_RULES: 'true' };

const INVITATION_ENV = { ...ENV, PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS: '2' };

function targetsPayload(targets: Array<{ job?: string; health?: string }>) {
  return {
    status: 'success',
    data: {
      activeTargets: targets.map((target) => ({
        discoveredLabels: {},
        labels: target.job === undefined ? {} : { job: target.job },
        scrapePool: 'default',
        scrapeUrl: 'http://127.0.0.1:9100/metrics',
        globalUrl: 'http://127.0.0.1:9100/metrics',
        lastError: '',
        lastScrape: '2026-11-23T00:00:00Z',
        lastScrapeDuration: 0.01,
        health: target.health ?? 'up',
        scrapeInterval: '30s',
        scrapeTimeout: '10s',
      })),
    },
  };
}

function stubFetch(payload: unknown, status = 200) {
  const calls: string[] = [];
  const request = (async (input: unknown) => {
    calls.push(String(input));
    return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { request, calls };
}

function failingFetch() {
  const request = (async () => {
    throw new Error('connect ECONNREFUSED 10.0.0.1:9090');
  }) as typeof fetch;
  return request;
}

function rulesPayload(groups: Array<{ name: string; rules: Array<{ name: string; health?: string }> }>) {
  return {
    status: 'success',
    data: {
      groups: groups.map((group) => ({
        name: group.name,
        file: '/etc/prometheus/companion.rules.yml',
        interval: 30,
        rules: group.rules.map((rule) => ({
          name: rule.name,
          query: 'up',
          duration: 300,
          health: rule.health ?? 'ok',
          lastError: '',
          type: 'alerting',
          annotations: {},
        })),
      })),
    },
  };
}

function foundationGroup(rules?: Array<{ name: string; health?: string }>) {
  return {
    name: 'companion-foundation',
    rules: rules ?? FOUNDATION_ALERT_RULES.map((name) => ({ name })),
  };
}

function stubRoutedFetch(targets: unknown, rules: unknown) {
  const calls: string[] = [];
  const request = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const payload = url.includes('/api/v1/rules') ? rules : targets;
    return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { request, calls };
}

describe('readMonitoringPreflightConfig', () => {
  it('accepts an HTTPS base URL and explicit expected counts', () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    expect(config.baseUrl.href).toBe('https://collector.internal.example/prometheus');
    expect(config.apiExpectedTargets).toBe(2);
    expect(config.workerExpectedTargets).toBe(1);
  });

  it('accepts HTTP only on literal loopback addresses', () => {
    for (const url of ['http://127.0.0.1:9090', 'http://127.10.20.30', 'http://[::1]:9090']) {
      const config = readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_URL: url });
      expect(config.baseUrl.href).toBe(new URL(url).href);
    }
  });

  it('rejects HTTP on non-loopback and non-HTTP(S) schemes', () => {
    for (const url of [
      'http://collector.internal.example',
      'http://localhost:9090',
      'http://10.0.0.1:9090',
      'ftp://127.0.0.1',
      'not a url',
    ]) {
      expect(() => readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_URL: url }), url)
        .toThrowError(MonitoringPreflightError);
    }
  });

  it('rejects credentials, query, and fragment in the base URL', () => {
    for (const url of [
      'https://user:pass@collector.internal.example',
      'https://user@collector.internal.example',
      'https://collector.internal.example?foo=bar',
      'https://collector.internal.example?',
      'https://collector.internal.example#frag',
      'https://collector.internal.example#',
    ]) {
      expect(() => readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_URL: url }), url)
        .toThrowError(MonitoringPreflightError);
    }
  });

  it('requires explicit positive integer counts from 1 to 1000', () => {
    for (const [setting, value] of [
      ['PROMETHEUS_EXPECT_API_TARGETS', undefined],
      ['PROMETHEUS_EXPECT_API_TARGETS', ''],
      ['PROMETHEUS_EXPECT_API_TARGETS', '0'],
      ['PROMETHEUS_EXPECT_API_TARGETS', '02'],
      ['PROMETHEUS_EXPECT_API_TARGETS', '2e0'],
      ['PROMETHEUS_EXPECT_API_TARGETS', ' 2'],
      ['PROMETHEUS_EXPECT_API_TARGETS', '1001'],
      ['PROMETHEUS_EXPECT_API_TARGETS', '-1'],
      ['PROMETHEUS_EXPECT_API_TARGETS', '2.5'],
      ['PROMETHEUS_EXPECT_API_TARGETS', 'two'],
      ['PROMETHEUS_EXPECT_WORKER_TARGETS', undefined],
      ['PROMETHEUS_EXPECT_WORKER_TARGETS', '0'],
      ['PROMETHEUS_EXPECT_WORKER_TARGETS', '1001'],
    ] as const) {
      const env = { ...ENV, [setting]: value };
      expect(() => readMonitoringPreflightConfig(env), `${setting}=${value}`)
        .toThrowError(MonitoringPreflightError);
    }
    expect(readMonitoringPreflightConfig({
      ...ENV,
      PROMETHEUS_EXPECT_API_TARGETS: '1000',
      PROMETHEUS_EXPECT_WORKER_TARGETS: '1',
    }).apiExpectedTargets).toBe(1000);
  });

  it('defaults rule verification off and accepts only literal true or false', () => {
    expect(readMonitoringPreflightConfig({ ...ENV }).verifyFoundationRules).toBe(false);
    expect(readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_VERIFY_FOUNDATION_RULES: 'false' }).verifyFoundationRules).toBe(false);
    expect(readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_VERIFY_FOUNDATION_RULES: 'true' }).verifyFoundationRules).toBe(true);
    for (const value of ['', '1', '0', 'yes', 'TRUE', 'True', ' true', 'true ']) {
      expect(() => readMonitoringPreflightConfig({ ...ENV, PROMETHEUS_VERIFY_FOUNDATION_RULES: value }), value)
        .toThrowError(MonitoringPreflightError);
    }
  });

  it('omits the invitation worker targets setting by default', () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    expect('invitationWorkerExpectedTargets' in config).toBe(false);
  });

  it('accepts a canonical invitation worker target count from 1 to 1000', () => {
    expect(readMonitoringPreflightConfig({ ...INVITATION_ENV }).invitationWorkerExpectedTargets).toBe(2);
    expect(readMonitoringPreflightConfig({
      ...ENV,
      PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS: '1',
    }).invitationWorkerExpectedTargets).toBe(1);
    expect(readMonitoringPreflightConfig({
      ...ENV,
      PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS: '1000',
    }).invitationWorkerExpectedTargets).toBe(1000);
  });

  it('rejects empty, zero, out-of-range, and noncanonical invitation worker target counts', () => {
    for (const value of ['', '0', '00', '02', '2e0', ' 2', '2 ', '+2', '-1', '1001', '2.5', 'two']) {
      const env = { ...ENV, PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS: value };
      expect(() => readMonitoringPreflightConfig(env), `PROMETHEUS_EXPECT_INVITATION_WORKER_TARGETS=${value}`)
        .toThrowError(MonitoringPreflightError);
    }
  });
});

describe('runMonitoringPreflight', () => {
  it('counts only the two scrape jobs and preserves a reverse-proxy path prefix', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request, calls } = stubFetch(targetsPayload([
      { job: 'companion-api', health: 'up' },
      { job: 'companion-api', health: 'up' },
      { job: 'companion-worker', health: 'up' },
      { job: 'node-exporter', health: 'up' },
      { job: 'prometheus', health: 'up' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(calls).toEqual(['https://collector.internal.example/prometheus/api/v1/targets?state=active']);
    expect(report).toEqual({
      api: { expected: 2, observed: 2, up: 2 },
      worker: { expected: 1, observed: 1, up: 1 },
    });
    expect(monitoringPreflightPassed(report)).toBe(true);
  });

  it('reports a valid failed roster when counts or health do not match', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request } = stubFetch(targetsPayload([
      { job: 'companion-api', health: 'up' },
      { job: 'companion-api', health: 'down' },
      { job: 'companion-worker', health: 'up' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(report.api).toEqual({ expected: 2, observed: 2, up: 1 });
    expect(monitoringPreflightPassed(report)).toBe(false);
  });

  it('reports missing targets as a failed roster rather than an error', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request } = stubFetch(targetsPayload([
      { job: 'companion-api', health: 'up' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(report.api.observed).toBe(1);
    expect(report.worker.observed).toBe(0);
    expect(monitoringPreflightPassed(report)).toBe(false);
  });

  it('treats malformed responses as protocol failures', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const malformed = [
      JSON.stringify({ status: 'error', errorType: 'bad_data', error: 'secret detail' }),
      JSON.stringify({ status: 'success' }),
      JSON.stringify({ status: 'success', data: { activeTargets: 'nope' } }),
      JSON.stringify(targetsPayload([{ job: 42 as unknown as string }])),
      JSON.stringify({ status: 'success', data: { activeTargets: [{ labels: {}, health: 7 }] } }),
      JSON.stringify({ status: 'success', data: { activeTargets: [null] } }),
    ];
    for (const payload of malformed) {
      const { request } = stubFetch(payload);
      const failure = await runMonitoringPreflight(config, request).catch((error: unknown) => error);
      expect(failure, payload).toBeInstanceOf(MonitoringPreflightError);
      expect((failure as MonitoringPreflightError).kind).toBe('protocol');
      expect((failure as Error).message).not.toContain('secret detail');
    }
  });

  it('maps transport failures to a sanitized transport error', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const failure = await runMonitoringPreflight(config, failingFetch()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MonitoringPreflightError);
    expect((failure as MonitoringPreflightError).kind).toBe('transport');
    expect((failure as Error).message).not.toContain('10.0.0.1');
  });

  it('maps unusable endpoint bodies, including invalid JSON, to transport failures', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    for (const payload of ['not json', '']) {
      const { request } = stubFetch(payload);
      const failure = await runMonitoringPreflight(config, request).catch((error: unknown) => error);
      expect(failure, payload).toBeInstanceOf(MonitoringPreflightError);
      expect((failure as MonitoringPreflightError).kind).toBe('transport');
    }
  });

  it('propagates non-success HTTP statuses as transport failures', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request } = stubFetch('upstream exploded', 503);
    const failure = await runMonitoringPreflight(config, request).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MonitoringPreflightError);
    expect((failure as MonitoringPreflightError).kind).toBe('transport');
  });
});

describe('runMonitoringPreflight invitation worker targets', () => {
  const baseTargets = [
    { job: 'companion-api', health: 'up' },
    { job: 'companion-api', health: 'up' },
    { job: 'companion-worker', health: 'up' },
  ];

  it('ignores invitation worker targets and preserves the report when the setting is omitted', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request, calls } = stubFetch(targetsPayload([
      ...baseTargets,
      { job: 'companion-invitation-worker', health: 'up' },
      { job: 'companion-invitation-worker', health: 'down' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(calls).toEqual(['https://collector.internal.example/prometheus/api/v1/targets?state=active']);
    expect('invitationWorker' in report).toBe(false);
    expect(report).toEqual({
      api: { expected: 2, observed: 2, up: 2 },
      worker: { expected: 1, observed: 1, up: 1 },
    });
    expect(monitoringPreflightPassed(report)).toBe(true);
  });

  it('counts invitation worker targets from the single targets response and passes when exactly expected targets are up', async () => {
    const config = readMonitoringPreflightConfig({ ...INVITATION_ENV });
    const { request, calls } = stubFetch(targetsPayload([
      ...baseTargets,
      { job: 'companion-invitation-worker', health: 'up' },
      { job: 'companion-invitation-worker', health: 'up' },
      { job: 'node-exporter', health: 'up' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(calls).toEqual(['https://collector.internal.example/prometheus/api/v1/targets?state=active']);
    expect(report.invitationWorker).toEqual({ expected: 2, observed: 2, up: 2 });
    expect(monitoringPreflightPassed(report)).toBe(true);
  });

  it('fails when an expected invitation worker target is down', async () => {
    const config = readMonitoringPreflightConfig({ ...INVITATION_ENV });
    const { request } = stubFetch(targetsPayload([
      ...baseTargets,
      { job: 'companion-invitation-worker', health: 'up' },
      { job: 'companion-invitation-worker', health: 'down' },
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(report.invitationWorker).toEqual({ expected: 2, observed: 2, up: 1 });
    expect(monitoringPreflightPassed(report)).toBe(false);
  });

  it('fails when the invitation worker target roster is missing or has excess targets', async () => {
    const config = readMonitoringPreflightConfig({ ...INVITATION_ENV });
    const cases = [
      {
        targets: [{ job: 'companion-invitation-worker', health: 'up' }],
        expected: { expected: 2, observed: 1, up: 1 },
      },
      {
        targets: [
          { job: 'companion-invitation-worker', health: 'up' },
          { job: 'companion-invitation-worker', health: 'up' },
          { job: 'companion-invitation-worker', health: 'up' },
        ],
        expected: { expected: 2, observed: 3, up: 3 },
      },
      {
        targets: [],
        expected: { expected: 2, observed: 0, up: 0 },
      },
    ];
    for (const testCase of cases) {
      const { request } = stubFetch(targetsPayload([...baseTargets, ...testCase.targets]));
      const report = await runMonitoringPreflight(config, request);
      expect(report.invitationWorker, JSON.stringify(testCase.targets)).toEqual(testCase.expected);
      expect(monitoringPreflightPassed(report), JSON.stringify(testCase.targets)).toBe(false);
      expect(monitoringTargetsPassed(report), JSON.stringify(testCase.targets)).toBe(false);
    }
  });
});

describe('runMonitoringPreflight foundation rules', () => {
  const healthyTargets = targetsPayload([
    { job: 'companion-api', health: 'up' },
    { job: 'companion-api', health: 'up' },
    { job: 'companion-worker', health: 'up' },
  ]);

  it('makes no rules request and adds no report section by default', async () => {
    const config = readMonitoringPreflightConfig({ ...ENV });
    const { request, calls } = stubRoutedFetch(healthyTargets, rulesPayload([foundationGroup()]));

    const report = await runMonitoringPreflight(config, request);

    expect(calls).toEqual(['https://collector.internal.example/prometheus/api/v1/targets?state=active']);
    expect(report.rules).toBeUndefined();
    expect(monitoringPreflightPassed(report)).toBe(true);
  });

  it('does not count a recording rule with a required alert name', async () => {
    const payload = rulesPayload([foundationGroup()]);
    payload.data.groups[0]!.rules[0]!.type = 'recording';
    const { request } = stubRoutedFetch(healthyTargets, payload);
    const report = await runMonitoringPreflight(readMonitoringPreflightConfig(RULES_ENV), request);
    expect(report.rules).toMatchObject({ observed: 5, healthy: 5 });
    expect(monitoringPreflightPassed(report)).toBe(false);
  });

  it('fetches alert rules with the type filter and reports counts when opted in', async () => {
    const config = readMonitoringPreflightConfig({ ...RULES_ENV });
    const { request, calls } = stubRoutedFetch(healthyTargets, rulesPayload([
      { name: 'unrelated-group', rules: [{ name: 'OtherAlert' }] },
      foundationGroup([
        ...FOUNDATION_ALERT_RULES.map((name) => ({ name })),
        { name: 'CompanionExtraAlert' },
      ]),
    ]));

    const report = await runMonitoringPreflight(config, request);

    expect(calls).toEqual([
      'https://collector.internal.example/prometheus/api/v1/targets?state=active',
      'https://collector.internal.example/prometheus/api/v1/rules?type=alert',
    ]);
    expect(report.rules).toEqual({ required: 6, observed: 6, healthy: 6, groups: 1, duplicates: 0 });
    expect(foundationRulesPassed(report.rules!)).toBe(true);
    expect(monitoringPreflightPassed(report)).toBe(true);
  });

  it('fails when the companion-foundation group is absent or duplicated', async () => {
    const config = readMonitoringPreflightConfig({ ...RULES_ENV });
    for (const groups of [
      [{ name: 'other-group', rules: FOUNDATION_ALERT_RULES.map((name) => ({ name })) }],
      [foundationGroup(), foundationGroup()],
    ]) {
      const { request } = stubRoutedFetch(healthyTargets, rulesPayload(groups));
      const report = await runMonitoringPreflight(config, request);
      expect(report.rules!.observed).toBe(groups.length === 2 ? 6 : 0);
      expect(monitoringPreflightPassed(report)).toBe(false);
    }
  });

  it('fails when a required rule is missing, duplicated, or not healthy', async () => {
    const config = readMonitoringPreflightConfig({ ...RULES_ENV });
    const cases: Array<Array<{ name: string; health?: string }>> = [
      FOUNDATION_ALERT_RULES.slice(1).map((name) => ({ name })),
      [
        ...FOUNDATION_ALERT_RULES.map((name) => ({ name })),
        { name: 'CompanionApiHighErrorRate' },
      ],
      FOUNDATION_ALERT_RULES.map((name) => ({
        name,
        health: name === 'CompanionDiagnosticQueueStalled' ? 'err' : 'ok',
      })),
      FOUNDATION_ALERT_RULES.map((name) => ({
        name,
        health: name === 'CompanionApiScrapeTargetDown' ? 'unknown' : 'ok',
      })),
    ];
    for (const rules of cases) {
      const { request } = stubRoutedFetch(healthyTargets, rulesPayload([foundationGroup(rules)]));
      const report = await runMonitoringPreflight(config, request);
      expect(report.rules, JSON.stringify(rules)).toBeDefined();
      expect(monitoringPreflightPassed(report), JSON.stringify(rules)).toBe(false);
    }
  });

  it('treats malformed rules responses as sanitized protocol failures', async () => {
    const config = readMonitoringPreflightConfig({ ...RULES_ENV });
    const malformed = [
      JSON.stringify({ status: 'error', errorType: 'bad_data', error: 'secret detail' }),
      JSON.stringify({ status: 'success' }),
      JSON.stringify({ status: 'success', data: { groups: 'nope' } }),
      JSON.stringify({ status: 'success', data: { groups: [{ name: 'companion-foundation', rules: 'nope' }] } }),
      JSON.stringify({ status: 'success', data: { groups: [{ name: 'g', rules: [{ name: 1, health: 'ok' }] }] } }),
      'not json',
    ];
    for (const payload of malformed) {
      const { request } = stubRoutedFetch(healthyTargets, payload);
      const failure = await runMonitoringPreflight(config, request).catch((error: unknown) => error);
      expect(failure, payload).toBeInstanceOf(MonitoringPreflightError);
      expect((failure as Error).message).not.toContain('secret detail');
    }
  });

  it('maps rules endpoint transport failures to a sanitized transport error', async () => {
    const config = readMonitoringPreflightConfig({ ...RULES_ENV });
    const request = (async (input: unknown) => {
      if (String(input).includes('/api/v1/rules')) {
        throw new Error('connect ECONNREFUSED 10.0.0.1:9090');
      }
      return new Response(JSON.stringify(healthyTargets), { status: 200 });
    }) as typeof fetch;
    const failure = await runMonitoringPreflight(config, request).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MonitoringPreflightError);
    expect((failure as MonitoringPreflightError).kind).toBe('transport');
    expect((failure as Error).message).not.toContain('10.0.0.1');
  });
});
