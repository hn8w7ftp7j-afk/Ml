import HistoryBrowser from './history-browser.js';
import ArchivePanel from './archive-panel.js';
import RawSeenHistoryIndexPanel from './raw-seen-history-index-panel.js';
import RawHistoryMaintenancePanel from './raw-history-maintenance-panel.js';
import RawSeenHistoryAuditPanel from './raw-seen-history-audit-panel.js';
import LegacyHistoryPanel from './legacy-history-panel.js';
import RawMarketCoveragePanel from './raw-market-coverage-panel.js';

export const metadata = { title: '歷史盤口｜Sports Analysis' };

export default async function MarketLineHistoryPage({ searchParams }) {
  const { rawLeague, boardDate } = await searchParams || {};
  if (rawLeague === 'EPL' || rawLeague === 'UCL') {
    const name = rawLeague === 'EPL' ? '英超' : '歐冠';
    return <main className="appShell">
      <h1>{name}已保存的歷史盤口</h1>
      <a className="secondary" href={`/?sport=${rawLeague}&view=markets`}>回到{name}全部盤口</a>
      <RawSeenHistoryIndexPanel key={rawLeague} initialLeague={rawLeague} boardDate={boardDate}/>
    </main>;
  }
  return <HistoryBrowser><RawHistoryMaintenancePanel/><RawMarketCoveragePanel/><RawSeenHistoryAuditPanel/><RawSeenHistoryIndexPanel/><LegacyHistoryPanel/><ArchivePanel/></HistoryBrowser>;
}
