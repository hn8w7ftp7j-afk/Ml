"""Run in Chromium with Python Playwright installed."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path

from playwright.sync_api import sync_playwright


READER = Path(__file__).resolve().parents[1] / "reader"
URL = "https://www.tai888.in/newapp/index.html"
LABEL = "聯盟：英格蘭超級聯賽(45)"
HEADER = ["時間", "主客隊伍", "全場獨贏", "全場讓球", "全場大小盤", "單雙"]
ROW = [
    ["12-03", "03:30"], ["曼城[主]", "列斯聯", "★"], ["0.530", "3.250", "3.050"],
    ["1+50 0.840", "1.020"], ["3平 大 1.040", "小 0.800"], ["單 0.990", "雙 0.950"],
]
WIDTHS = [70, 160, 80, 130, 130, 80]


def market_board(heading, physical=False, next_heading=None, headers=HEADER):
    sections = [(heading, ROW)]
    if next_heading is not None:
        sections.append((next_heading, [["12-03", "05:45"], *ROW[1:]]))
    def cells(row):
        return ['<div>' + ''.join(f'<span>{value}</span>' for value in lines) + '</div>' for lines in row]
    if physical:
        columns = ''.join(f'<col style="width:{w}px">' for w in WIDTHS)
        return (
            '<style>table{border-collapse:collapse;table-layout:fixed;width:650px}td{vertical-align:top}td>div>span{display:block;line-height:18px}</style>'
            f'<table><colgroup>{columns}</colgroup><tr>' + ''.join(f'<th>{x}</th>' for x in headers)
            + '</tr>' + ''.join(f'<tr><td colspan="6">{title}</td></tr><tr>'
                 + ''.join(f'<td>{x}</td>' for x in cells(row)) + '</tr>' for title, row in sections) + '</table>'
        )
    return (
        '<style>main{width:650px}.row{display:grid;grid-template-columns:70px 160px 80px 130px 130px 80px}'
        '.row span{display:block;line-height:18px}</style><main><div class="row">'
        + ''.join(f'<div>{text}</div>' for text in headers) + '</div>'
        + ''.join(f'<div class="divider">{title}</div><div class="row">'
                  + ''.join(cells(row)) + '</div>' for title, row in sections) + '</main>'
    )


def capture(browser, heading, scripts, physical=False, **board_options):
    return capture_html(browser, market_board(heading, physical, **board_options), scripts)


@contextmanager
def reader_page(browser, html, scripts):
    with browser.new_page(viewport={"width": 1100, "height": 800}) as page:
        page.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=html))
        page.goto(URL)
        page.evaluate("""() => {
          window.seen = [];
          Object.defineProperty(window, 'chrome', {value: {runtime: {id: 'fixture',
            onMessage: {addListener: callback => { window.reader = callback }},
            sendMessage: async message => {
              if (message.type === 'TAI888_SEEN_CAPTURE') window.seen.push(message.evidence);
              return {queued: true, durable: true, captureIds: ['a'.repeat(64)]};
            }}}});
        }""")
        for script in scripts:
            page.add_script_tag(content=(READER / script).read_text())
        yield page


def capture_html(browser, html, scripts):
    with reader_page(browser, html, scripts) as page:
        return page.evaluate("""async () => {
          const response = await new Promise(resolve => window.reader({type:'TAI888_CAPTURE_BASEBALL_TABLE'}, {}, resolve));
          const periods = (response.capture?.captures || []).flatMap(capture =>
            capture.tables.flatMap(table => table.headers.slice(2, 5).filter(Boolean).map(marketHeader =>
              window.Tai888LeagueRegistry.soccerPeriodEvidence({...table, marketHeader}).period)));
          return {response, seen: window.seen, periods};
        }""")


def check_empty_soccer_reply(browser, scripts):
    version = json.loads((READER / "manifest.json").read_text())["version"]
    for heading, league in [(LABEL, "EPL"), ("聯盟：歐洲冠軍聯賽(4)", "UCL")]:
        with reader_page(browser, market_board(heading), scripts) as page:
            def ask(kind):
                return page.evaluate("type => new Promise(done => window.reader({type}, {}, done))", kind)

            scan = "TAI888_CAPTURE_BASEBALL_TABLE"
            assert [c["league"] for c in ask(scan)["capture"]["captures"]] == [league]
            page.evaluate("document.body.replaceChildren()")
            for kind in [scan, "TAI888_READER_RECOVER"]:
                response = ask(kind)
                capture = response["capture"]
                assert response["ok"] and capture["readerVersion"] == version
                assert capture["version"] == "TAI888-MULTI-LEAGUE-CAPTURE-v2.2.0"
                assert capture["captures"] == capture["sectionDiagnostics"] == capture["soccerLayouts"] == []
                assert capture["frameEvidence"] == dict(rowModule=True, tableModule=True, cardModule=True,
                                                       recordCount=0, physicalGroups=0, geometryGroups=0)
            page.evaluate("document.body.innerHTML = " + json.dumps(market_board(heading)))
            assert [c["league"] for c in ask(scan)["capture"]["captures"]] == [league]


def check_soccer_idle(browser, scripts):
    version = json.loads((READER / "manifest.json").read_text())["version"]

    def check_idle(unattended, background, reason=None):
        reply = page.evaluate("""() => {
          let result = null;
          window.reader({type: 'TAI888_SOCCER_IDLE_CHECK'}, {}, r => { result = r; });
          return result;
        }""")
        expected = dict(ok=True, readerVersion=version, unattended=unattended,
                        canRenewBackground=background)
        if reason:
            expected["protectedReason"] = reason
        assert reply == expected, (reply, expected)

    def change_select():
        # Use a real key event. A script-generated change would be untrusted.
        control = page.locator("select")
        control.press("ArrowDown")
        assert control.evaluate("el => el.selectedIndex") == 1

    select = '<select><option>All</option><option>First half</option></select>'
    with reader_page(browser, market_board(LABEL), scripts) as page:
        # Advance only the fixture clock. Hidden state is explicit because
        # Chromium headless can report every page as visible.
        page.evaluate("""() => {
          window.testNow = Date.now();
          Date.now = () => window.testNow;
          Object.defineProperty(document, 'visibilityState', {get: () => window.hiddenTab ? 'hidden' : 'visible'});
        }""")
        check_idle(False, False, "RECENT")
        page.evaluate("window.hiddenTab = true")
        check_idle(False, True)
        # An untouched selected document becomes eligible at the actual
        # navigation deadline, independent of when the script was injected.
        page.evaluate("window.hiddenTab = false; window.testNow = Math.floor(performance.timeOrigin) + 104999")
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 1")
        check_idle(True, False)
        for markup, reason in [('<input>', 'FIELD'), ('<dialog open>Confirm</dialog>', 'DIALOG'),
                               ('<iframe></iframe>', 'FRAME')]:
            page.evaluate("""html => {
              const wrapper = document.body.appendChild(document.createElement('aside'));
              wrapper.attachShadow({mode:'open'}).innerHTML = html;
            }""", markup)
            check_idle(False, False, reason)
            page.evaluate("document.querySelector('aside').remove()")
        check_idle(True, False)
        page.mouse.click(8, 8)
        page.evaluate("window.testNow += 105000")
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 74999")
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 1")
        check_idle(True, False)
        page.evaluate("window.hiddenTab = true")
        check_idle(True, True)
        page.evaluate("window.hiddenTab = false")
        check_idle(True, False)
        page.mouse.click(8, 8)
        page.evaluate("window.hiddenTab = true")
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 181000")
        check_idle(True, True)

        # A standalone display filter pauses renewal only during the idle window.
        page.evaluate("html => document.body.insertAdjacentHTML('beforeend', html)", select)
        change_select()
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 179999")
        check_idle(False, False, "RECENT")
        page.evaluate("window.testNow += 1")
        check_idle(True, True)
        page.evaluate("document.querySelector('select').remove()")

        # Action buttons and non-editable controls alone do not indicate an
        # unfinished form. An actually edited document is tested separately.
        page.evaluate("""() => {
          const form = document.body.appendChild(document.createElement('form'));
          form.innerHTML = '<input type="submit"><input type="reset">'
            + '<input type="image" style="width:64px;height:20px"><input readonly><input disabled>';
        }""")
        check_idle(True, True)
        page.evaluate("document.querySelector('form').remove()")

        # Child elements of a transparent wrapper can retain full-size boxes.
        for markup, reason in [('<input>', 'FIELD'), ('<iframe></iframe>', 'FRAME')]:
            page.evaluate("""html => {
              const wrapper = document.body.appendChild(document.createElement('aside'));
              wrapper.style.opacity = '0';
              wrapper.innerHTML = html;
            }""", markup)
            check_idle(True, True)
            page.evaluate("document.querySelector('aside').style.opacity = '1'")
            check_idle(False, False, reason)
            page.evaluate("document.querySelector('aside').remove()")

        page.evaluate("document.body.insertAdjacentHTML('beforeend', '<dialog open>Confirm</dialog>')")
        check_idle(False, False, "DIALOG")
        page.evaluate("document.querySelector('dialog').remove()")
        page.evaluate("document.body.insertAdjacentHTML('beforeend', '<iframe hidden></iframe>')")
        check_idle(True, True)
        page.evaluate("document.querySelector('iframe').hidden = false")
        check_idle(False, False, "FRAME")
        page.evaluate("document.querySelector('iframe').remove()")
        check_idle(True, True)
        page.evaluate("document.body.insertAdjacentHTML('beforeend', '<input>')")
        check_idle(False, False, "FIELD")
        page.locator("input").press_sequentially("1")
        page.evaluate("document.querySelector('input').remove(); window.testNow += 181000")
        check_idle(False, False, "EDITED")  # Protection survives removal of an edited field.

    # The same control bound to a form must remain protected after expiry.
    with reader_page(browser, market_board(LABEL) + f'<form>{select}</form>', scripts) as page:
        change_select()
        check_idle(False, False, "EDITED")
        page.evaluate("""() => {
          document.querySelector('form').remove();
          const later = Date.now() + 181000;
          Date.now = () => later;
        }""")
        check_idle(False, False, "EDITED")


def check_soccer_partial_render(browser, scripts):
    html = market_board(LABEL)
    row = html[html.rindex('<div class="row">'):html.index('</main>')]
    html = html.replace('</main>', row.replace('1+50', '1平').replace('3平', '3+50')
                        + row.replace('1+50', '1.5').replace('3平', '3-50') + '</main>')
    with reader_page(browser, html, scripts) as page:
        def snapshot():
            return page.evaluate("""() => {
              let board;
              window.reader({type:'TAI888_CAPTURE_BASEBALL_TABLE'}, {}, response => {
                board = response.capture.captures.find(c => c.league === 'EPL');
              });
              return [board.soccerSourceUpdateKind, board.soccerSourceUpdatedAt,
                      board.tables[0].rows.map(r => r.cells[2].pair[1])];
            }""")
        kind, origin, lines = snapshot()
        assert kind == 'DOCUMENT_LOAD' and len(lines) == 3, (kind, lines)
        rendered = page.evaluate("""() => {
          const tick = Math.floor(performance.timeOrigin) + 181000;
          Date.now = () => tick;
          window.prices = [...document.querySelectorAll('.row')].slice(1).map(row =>
            [row.children[3].firstChild, row.children[4].firstChild]);
          for (const [spread, total] of prices.slice(0, 2)) {
            spread.firstChild.data = spread.textContent.replace('0.840', '0.850');
            total.textContent = total.textContent.replace('1.040', '1.050');
          }
          return new Date(tick).toISOString();
        }""")
        # A newly priced pair cannot refresh an untouched alternative.
        changed = ['1+50 0.850', '1平 0.850', '1.5 0.840']
        assert snapshot() == ['DOCUMENT_LOAD', origin, changed]
        page.evaluate("for (const cell of prices[2]) cell.textContent = cell.textContent")
        assert snapshot() == ['SOCCER_QUOTE_RENDER', rendered, changed]


def check_soccer_toolbar_and_layout(browser, scripts):
    toolbar = ('<header><div>更新倒數 <em>60</em> 每60秒更新</div>'
               '<time>2027-01-02 11:59:59 AM +0800</time></header>')
    with reader_page(browser, toolbar + market_board(LABEL), scripts) as page:
        result = page.evaluate("""async () => {
          const tick = document.querySelector('em');
          const clock = document.querySelector('time');
          const row = document.querySelector('.row:last-child');
          const price = row.children[3].firstChild;
          // Count document-wide scans, independent of CPU speed. Await each
          // observer delivery separately to avoid combining the clock cases.
          let queries = 0;
          const queryAll = document.querySelectorAll.bind(document);
          document.querySelectorAll = selector => { queries++; return queryAll(selector); };
          tick.firstChild.data = '59';
          await Promise.resolve();
          const countdownQueries = queries;
          clock.textContent = '2027-01-02 12:00:00 PM +0800';
          await Promise.resolve();
          const clockQueries = queries - countdownQueries;

          const rawRow = () => window.seen.filter(s => s.league === 'EPL')
            .flatMap(s => s.tables.flatMap(t => t.rows)).find(r => r.cells[0].pair[0] === '12-03');
          window.seen = [];
          queries = 0;
          tick.firstChild.data = '58';
          price.firstChild.data = '1+50 0.850';
          await Promise.resolve();
          const mixed = {queries, price: rawRow()?.cells[3].pair[0]};

          // Same nodes, separate messages, no observer or timer in between.
          function read() {
            window.seen = [];
            let response;
            window.reader({type: 'TAI888_CAPTURE_BASEBALL_TABLE'}, {}, r => { response = r; });
            const live = response.capture.captures.find(c => c.league === 'EPL');
            return [rawRow()?.marketLocked ?? null, live?.tables[0]?.rows[0]?.cells[2].pair[1] ?? null];
          }
          const reads = [read()];
          price.className = 'locked';
          reads.push(read());
          price.className = '';
          reads.push(read());
          row.style.display = 'none';
          reads.push(read());
          row.style.display = '';
          price.firstChild.data = '1+50 0.860';
          reads.push(read());
          return {countdownQueries, clockQueries, mixed, reads};
        }""")
        assert result['countdownQueries'] == result['clockQueries'] == 0, result
        assert result['mixed']['queries'] > 0 and result['mixed']['price'] == '1+50 0.850', result
        assert [locked for locked, _ in result['reads']] == [False, True, False, None, False], result
        assert result['reads'][0][1] == '1+50 0.850', result
        assert result['reads'][-2:] == [[None, None], [False, '1+50 0.860']], result


def check_refresh_time_toolbar(browser, scripts):
    toolbar = (
        '<div>更新時間 <em id="inlineCount">60</em> 每60秒更新</div>'
        '<table><tr><td>讓分大小</td><td>更新時間</td> <td><b id="tableCount">60</b></td> '
        '<td>每60秒更新</td><td>切換</td></tr></table>'
        '<div><span>更新时间</span><span id="cells">60</span><span>每60秒更新</span></div>'
        '<div id="whole">更新時間 60 每60秒更新</div>'
        '<div>更新時間 <span id="partial">60</span> 水位 0.900</div>'
        '<div>更新時間 <span id="decimal">60</span> 每60秒更新</div>'
        '<div>更新時間 <span id="tooBig">115</span> 每60秒更新</div>'
        '<form>更新時間 <span id="form">60</span> 每60秒更新</form>'
        '<table><tr><td>時間</td><td id="line">2</td><td>0.920</td></tr></table>'
    )
    with reader_page(browser, toolbar + market_board(LABEL), scripts) as page:
        scans = page.evaluate("""async () => {
          const counts = {};
          const all = document.querySelectorAll.bind(document);
          let queries = 0;
          document.querySelectorAll = selector => { queries++; return all(selector); };
          for (const [id, value] of Object.entries({
            inlineCount:'59', tableCount:'59', cells:'59', whole:'更新時間 59 每60秒更新',
            partial:'59', decimal:'0.930', tooBig:'114', form:'59', line:'3'})) {
            const target = document.getElementById(id);
            queries = 0;
            if (id === 'cells') target.textContent = value;
            else target.firstChild.data = value;
            await Promise.resolve();
            counts[id] = queries;
          }
          queries = 0;
          window.seen = [];
          document.getElementById('tableCount').textContent = '58';
          document.querySelector('.row:last-child').children[3].firstChild.firstChild.data = '1+50 0.870';
          await Promise.resolve();
          counts.mixed = queries;
          counts.price = window.seen.filter(s => s.league === 'EPL')
            .flatMap(s => s.tables.flatMap(t => t.rows)).find(r => r.cells[0].pair[0] === '12-03')?.cells[3].pair[0];
          return counts;
        }""")
        assert all(scans[k] == 0 for k in ['inlineCount', 'tableCount', 'cells', 'whole']), scans
        assert all(scans[k] > 0 for k in ['partial', 'decimal', 'tooBig', 'form', 'line', 'mixed']), scans
        assert scans['price'] == '1+50 0.870', scans


def check_long_run(browser, scripts):
    # Count walks of the first time cell, not wall-clock milliseconds. A
    # repeated backwards search used to reread it for every later row.
    template = market_board(LABEL)
    slot = template.rindex('<div class="row">')
    row = template[slot:template.index('</main>')]
    markup = template[:slot] + row * 96 + '</main>'
    with reader_page(browser, markup, scripts) as page:
        result = page.evaluate("""() => {
          const rows = document.querySelectorAll('main > .row');
          const initial = rows[1].firstElementChild;
          let walks = 0;
          const walk = document.createTreeWalker.bind(document);
          document.createTreeWalker = (root, ...args) => {
            if (root === initial) walks++;
            return walk(root, ...args);
          };
          function read() {
            let response;
            window.reader({type:'TAI888_CAPTURE_BASEBALL_TABLE'}, {}, value => { response = value; });
            return response.capture.captures.find(c=>c.league==='EPL').tables.flatMap(t=>t.rows).length;
          }
          const all = read();
          const firstWalks = walks;
          const divider = document.createElement('div');
          divider.textContent = '聯盟：馬來西亞超級聯賽(48)';
          rows[49].before(divider);
          const limited = read();
          divider.remove();
          return {all, firstWalks, limited, restored:read()};
        }""")
        assert result['all'] == result['restored'] == 96 and result['limited'] == 48, result
        assert 0 < result['firstWalks'] < 24, result


def compact(label):
    return ''.join(label.split())


def check(result, league, label=None):
    assert result["response"]["ok"], result
    frame = result["response"]["capture"]
    live = [item for item in frame["captures"] if item["tables"]]
    if league is None:
        assert not live, [(item["league"], item["pageLeagueLabel"]) for item in live]
        # Historical evidence can retain props with their complete original
        # label. A partial prefix must never be archived as a standard board.
        raw_titles = {compact(table["sectionTitle"]) for evidence in result["seen"] for table in evidence["tables"]}
        assert raw_titles == ({label} if label else set()), raw_titles
        return
    assert [item["league"] for item in live] == [league], frame["sectionDiagnostics"]
    assert live[0]["diagnostics"]["gameCount"] == 1
    table = live[0]["tables"][0]
    assert compact(table["sectionTitle"]) == label, table["sectionTitle"]
    assert table["rows"][0]["cells"][2]["pair"] == ["1.020", "1+50 0.840"], table["rows"]
    assert table["rows"][0]["cells"][3]["pair"] == ["大3平 1.040", "小 0.800"], table["rows"][0]["cells"][3]["pair"]
    raw = [evidence for evidence in result["seen"] if evidence["league"] == league]
    assert any(compact(table["sectionTitle"]) == label and table["rows"] for e in raw for table in e["tables"]), raw


def check_mixed_sections(result, next_raw_label):
    check(result, 'EPL', LABEL)
    live = [table for item in result['response']['capture']['captures'] for table in item['tables']]
    assert {row['cells'][0]['pair'][1] for table in live for row in table['rows']} == {'03:30'}, live
    titles_by_time = {clock: set() for clock in ('03:30', '05:45')}
    for evidence in result['seen']:
        for table in evidence['tables']:
            for row in table['rows']:
                values = [part for cell in row['cells'] for part in cell['pair']]
                for clock in titles_by_time:
                    if any(clock in part for part in values):
                        titles_by_time[clock].add(compact(table['sectionTitle']))
    assert titles_by_time == {'03:30': {LABEL}, '05:45': {next_raw_label} if next_raw_label else set()}, titles_by_time


# The foreign competition's heading is a sibling. An archive collector may omit
# that heading from its price-cell records even though the browser displays it.
def check_credit_competition_boundary(browser, scripts):
    headers = ['時間', '主客隊伍', '獨贏', '讓球', '大小盤', '單雙', '上半讓球', '上半大小', '備註']
    header = '<div class="hdr">' + ''.join(f'<div>{name}</div>' for name in headers) + '</div>'
    prices = [['2.450', '1.040', '2.150'], ['1.040', '0-50', '0.840'],
              ['2平', '大', '0.830', '小', '1.030'], ['單', '0.970', '雙', '0.910'],
              ['0.660', '0-50', '1.280'], ['1+50', '大', '0.760', '小', '1.110']]

    def row(clock, teams):
        cells = [['12-13', clock, '滾球'], [*teams, 'grade'], *prices]
        return '<div class="row">' + ''.join(
            '<div class="cell">' + ''.join(f'<span>{value}</span>' for value in cell) + '</div>'
            for cell in cells) + '</div>'

    foreign_titles = [
        '聯盟: 馬來西亞超級聯賽(1)',
        '<span>聯盟：</span>馬來西亞超級聯賽(1)',
        '<span>聯盟：英格蘭超級聯賽</span><b>U21</b>(1)',
    ]
    for title in foreign_titles:
        html = ('<style>main{width:980px}.row,.hdr{display:flex}.cell,.hdr div{width:80px}'
                '.cell:nth-child(2){width:146px}.cell span{display:block;line-height:18px}</style><main>'
                + header + '<div>聯盟: 英格蘭超級聯賽(1)</div><section>'
                + row('22:00', ['新特蘭[主]', '諾定咸森林']) + '</section>'
                + header + f'<div>{title}</div>' + row('20:15', ['汶萊DPMM[主]', '馬六甲']) + '</main>')
        frame = capture_html(browser, html, scripts)['response']['capture']
        live = [capture for capture in frame['captures'] if capture['tables']]
        assert len(live) == 1 and live[0]['league'] == 'EPL', title
        tables = live[0]['tables']
        teams = {tuple(r['cells'][1]['pair']) for table in tables for r in table['rows']}
        assert teams == {('諾定咸森林', '新特蘭[主]')}, (title, teams)
        assert live[0]['diagnostics']['gameCount'] == 1
        markets = {t['headers'][2]: [c['pair'] for c in t['rows'][0]['cells'][2:5]] for t in tables}
        assert markets == {
            '讓球': [['0-50 0.840', '1.040'], ['大2平 0.830', '小 1.030'], ['主勝 2.450', '和 2.150', '客勝 1.040']],
            '上半讓球': [['0-50 1.280', '0.660'], ['大1+50 0.760', '小 1.110'], ['', '']],
        }, (title, markets)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Use an installed Chromium binary")
    parser.add_argument("--capture-output", type=Path, help="Write the DOM-to-reader response for integration replay")
    args = parser.parse_args()
    scripts = json.loads((READER / "manifest.json").read_text())["content_scripts"][0]["js"]
    split_title = "<span>聯盟：</span>英格蘭超級聯賽(45)"
    scoped = "<span>聯盟：英格蘭超級聯賽</span>"
    cases = [
        ("plain", LABEL, "EPL", LABEL),
        ("prefix plus bare text", split_title, "EPL", LABEL),
        ("inline chunks", "<span>聯盟：英格蘭</span><b>超級</b>聯賽(45)", "EPL", LABEL),
        ("character spans", "".join(f"<span>{char}</span>" for char in LABEL), "EPL", LABEL),
        ("ucl", "聯盟：<b>歐洲冠軍</b>聯賽(4)", "UCL", "聯盟：歐洲冠軍聯賽(4)"),
        ("corner suffix", scoped + "角球(2)", None, "聯盟：英格蘭超級聯賽角球(2)"),
        ("youth suffix", scoped + "U21(2)", None, None),
        ("in-play suffix", scoped + "走地(2)", None, "聯盟：英格蘭超級聯賽走地(2)"),
        ("hidden", f'<span style="display:none">{LABEL}</span>', None, None),
        ("transparent", f'<span style="opacity:0">{LABEL}</span>', None, None),
        ("hidden count", scoped + '<span hidden>(45)</span>', "EPL", "聯盟：英格蘭超級聯賽"),
        ("duplicate hidden count", split_title + '<span hidden>(45)</span>', "EPL", LABEL),
        ("duplicate transparent count", split_title + '<span style="opacity:0">(45)</span>', "EPL", LABEL),
        ("hidden prop qualifier", scoped + '<span style="display:none">角球</span>(45)', "EPL", LABEL),
        ("corner after line break", scoped + '<br>角球(2)', None, "聯盟：英格蘭超級聯賽角球(2)"),
        ("corner in block", scoped + '<div>角球(2)</div>', None, "聯盟：英格蘭超級聯賽角球(2)"),
    ]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium)
        for physical in (False, True):
            for name, heading, league, label in cases:
                result = capture(browser, heading, scripts, physical)
                try:
                    check(result, league, label)
                except AssertionError as error:
                    raise AssertionError(f"{name}, physical={physical}: {error}") from error
                if args.capture_output and not physical and heading == split_title:
                    args.capture_output.write_text(json.dumps(result["response"], ensure_ascii=False))
            for qualifier, expected in (('全場', 'FT'), ('上半場', 'HT')):
                result = capture(browser, scoped + '<br>' + qualifier, scripts, physical,
                                 headers=[value.replace('全場', '') for value in HEADER])
                check(result, 'EPL', '聯盟：英格蘭超級聯賽' + qualifier)
                assert set(result['periods']) == {expected}, (physical, qualifier, result['periods'])
            mixed = capture(browser, LABEL, scripts, physical, next_heading=scoped + '<div>角球(2)</div>')
            check_mixed_sections(mixed, '聯盟：英格蘭超級聯賽角球(2)')
            youth = capture(browser, LABEL, scripts, physical, next_heading=scoped + '<br>U21(2)')
            check_mixed_sections(youth, None)
        check_credit_competition_boundary(browser, scripts)
        check_soccer_partial_render(browser, scripts)
        check_soccer_toolbar_and_layout(browser, scripts)
        check_refresh_time_toolbar(browser, scripts)
        check_long_run(browser, scripts)
        check_soccer_idle(browser, scripts)
        check_empty_soccer_reply(browser, scripts)
        browser.close()
    print(f"PASS {2 * (len(cases) + 4) + 3} Chromium soccer divider cases across grid and table DOM")
    print("PASS soccer partial repaint, clock filtering, per-read layout and protected renewal in Chromium")
    print("PASS EPL and UCL board → empty scan → observer recovery reply → restored live board")


if __name__ == "__main__":
    main()
