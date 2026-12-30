import { writeReport } from './report-run.mjs';

// The bridge's writer: report.json and report.html (throws unless check is clean).
export function rebuild(runDir) {
  writeReport(runDir);
}
