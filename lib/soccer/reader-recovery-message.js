// Reader recovery is a request to re-read a league, never proof of a new quote.
const repair = '確認沒有未完成的操作後，在泰8足球頁按 R「修復讀取」。';
const silent = {
  WAITING: '原分頁尚未取得新盤，等待再次檢查。',
  RELOAD_PENDING: '分頁正在重新載入或等待回應，尚未收到新盤。',
  REQUESTED: '原分頁未取得新盤，已要求重整，等待新盤。',
  RETRY_REQUESTED: '重整後仍未取得新盤，已要求再次重整，等待新盤。',
  RETRY_EXHAUSTED: '已達自動重試上限，仍未收到新盤。' + repair,
  PROTECTED: '無法確認分頁是否閒置，暫停重整。' + repair,
  UNCONFIRMED: '無法確認原分頁，暫停重整。請確認泰8足球盤面已開啟。',
  FAILED: '原分頁未取得新盤，自動重整失敗。' + repair,
};
const stale = {
  PROTECTED: '分頁受保護',
  PROTECTED_EDITED: '分頁曾編輯表單',
  PROTECTED_FIELD: '畫面有輸入欄位',
  PROTECTED_FRAME: '子畫面仍開啟或有焦點',
  PROTECTED_DIALOG: '對話框尚未關閉',
  PROTECTED_BUSY: '分頁忙碌或正在載入',
  PROTECTED_CHECK: '未確認分頁是否閒置',
  SOURCE_CHANGED: '分頁或場次已變動，或上次確認已逾時',
  ATTEMPTED: '已嘗試重整，尚未收到新盤',
  NO_RECEIPT: '本頁尚無可核對的同步回條',
  NOT_ELIGIBLE: '目前不符合自動重整條件',
  FAILED: '自動重整失敗',
};

export function soccerRecoveryMessage(league, row) {
  if (!['EPL', 'UCL'].includes(league)) return '';
  const { state, errorCode, sourceRecovery: code, recoveryLeague } = row;
  if (['disconnected', 'missing'].includes(state) && !errorCode && recoveryLeague === league)
    return Object.hasOwn(silent, code) ? silent[code] : '';
  if (state !== 'error' || errorCode !== 'stale-soccer-source-update') return '';
  if (code === 'PROTECTED_RECENT') return '剛開啟或操作過分頁。請保持閒置，滿 3 分鐘後 R 會再檢查。';
  if (code === 'REQUESTED') return '已要求重整，等待新盤。';
  return (Object.hasOwn(stale, code) ? stale[code] + '。' : '') + repair;
}
