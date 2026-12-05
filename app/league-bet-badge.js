export default function LeagueBetBadge({ summary }) {
  if (!summary?.label) return null;
  const historical = summary.state === 'historical' || summary.state === 'historical_all_bet';
  const scope = historical ? '上次達標' : summary.partial ? '已核對的高分候選' : '高分候選';
  const counts = summary.recorded == null ? '' : `${scope} ${summary.total} 筆｜已下注 ${summary.recorded} 筆｜未下注 ${summary.unbet} 筆`;
  return <small className={`leagueBetBadge bet-${summary.state}`} data-league-bet-state={summary.state}
    title={counts || summary.label}>
    {summary.label}
    {counts && !historical && <span className="leagueBetCount" aria-label={counts}>{summary.recorded}/{summary.total}</span>}
  </small>;
}
