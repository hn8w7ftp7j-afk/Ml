import { sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';

// Diagnostics describe an observation, never a live-board save or upload
// authority. Log only the existing allow-listed evidence after its durable ACK.
export function logReaderDiagnosticReceipt(input, receipt, emit = console.info) {
  try {
    const report = sanitizeDiagnosticReport(input);
    const received = Date.parse(receipt?.receivedAt || '');
    if (receipt?.ok !== true || receipt?.durable !== true || receipt.reportId !== report.reportId
      || !Number.isFinite(received)) return false;
    const common = {
      reportId: report.reportId,
      createdAt: report.createdAt, receivedAt: new Date(received).toISOString(),
      readerVersion: report.readerVersion, extensionManifestVersion: report.extensionManifestVersion,
      tabCount: report.tabCount, silentTabCount: report.silentTabCount,
      exceptionCode: report.exceptionCode,
    };
    let logged = false;
    if (report.leagues.NBA) {
      const event = { code: 'NBA_READER_DIAGNOSTIC_SAVED', ...common, diagnostic: report.leagues.NBA };
      emit('[NBA_READER_DIAGNOSTIC_SAVED]', JSON.stringify(event));
      logged = true;
    }
    // Keep scan counts separate from league-specific outcomes. Older Readers
    // without scan evidence must remain distinguishable from zero detections.
    const scan = report.frameScan;
    const leagues = {};
    for (const league of ['EPL', 'UCL']) {
      const row = report.leagues[league];
      if (!row) continue;
      const { state, errorCode, issues, rawGameCount, marketCount } = row;
      leagues[league] = { state, errorCode, issues, rawGameCount, marketCount,
        ...(row.sourceRecovery ? { sourceRecovery: row.sourceRecovery } : {}),
        boardIssues: [...new Set(row.boards.flatMap(board => board.issues))],
        layout: scan?.soccer[league] ?? null };
    }
    if (Object.keys(leagues).length) {
      const frames = scan ? { attempted: scan.attempted, replied: scan.replied, noReply: scan.noReply,
        versionMismatch: scan.versionMismatch, rejected: scan.rejected,
        enumerationFailures: scan.enumerationFailures, processingErrors: scan.processingErrors } : null;
      emit('[SOCCER_READER_DIAGNOSTIC_SAVED]', JSON.stringify({
        code: 'SOCCER_READER_DIAGNOSTIC_SAVED', ...common, syncTrigger: report.syncTrigger,
        autoEnabled: report.autoEnabled, foreground: report.foreground, frames, leagues,
      }));
      logged = true;
    }
    return logged;
  } catch {
    // A log failure must not revoke a successfully persisted receipt or cause
    // the Reader to retry an already acknowledged market-independent report.
    return false;
  }
}
