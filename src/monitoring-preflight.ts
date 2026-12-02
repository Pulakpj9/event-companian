import {
  MonitoringPreflightError,
  foundationRulesPassed,
  monitoringPreflightPassed,
  monitoringTargetsPassed,
  readMonitoringPreflightConfig,
  runMonitoringPreflight,
} from './platform/monitoring-preflight.js';

function printReport(report: Awaited<ReturnType<typeof runMonitoringPreflight>>) {
  console.info(`companion-api expected=${report.api.expected} observed=${report.api.observed} up=${report.api.up}`);
  console.info(`companion-worker expected=${report.worker.expected} observed=${report.worker.observed} up=${report.worker.up}`);
  if (report.invitationWorker !== undefined) {
    console.info(`companion-invitation-worker expected=${report.invitationWorker.expected} observed=${report.invitationWorker.observed} up=${report.invitationWorker.up}`);
  }
  if (report.rules !== undefined) {
    console.info(`companion-foundation-rules required=${report.rules.required} observed=${report.rules.observed} healthy=${report.rules.healthy}`);
  }
}

async function main() {
  const config = readMonitoringPreflightConfig(process.env);
  const report = await runMonitoringPreflight(config);
  printReport(report);
  if (!monitoringPreflightPassed(report)) {
    if (!monitoringTargetsPassed(report)) {
      console.error('The collector target roster does not match the expected healthy replica counts.');
    }
    if (report.rules !== undefined && !foundationRulesPassed(report.rules)) {
      console.error('The collector does not report every Foundation alert rule as healthy.');
    }
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof MonitoringPreflightError ? error.message : 'The monitoring preflight failed.');
  process.exitCode = 1;
});
