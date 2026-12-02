"""Run in Chromium with Python Playwright installed."""
import argparse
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
    with browser.new_page(viewport={"width": 1100, "height": 800}) as page:
        page.route(URL, lambda route: route.fulfill(
            content_type="text/html; charset=utf-8", body=market_board(heading, physical, **board_options)))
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
        return page.evaluate("""async () => {
          const response = await new Promise(resolve => window.reader({type:'TAI888_CAPTURE_BASEBALL_TABLE'}, {}, resolve));
          const periods = (response.capture?.captures || []).flatMap(capture =>
            capture.tables.flatMap(table => table.headers.slice(2, 5).filter(Boolean).map(marketHeader =>
              window.Tai888LeagueRegistry.soccerPeriodEvidence({...table, marketHeader}).period)));
          return {response, seen: window.seen, periods};
        }""")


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
        browser.close()
    print(f"PASS {2 * (len(cases) + 4)} Chromium soccer divider cases across grid and table DOM")


if __name__ == "__main__":
    main()
