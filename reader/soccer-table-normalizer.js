(() => {
  const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const homeMarker = /[\[［【(（]\s*主\s*[\]］】)）]/u;
  const props = /角球|副牌|CORNERS?|罰牌|罚牌|卡牌|黃牌|黄牌|紅牌|红牌|BOOKINGS?/i;
  const date = /^\d{1,2}[/-]\d{1,2}$/;
  const time = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
  const water = /^\d{1,4}\.\d{1,3}$/;
  const line = '\\d+(?:\\.\\d+)?(?:平|[+-]\\d{1,3})?';
  const scope = /(?:全場|全场|上半場|上半场|上半|第[一1]半場|第[一1]半场|FULL[ -]?TIME|FIRST\s+HALF|1ST\s+HALF|\bFT\b|\bHT\b|\b1H\b)/gi;

  function columnKey(value) {
    const text = clean(value).replace(scope, '').replace(/[\s:：()（）-]/g, '');
    return ({ 時間: 'time', 时间: 'time', 主客隊伍: 'teams', 主客队伍: 'teams', 隊伍: 'teams', 队伍: 'teams',
      獨贏: 'moneyline', 独赢: 'moneyline', 讓球: 'runline', 让球: 'runline', 讓分: 'runline', 让分: 'runline',
      大小: 'total', 大小盤: 'total', 大小盘: 'total' })[text] || null;
  }

  function columns(record) {
    const values = (record.cells || []).map(cell => ({ key: columnKey(cell.text), text: clean(cell.text), left: cell.left, right: cell.right }));
    if (!values.some(cell => cell.key === 'time') || !values.some(cell => cell.key === 'teams')
      || !values.some(cell => cell.key === 'runline') || !values.some(cell => cell.key === 'total')) return null;
    if (values.some(cell => !Number.isFinite(cell.left) || !Number.isFinite(cell.right) || cell.right <= cell.left)) return null;
    return values.sort((a, b) => a.left - b.left);
  }

  // A desktop board can use DIV rows or independent nested TABLEs for its
  // header, league title and games. Share only explicitly observed horizontal
  // column boundaries, never a tag name, URL or a neighbouring board's cells.
  function geometryGroups(records) {
    const ranges = new Map();
    for (const record of records) {
      const header = columns(record);
      if (!header) continue;
      const left = header[0].left, right = header.at(-1).right;
      const key = `${Math.round(left)}:${Math.round(right)}`;
      if (!ranges.has(key)) ranges.set(key, { left, right });
    }
    return [...ranges.values()].slice(0, 32).map(({ left, right }) => records.filter(record => {
      const cells = record.cells || [];
      const start = cells.length ? Math.min(...cells.map(cell => cell.left)) : record.left;
      const end = cells.length ? Math.max(...cells.map(cell => cell.right)) : record.right;
      const text = clean(record.text);
      const boundary = cells.length === 1 && Math.abs(start - left) <= 8 && end - start >= (right - left) * 0.7
        && text.length <= 240 && !homeMarker.test(text) && !/\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(text);
      return start >= left - 2 && end <= right + 2 || boundary;
    }));
  }

  // Use the complete header cell boundaries. A neighbouring odd/even or half
  // market never contributes text to a goal quote, including the final column.
  function bands(records, column, carryPaint) {
    const parts = [];
    for (const record of records) for (const cell of record.cells || []) {
      if (cell.left < column.left - 2 || cell.right > column.right + 2) continue;
      const rows = cell.rows?.length ? cell.rows : (cell.lines || [cell.text]).map((text, index) => ({ text, top: cell.top + index * 18, left: cell.left }));
      for (const part of rows) {
        const text = clean(part.text);
        if (text && Number.isFinite(part.top)) {
          const item = { text, top: part.top, left: part.left ?? cell.left };
          carryPaint?.(item, [part]);
          parts.push(item);
        }
      }
    }
    const result = [];
    for (const part of parts.sort((a, b) => a.top - b.top || a.left - b.left)) {
      let band = result.find(value => Math.abs(value.top - part.top) <= 5);
      if (!band) { band = { top: part.top, parts: [] }; result.push(band); }
      if (!band.parts.some(value => value.text === part.text && Math.abs(value.left - part.left) < 2)) band.parts.push(part);
    }
    return result.map(band => {
      const item = { top: band.top, text: clean(band.parts.sort((a, b) => a.left - b.left).map(part => part.text).join(' ')) };
      carryPaint?.(item, band.parts);
      return item;
    });
  }

  function teamQuoteRows(rows, teams) {
    if (rows.length !== 2) return null;
    const aligned = teams.map(team => rows.filter(row => Math.abs(row.top - team.top) <= 6));
    return aligned.every(matches => matches.length === 1) && aligned[0][0] !== aligned[1][0] ? aligned.map(matches => matches[0].text) : null;
  }
  function quote(key, rows, teams, home) {
    if (!rows.length) return { pair: ['', ''] };
    if (rows.every(row => /^[-－—]$/.test(row.text))) {
      if (rows.length !== (key === 'moneyline' ? 3 : 2)) return null;
      return { pair: rows.map(row => row.text) };
    }
    const texts = rows.map(row => row.text);
    if (key === 'moneyline') {
      if (rows.length !== 3 || texts.some(text => !water.test(text))) return null;
      const sides = teams.map(team => rows.filter(row => Math.abs(row.top - team.top) <= 6));
      if (sides.some(values => values.length !== 1) || sides[0][0] === sides[1][0]) return null;
      const draw = rows.filter(row => !sides.some(values => values[0] === row));
      if (draw.length !== 1) return null;
      return { pair: [`主勝 ${sides[home][0].text}`, `和 ${draw[0].text}`, `客勝 ${sides[1 - home][0].text}`] };
    }
    if (key === 'runline') {
      const sides = teamQuoteRows(rows, teams);
      if (!sides) return null;
      const values = sides.map(text => clean(text).replace(/＋/g, '+').replace(/[－–—−]/g, '-'));
      const hasLine = new RegExp(`^${line}\\s+\\d{1,4}\\.\\d{1,3}$`);
      if (values.filter(text => hasLine.test(text)).length !== 1 || values.some(text => !hasLine.test(text) && !water.test(text))) return null;
      return { pair: [values[1 - home], values[home]] };
    }
    if (key === 'total') {
      if (rows.length !== 2) return null;
      // Preserve the line and price tokens; canonicalise only the display
      // order "3平 大" to the existing soccer parser's "大3平" grammar.
      const values = texts.map(text => text.replace(/＋/g, '+').replace(/[－–—−]/g, '-'));
      const before = new RegExp(`^(${line})\\s*大\\s+(\\d{1,4}\\.\\d{1,3})$`);
      const over = values.map(text => text.replace(before, '大$1 $2'));
      const overPattern = new RegExp(`^大${line}\\s+\\d{1,4}\\.\\d{1,3}$`);
      const upper = over.filter(text => overPattern.test(text)), lower = over.filter(text => /^小\s+\d{1,4}\.\d{1,3}$/.test(text));
      return upper.length === 1 && lower.length === 1 ? { pair: [upper[0], lower[0]] } : null;
    }
    return null;
  }

  function normalize(groups, league, carryPaint) {
    const registry = globalThis.Tai888LeagueRegistry, tables = new Map(), identities = new Set(), issues = new Set();
    let label = '', excludedProps = 0, rawTableRowCount = 0, headerCount = 0, markerCount = 0, skippedAlternativeCount = 0;
    const samples = [], rejectedSamples = [], quoteFailures = [];
    const identityFailureCounts = { identityDateFailures: 0, identityTimeFailures: 0, identityTeamCountFailures: 0,
      identityUnresolvedTeamFailures: 0, identityDuplicateTeamFailures: 0, identityHomeMarkerFailures: 0 };
    // These are page/table positions, not a competition's capture budget.
    // Walk every observed boundary so preceding foreign tables and rows cannot
    // hide a later valid league. Parser and transport bounds remain separate.
    for (const records of (Array.isArray(groups) ? groups : [])) {
      let header = null, sectionTitle = '', accepted = false, pending = [];
      function flush() {
        if (!pending.length || !accepted || !header) { pending = []; return; }
        const records = pending; pending = []; rawTableRowCount++;
        const rowSamples = [];
        for (const record of records.slice(0, 8)) {
          const cells = (record.cells || []).filter(cell => header.some(column => cell.left >= column.left - 2 && cell.right <= column.right + 2))
            .slice(0, 12).map(cell => ({ left: Math.round(cell.left), right: Math.round(cell.right),
              lines: (cell.rows?.length ? cell.rows.map(row => row.text) : cell.lines || [cell.text]).slice(0, 4).map(value => clean(value).slice(0, 100)) }));
          if (cells.length) rowSamples.push({ tag: record.tag, top: Math.round(record.top), left: Math.round(record.left), right: Math.round(record.right), cells });
        }
        samples.push(...rowSamples.slice(0, Math.max(0, 8 - samples.length)));
        const timeColumn = header.find(cell => cell.key === 'time'), teamColumn = header.find(cell => cell.key === 'teams');
        const times = bands(records, timeColumn).map(row => row.text).filter(value => date.test(value) || time.test(value));
        const day = times.filter(value => date.test(value)), clock = times.filter(value => time.test(value));
        // The public desktop template renders Material Icons in the third
        // team row. Their DOM text is literally "grade" / "lock", even when
        // the screen shows only a star or padlock. Exclude only those exact
        // icon labels; an arbitrary third team/text still rejects the match.
        const names = bands(records, teamColumn).filter(row => !/^(?:[★☆*\s]+|grade(?:\s+lock)?|lock(?:\s+grade)?)$/i.test(row.text));
        if (names.some(row => props.test(row.text))) { excludedProps++; return; }
        const teams = names.map(row => ({ ...row, team: globalThis.Tai888SoccerTeams?.resolve(row.text) }));
        const identityFailures = { identityDateFailures: day.length !== 1, identityTimeFailures: clock.length !== 1,
          identityTeamCountFailures: teams.length !== 2, identityUnresolvedTeamFailures: teams.some(row => !row.team),
          identityDuplicateTeamFailures: teams.length === 2 && teams.every(row => row.team) && teams[0].team.key === teams[1].team.key,
          identityHomeMarkerFailures: teams.filter(row => homeMarker.test(row.text)).length !== 1 };
        if (Object.values(identityFailures).some(Boolean)) {
          // Fixed numeric reasons explain a rejection without publishing team
          // names or DOM. A row may fail more than one independent condition.
          for (const key of Object.keys(identityFailureCounts)) if (identityFailures[key]) identityFailureCounts[key]++;
          rejectedSamples.push(...rowSamples.slice(0, Math.max(0, 8 - rejectedSamples.length)));
          issues.add('SOCCER_TABLE_IDENTITY_INVALID'); return;
        }
        const home = homeMarker.test(teams[0].text) ? 0 : 1, evidence = [];
        const boardTime = clock[0].padStart(5, '0');
        const identity = [day[0], boardTime, teams[1 - home].team.key, teams[home].team.key].join('|');
        const quoteColumns = header.filter(cell => ['runline', 'total', 'moneyline'].includes(cell.key));
        const quoteBands = quoteColumns.map(column => ({ column, rows: bands(records, column, carryPaint) }));
        // Resolve unreadable quote rows after scanning every alternative, so
        // a healthy row may appear before or after the failed row. Never fill
        // its missing outcomes from another row or mark it locked.
        const hasLock = quoteBands.some(({ rows }) => rows.some(row => /(?:^|\s)[-－—](?:\s|$)/.test(row.text)));
        for (const { column, rows } of quoteBands) {
          const period = registry.soccerPeriodEvidence({ sectionTitle, headers: header.map(cell => cell.text), marketHeader: column.text });
          if (period.status === 'EXCLUDED') continue;
          const raw = quote(column.key, rows, teams, home);
          if (!raw) {
            rejectedSamples.push(...rowSamples.slice(0, Math.max(0, 8 - rejectedSamples.length)));
            quoteFailures.push({ identity, hasLock });
            return;
          }
          evidence.push({ key: column.key, header: column.text, period: period.period, rows, ...raw });
        }
        if (!evidence.some(item => item.pair.some(Boolean))) return;
        if (new Set(evidence.map(item => `${item.key}:${item.period}`)).size !== evidence.length) { issues.add('SOCCER_TABLE_HEADERS_AMBIGUOUS'); return; }
        identities.add(identity);
        for (const period of new Set(evidence.map(item => item.period))) {
          const selected = evidence.filter(item => item.period === period);
          const rawHeaders = [timeColumn.text, teamColumn.text, ...['runline', 'total', 'moneyline'].map(key => selected.find(item => item.key === key)?.header || ''),
            ...header.filter(cell => !cell.key).map(cell => cell.text)];
          const periodEvidenceTruncated = rawHeaders.length > 12 || rawHeaders.some(value => value.length > 160);
          const headers = rawHeaders.slice(0, 12).map(value => value.slice(0, 160));
          const tableKey = JSON.stringify({ sectionTitle, headers, periodEvidenceTruncated });
          if (!tables.has(tableKey)) tables.set(tableKey, { sectionTitle, headers, ...(periodEvidenceTruncated ? { periodEvidenceTruncated: true } : {}), rows: [] });
          const output = { cells: [
            { pair: [day[0], boardTime] }, { pair: [teams[1 - home].text, teams[home].text] },
            ...['runline', 'total', 'moneyline'].map(key => ({ pair: selected.find(item => item.key === key)?.pair || ['', ''] })),
          ] };
          for (const [index, key] of [[2, 'runline'], [3, 'total']])
            carryPaint?.(output.cells[index], selected.find(item => item.key === key)?.rows || []);
          tables.get(tableKey).rows.push(output);
        }
      }
      for (const record of records) {
        const nextHeader = columns(record), text = clean(record.text);
        if (nextHeader) { flush(); header = nextHeader; headerCount++; continue; }
        const pureHeading = text.length <= 240 && !/\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(text);
        const identified = pureHeading ? registry.identify(text) : null;
        const headingRow = header && record.cells?.length === 1 && text.length <= 240
          && record.cells[0].right - record.cells[0].left >= (header.at(-1).right - header[0].left) * 0.7
          && !homeMarker.test(text) && !/\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|\d+\.\d/.test(text);
        if (identified || headingRow || pureHeading && (/^(?:聯盟|联盟)\s*[:：]?/.test(text)
          || registry.excludedSoccerCompetition?.(text))) {
          flush(); sectionTitle = text.slice(0, 240); accepted = identified === league && registry.standardMarker(text, league);
          if (accepted) { label ||= sectionTitle; markerCount++; }
          continue;
        }
        if (!accepted || !header) continue;
        const days = bands([record], header.find(cell => cell.key === 'time')).filter(row => date.test(row.text));
        if (days.length) flush();
        if (days.length || pending.length) pending.push(record);
      }
      flush();
    }
    for (const failure of quoteFailures) {
      // A complete validated identity elsewhere is required. A sole unreadable
      // event or incomplete lock still blocks; price conflicts remain parser
      // errors. Rejected rows never enter the uploaded source evidence.
      if (!failure.hasLock && identities.has(failure.identity)) skippedAlternativeCount++;
      else issues.add('SOCCER_TABLE_QUOTES_AMBIGUOUS');
    }
    return { tables: [...tables.values()], diagnostics: { league, pageLeagueLabel: label, sawLeagueMarker: Boolean(label),
      gameCount: identities.size, expectedGameCount: issues.size ? null : identities.size || null,
      gameCountBasis: 'UNIQUE_DATE_TIME_TEAMS', rawTableRowCount, headerCount, markerCount,
      samples: [...rejectedSamples, ...samples].slice(0, 8), skippedAlternativeCount,
      excludedProps, ...identityFailureCounts, tableIssues: [...issues], conflictingGameKeys: [] } };
  }
  // The desktop credit board renders each price/line as a separate text
  // fragment inside one cell. Its compact alternatives omit moneyline and
  // odd/even. Only this complete observed header identifies that layout.
  const creditHeader = ['時間', '主客隊伍', '獨贏', '讓球', '大小盤', '單雙', '上半讓球', '上半大小', '備註'];
  const creditWater = /^\d{1,4}\.\d{3}$/;
  const creditLine = /^\d+(?:\.\d)?(?:平|[+-]\d{1,3})?$/;
  const youth = /青(?:年|少)|女(?:子|足)|後備|后备|預備|预备|\b(?:U|UNDER)[\s-]*\d{1,2}\b|\b(?:women|youth|reserves?|academy)\b/i;

  function creditPair(key, pair) {
    if (!Array.isArray(pair)) return null;
    const count = key === 'moneyline' ? 3 : 2;
    if (!pair.length || pair.every(value => value === '')) return ['', ''];
    if (pair.length === count && pair.every(value => /^[-－—]$/.test(value))) return pair;
    if (key === 'moneyline' && pair.length === 3 && pair.every(value => creditWater.test(value))) {
      return [`主勝 ${pair[0]}`, `和 ${pair[2]}`, `客勝 ${pair[1]}`];
    }
    if (key === 'runline' && pair.length === 3 && creditWater.test(pair[2])) {
      if (creditLine.test(pair[0]) && creditWater.test(pair[1])) return [pair[2], `${pair[0]} ${pair[1]}`];
      if (creditWater.test(pair[0]) && creditLine.test(pair[1])) return [`${pair[1]} ${pair[2]}`, pair[0]];
    }
    if (key === 'total' && pair.length === 5 && creditLine.test(pair[0]) && pair[1] === '大' && pair[3] === '小'
      && creditWater.test(pair[2]) && creditWater.test(pair[4])) return [`大${pair[0]} ${pair[2]}`, `小 ${pair[4]}`];
    return null;
  }

  // A table wrapper can retain the title of the preceding league. Reopen
  // only on a standalone heading. Mixed nested labels always close scope.
  function singleCreditTitle(value, league) {
    if (typeof value !== 'string' || value.length > 240) return false;
    const registry = globalThis.Tai888LeagueRegistry, text = clean(value).normalize('NFKC');
    const prefix = registry.leagues[league].marker.exec(text);
    return prefix && registry.standardMarker(text, league) && /^\s*(?:\(\s*\d+\s*\))?\s*$/.test(text.slice(prefix[0].length));
  }

  // Raw DOM evidence keeps the original text nodes. Trim only the outside of
  // each token in a parsing copy, preserving column order and interior spaces.
  const trimCreditToken = value => typeof value === 'string' ? value.trim() : value;

  function normalizeCreditTables(sourceTables, league, carryPaint) {
    const tables = new Map(), games = new Set(), issues = new Set();
    let label = '', headerCount = 0, rawTableRowCount = 0, excludedProps = 0;
    if (!['EPL', 'UCL'].includes(league)) return null;
    for (const source of sourceTables || []) {
      if (source.periodEvidenceTruncated || !singleCreditTitle(source.sectionTitle, league)
        || !Array.isArray(source.headers) || source.headers.length !== creditHeader.length
        || !creditHeader.every((value, index) => trimCreditToken(source.headers[index]) === value)) continue;
      headerCount++;
      let sectionTitle = source.sectionTitle.trim();
      const primaries = new Map();
      for (const row of source.rows || []) {
        const pairs = row.cells.map(cell => Array.isArray(cell.pair) ? cell.pair.map(trimCreditToken) : cell.pair);
        const markers = pairs.flat().filter(globalThis.Tai888LeagueRegistry.soccerBoundary);
        if (markers.length) {
          // A nested wrapper can contain headers and rows from many other
          // competitions. It is a boundary, never a priced match or a new
          // league proof when its markers disagree.
          sectionTitle = pairs.length === 1 && pairs[0].length === 1 && singleCreditTitle(markers[0], league) ? markers[0] : '';
          primaries.clear();
          continue;
        }
        if (!sectionTitle) continue;
        const [when, team] = pairs;
        // Full physical rows establish identity. Nested per-cell fragments,
        // toolbar labels and one-cell card archives have no such authority.
        // Nested total tokens such as [3-50, 大, ..., 小, ...] can look
        // like a date. They are not event rows. Only the four-column
        // alternative with a team marker is new below the old six-cell floor.
        if (pairs.length < 6 && !(pairs.length === 4 && team?.some(value => homeMarker.test(value)))) continue;
        if (!Array.isArray(when) || !date.test(when[0])) continue;
        if (pairs.every(pair => pair.length > 3 && pair.some(item => date.test(item))
          && pair.some(item => time.test(item)) && pair.some(item => homeMarker.test(item)))) continue;
        if (team?.some(name => props.test(name) || youth.test(name))) { excludedProps++; continue; }
        // The desktop board can leave both half-time cells unrendered.
        // Six cells can also be an ordinary alternative with two periods.
        // Prove the short primary by the moneyline AND the odd/even column,
        // never by cell count, the league label or a guessed period.
        const shortPrimary = pairs.length === 6 && pairs[2]?.length === 3 && pairs[2].every(x => creditWater.test(x))
          && pairs[5]?.length === 4 && pairs[5][0] === '單' && pairs[5][2] === '雙'
          && creditWater.test(pairs[5][1]) && creditWater.test(pairs[5][3]);
        const short = shortPrimary || pairs.length === 4;
        const primary = shortPrimary || pairs.length === 8 || pairs.length === 9;
        const alternative = !primary && [4, 6, 7].includes(pairs.length);
        if (!primary && !alternative || !time.test(when[1]) || when.length !== 2 && !(when.length === 3 && when[2] === '滾球')
          || team?.length !== 3 || team[2] !== 'grade' || !homeMarker.test(team[0]) || homeMarker.test(team[1])) {
          issues.add('SOCCER_TABLE_IDENTITY_INVALID'); continue;
        }
        const home = globalThis.Tai888SoccerTeams.resolve(team[0]), away = globalThis.Tai888SoccerTeams.resolve(team[1]);
        if (!home || !away || home.key === away.key) { issues.add('SOCCER_TABLE_IDENTITY_INVALID'); continue; }
        const matchTime = [when[0], when[1].padStart(5, '0')];
        const identity = JSON.stringify([...matchTime, home.key, away.key]);
        if (alternative && primaries.get(identity) !== short) { issues.add('SOCCER_TABLE_HEADERS_AMBIGUOUS'); continue; }
        const groups = [primary ? [3, 4, 2] : [2, 3]];
        if (!short) groups.push(primary ? [6, 7] : [4, 5]);
        const prices = groups.map(indexes => ['runline', 'total', 'moneyline'].map((key, index) =>
          indexes[index] === undefined ? ['', ''] : creditPair(key, pairs[indexes[index]])));
        if (prices.flat().some(pair => pair === null)
          || short && !prices[0].slice(0, 2).every(pair => pair.every(value => value && !/^[-－—]$/.test(value)))
          || row.marketLocked && prices.flat(2).some(value => value && !/^[-－—]$/.test(value))) {
          issues.add('SOCCER_TABLE_QUOTES_AMBIGUOUS'); continue;
        }
        if (!prices.flat(2).some(Boolean)) { issues.add('SOCCER_TABLE_QUOTES_AMBIGUOUS'); continue; }
        if (primary) primaries.set(identity, short);
        games.add(identity); label ||= sectionTitle; rawTableRowCount++;
        for (const [index, values] of prices.entries()) {
          if (!values.some(pair => pair.some(Boolean))) continue;
          // Keep observed primary headers unqualified. Only the verified
          // server-side configuration may bind them to a full-match period.
          const headers = [creditHeader[0], creditHeader[1], ...(
            index ? [creditHeader[6], creditHeader[7], ''] : [creditHeader[3], creditHeader[4], creditHeader[2]]),
            creditHeader[5], creditHeader[8]];
          const key = JSON.stringify([sectionTitle, headers]);
          if (!tables.has(key)) tables.set(key, { sectionTitle, headers, rows: [] });
          const output = { cells: [matchTime, [team[1], team[0]], ...values].map(pair => ({ pair })) };
          carryPaint?.(output.cells[2], [row.cells[groups[index][0]]]);
          carryPaint?.(output.cells[3], [row.cells[groups[index][1]]]);
          tables.get(key).rows.push(output);
        }
      }
    }
    if (!label) return null;
    if (tables.size > 12 || [...tables.values()].some(table => table.rows.length > 100)) issues.add('SOCCER_LAYOUT_RECORDS_TRUNCATED');
    return { tables: [...tables.values()], diagnostics: { league, pageLeagueLabel: label, sawLeagueMarker: true,
      gameCount: games.size, expectedGameCount: issues.size ? null : games.size, gameCountBasis: 'UNIQUE_DATE_TIME_TEAMS',
      rawTableRowCount, headerCount, excludedProps, tableIssues: [...issues], conflictingGameKeys: [] } };
  }

  globalThis.Tai888SoccerTableNormalizer = Object.freeze({ normalize, normalizeCreditTables, columns, geometryGroups, version: 'SOCCER-DESKTOP-v2' });
})();
