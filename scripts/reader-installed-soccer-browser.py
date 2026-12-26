"""Test the downloadable Reader ZIP as a real unpacked extension in full Chromium."""
import argparse
from contextlib import nullcontext
import faulthandler
import hashlib
import json
import re
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
FIXTURE = runpy.run_path(str(ROOT / "scripts/reader-soccer-inline-heading-browser.py"))
URL = FIXTURE["URL"]
CAPTURE = """async url => {
  const [tab] = await chrome.tabs.query({url});
  if (!tab) throw Error('Reader could not see the fixture tab');
  const options = {frameId: 0};
  function message(type) {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(type + ' reply timed out')), 10000);
    });
    return Promise.race([chrome.tabs.sendMessage(tab.id, {type}, options), deadline])
      .finally(() => clearTimeout(timer));
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const ping = await message('TAI888_READER_PING');
      const reply = await message('TAI888_CAPTURE_BASEBALL_TABLE');
      return {ping, reply};
    } catch (error) {
      if (!String(error).includes('Receiving end does not exist') || attempt === 49) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}"""



def stage(name):
    print(f"Checking installed Reader ZIP - {name}", flush=True)
    # Worker.evaluate and browser teardown have no Playwright timeout option.
    # Report the Python call site if Chromium stops responding.
    faulthandler.dump_traceback_later(60, exit=True)


def check_embedded_source(context, worker):
    stage("popup window with a Tai888 child inside an unrelated page")
    wrapper = "https://wrapper.invalid/board"
    markup = f'<iframe src="{URL}" width="1050" height="600"></iframe>'
    board = FIXTURE["market_board"]("聯盟：英格蘭超級聯賽(25)")
    with context.new_page() as page, context.new_page() as popup:
        page.route(wrapper, lambda route: route.fulfill(content_type="text/html", body=markup))
        page.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=board))
        page.goto(wrapper)
        # The offline test blocks every request, including popup.js and CSS.
        extension_root = worker.evaluate("chrome.runtime.getURL('')")
        popup.route(extension_root + "**", lambda route: route.continue_())
        popup.goto(extension_root + "popup.html")
        assert popup.evaluate("typeof send") == "function", "Packaged popup.js failed to load"
        # Same 7/8 game split as a full-only board. The popup must distinguish
        # missing prices, explicit parser failures and complete half markets.
        def popup_card(markets, half, blocked):
            return popup.evaluate("""([markets, half, blocked]) => {
              render({NBA:{ok:true, state:'synced', lastSyncAt:Date.now(), openGameCount:7,
                unconfirmedGameCount:1, marketCount:markets, localDiagnostic:{openCount:7,
                  unconfirmedCount:1, marketCount:markets, firstHalfRunlineCount:half,
                  firstHalfTotalCount:half, halfBlockedCount:blocked}}});
              return document.getElementById('leagueGrid').textContent;
            }""", [markets, half, blocked])
        full_only = popup_card(14, 0, 0)
        assert "全場已同步｜上半尚未讀到報價" in full_only and "上半大小 0/7" in full_only
        assert "未通過解析" not in full_only and "全場已同步" not in popup_card(13, 0, 0)
        assert "1 場上半欄位未通過解析" in popup_card(14, 0, 1)
        assert "上半大小 7/7" in popup_card(28, 7, 0)
        page.bring_to_front()
        # Use the packaged popup's message function and Chromium's own sender.
        result = popup.evaluate("() => send({type:'GET_READER_DIAGNOSTICS'})")
        assert result["ok"], result.get("error")
        report = result["report"]
        assert report["foreground"]["state"] == "SCANNED", report["foreground"]
        assert report["foreground"]["soccer"]["EPL"] == "QUOTES", report["foreground"]
        assert [item["league"] for item in report["boards"]] == ["EPL"]
        assert report["frameScan"]["attempted"] == 1
        assert report["frameScan"]["details"][0]["level"] == "child"
        assert "wrapper.invalid" not in json.dumps(report)


def nba_board():
    headers = ["時間", "主客隊伍", "讓分", "大小盤", "獨贏", "一輸二贏", "上半讓分", "上半大小"]
    rows = [["12-11", "09:00"], ["POR-拓荒者", "DAL-獨行俠[主]"],
            ["0.950", '<span id="old"><span>1-25 0.950</span></span>'],
            ["大220平 0.950", "小 0.950"], ["3.000", "1.900"], ["單 0.950", "雙 0.950"],
            ["0.950", "1平 0.950"], ["大110平 0.950", "小 0.950"]]
    board = ('<style>table{table-layout:fixed;width:1000px;border-collapse:collapse}'
             'td{padding:0}td>div{height:20px;line-height:20px;position:relative;white-space:nowrap}</style>'
             '<table><tr>' + ''.join(f'<th>{label}</th>' for label in headers) + '</tr>'
             '<tr><td colspan="8">聯盟：NBA 美國職籃(1)</td></tr><tr>'
             + ''.join('<td>' + ''.join(f'<div>{value}</div>' for value in cell) + '</td>' for cell in rows)
             + '</tr></table>')
    return board


def check_nba_price_updates(context, worker):
    board = nba_board()
    stage("open NBA board")
    with context.new_page() as page:
        page.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=board))
        page.goto(URL)

        def captured_pairs(label):
            stage(label)
            reply = worker.evaluate(CAPTURE, URL)["reply"]
            [live] = [item for item in reply["capture"]["captures"] if item["league"] == "NBA"]
            [table] = live["tables"]
            [game] = table["rows"]
            return game["cells"]

        assert captured_pairs("initial NBA quote")[2]["pair"] == ["0.950", "1-25 0.950"]
        # A repaint leaves the old, transparent subtree vertically aligned with
        # the team. The new visible quote is nine pixels lower during transition.
        page.eval_on_selector("#old", """old => {
            old.style.cssText = 'position:absolute;inset:0;opacity:0';
            old.insertAdjacentHTML('afterend', '<span id="current" style="position:relative;top:9px">1-50 0.950</span>');
        }""")
        after = captured_pairs("visible NBA price update")
        assert after[2]["pair"] == ["0.950", "1-50 0.950"], after[2]
        assert after[6]["pair"] == ["0.950", "1平 0.950"], after[6]
        # Leave a hidden price as the only text in the full spread cell. Other
        # markets remain usable; there is no basis to resurrect the old line.
        page.eval_on_selector("#current", """node => {
            for (const row of node.closest('td').children) row.style.opacity = '0';
        }""")
        after = captured_pairs("hidden NBA price exclusion")
        assert all(not s for s in after[2]["pair"]), after[2]
        assert after[6]["pair"] == ["0.950", "1平 0.950"], after[6]
        # A nine-column header can have just seven visible cells. The sixth
        # may be an explicit total or two moneyline prices, never both.
        page.eval_on_selector("table", """table => {
            const headers = ['時間','主客隊伍','讓球','大小盤','單雙','獨贏','上半讓球','上半大小','上半單雙'];
            const pairs = [['12-27','04:35'],['CHA-黃蜂','ATL-老鷹[主]'],['0.950','5.5 0.950'],
                ['214平 大 0.940','小 0.940'],['單 0.930','雙 0.950'],
                ['111平 大 0.930','小 0.950'],['單 0.930','雙 0.950']];
            table.style.width='1170px';
            table.rows[0].innerHTML=headers.map(h=>'<th>'+h+'</th>').join('');
            table.rows[1].cells[0].colSpan=9;
            table.rows[2].innerHTML=pairs.map(pair=>'<td><div>'+pair.join('</div><div>')+'</div></td>').join('');
        }""")
        packed = captured_pairs("NBA split 214 full and 111 half totals")
        assert packed[3]["pair"] == ["214平 大 0.940", "小 0.940"], packed[3]
        assert not any(packed[6]["pair"]), packed[6]
        assert packed[7]["pair"] == ["111平 大 0.930", "小 0.950"], packed[7]
        page.eval_on_selector("table", """table => {
            table.rows[2].cells[5].innerHTML = '<div>1.770</div><div>0.440</div>';
        }""")
        missing = captured_pairs("NBA full total with no half quotes")
        assert missing[3]["pair"] == packed[3]["pair"]
        assert not any(missing[6]["pair"] + missing[7]["pair"]), missing[6:8]


def check_embedded_football(context, worker):
    """Exercise actual tab selection, including a non-Tai888 outer document."""
    from html import escape
    wrapper = "https://outer.example.test/fixture"
    fixture = FIXTURE["market_board"](FIXTURE["LABEL"])
    embedded = f'<iframe width="1000" height="600" src="{URL}"></iframe>'
    inherited = f'<iframe width="1000" height="600" srcdoc="{escape(fixture, quote=True)}"></iframe>'
    popup_url = worker.url.rsplit('/', 1)[0] + '/popup.html'

    def report(popup):
        result = popup.evaluate("chrome.runtime.sendMessage({type:'GET_READER_DIAGNOSTICS'})")
        assert result["ok"], result
        return result["report"]

    stage("automatic EPL discovery alongside a separate standard source")
    with context.new_page() as popup, context.new_page() as outer, context.new_page() as standard:
        popup.route(worker.evaluate("chrome.runtime.getURL('')") + "**", lambda route: route.continue_())
        popup.goto(popup_url)
        standard.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=nba_board()))
        standard.goto(URL)
        outer.route(wrapper, lambda route: route.fulfill(content_type="text/html", body=embedded))
        outer.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=fixture))
        outer.goto(wrapper)
        outer.bring_to_front()
        outer.frame_locator("iframe").get_by_text(FIXTURE["LABEL"]).wait_for()
        snapshot = report(popup)
        live = [b for b in snapshot["boards"] if b["league"] == "EPL"]
        assert len(live) == 1 and live[0]["frameId"] > 0, snapshot["frameScan"]
        assert sorted(b["league"] for b in snapshot["boards"]) == ["EPL", "NBA"]
        assert live[0]["sourceHost"] == "www.tai888.in"
        assert "outer.example.test" not in json.dumps(snapshot)
        # No popup target was provided. The same collection path runs on alarms.
        assert snapshot["frameScan"]["attempted"] == 2, snapshot["frameScan"]
        outer.locator('iframe').evaluate("f => f.remove()")
        remaining = report(popup)["boards"]
        assert [item["league"] for item in remaining] == ["NBA"], "detached football frame was replayed or NBA was lost"

    stage("test same-origin srcdoc with real unmodified owner path")
    with context.new_page() as page:
        page.route(URL, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=inherited))
        page.goto(URL)
        page.frame_locator("iframe").get_by_text(FIXTURE["LABEL"]).wait_for()
        result = worker.evaluate("""async url => {
          const [tab] = await chrome.tabs.query({url});
          const frames = await chrome.webNavigation.getAllFrames({tabId:tab.id});
          const f = frames.find(f => f.frameId > 0);
          const r = await chrome.tabs.sendMessage(tab.id, {type:'TAI888_CAPTURE_BASEBALL_TABLE'}, {documentId:f.documentId});
          return r.capture.captures.find(c => c.league === 'EPL');
        }""", URL)
        assert result and result["tables"] and result["pageUrl"] == URL, result and result["pageUrl"]
        assert result["sourceHost"] == "www.tai888.in"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Optional full Chromium executable with extension support")
    args = parser.parse_args()
    version = json.loads((ROOT / "reader/manifest.json").read_text())["version"]
    archive = ROOT / f"public/downloads/Tai888-Reader-v{version}-EPL-UCL.zip"
    digest = Path(str(archive) + ".sha256").read_text().split()[0]
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, archive
    stage("launch Chromium with unpacked ZIP")
    with TemporaryDirectory() as temp, sync_playwright() as playwright:
        extension = Path(temp) / "Tai888-Reader"
        with ZipFile(archive) as package:
            package.extractall(temp)
        # The proxy also blocks network requests made by the extension worker,
        # which are not necessarily intercepted by browser page routes.
        context = playwright.chromium.launch_persistent_context(
            str(Path(temp) / "profile"), channel="chromium", executable_path=args.chromium,
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  "--disable-background-networking", "--proxy-server=http://127.0.0.1:9",
                  "--host-resolver-rules=MAP * ~NOTFOUND"],
        )
        try:
            context.set_default_timeout(15000)
            stage("wait for extension service worker")
            worker = (context.service_workers or [None])[0] or context.wait_for_event("serviceworker", timeout=15000)
            assert worker.url.startswith("chrome-extension://") and worker.url.endswith("/background.js"), worker.url
            stage("read installed manifest")
            assert worker.evaluate("chrome.runtime.getManifest().version") == version
            # Reading the manifest can succeed while onInstalled is still
            # registering alarms and reloading previously open Tai888 tabs.
            # Keep the fixture URL out of that startup scan. Require a stable
            # installation in this fresh profile before starting navigation.
            stage("wait for installed Reader configuration and all four alarms")
            assert worker.evaluate("""async () => {
              const expected = ['tai888-reader-auto-sync', 'tai888-reader-diagnostic-retry',
                'tai888-reader-market-archive-retry', 'tai888-reader-seen-retry'];
              const deadline = performance.now() + 15000;
              let readySince = null;
              while (performance.now() < deadline) {
                const config = await chrome.storage.local.get(['deviceId', 'autoEnabled']);
                const alarms = await chrome.alarms.getAll();
                const ready = config.deviceId && config.autoEnabled === true
                  && expected.every(name => alarms.some(a => a.name === name));
                if (!ready) readySince = null;
                else {
                  readySince ??= performance.now();
                  if (performance.now() - readySince >= 300) return true;
                }
                await new Promise(resolve => setTimeout(resolve, 50));
              }
              return false;
            }"""), "Reader install did not finish initializing the fresh Chromium profile"
            # Use the persistent profile's blank page for the first fixture.
            # Creating a second target during extension startup can hang in
            # Chromium before the fixture has even made a request.
            stage("prepare blank fixture page")
            initial_page = next((p for p in context.pages if p.url == "about:blank"), None)
            context.route(re.compile(r"^https?://"), lambda route: route.abort())
            label = FIXTURE["LABEL"]
            cases = [
                (label + "<span hidden>(45)</span>", True),
                ("<b>聯盟：英格蘭超級聯賽</b><br>角球(2)", False),
            ]
            for heading, expected_game in cases:
                stage("open EPL fixture" if expected_game else "open corners fixture")
                reuse = expected_game and initial_page is not None
                with (nullcontext(initial_page) if reuse else context.new_page()) as page:
                    stage("route EPL fixture" if expected_game else "route corners fixture")
                    page.route(URL, lambda route: route.fulfill(
                        content_type="text/html; charset=utf-8", body=FIXTURE["market_board"](heading)))
                    stage("navigate EPL fixture" if expected_game else "navigate corners fixture")
                    page.goto(URL, wait_until="domcontentloaded", timeout=15000)
                    stage("capture EPL fixture" if expected_game else "capture corners fixture")
                    result = worker.evaluate(CAPTURE, URL)
                    assert result["ping"]["ok"] and result["ping"]["readerVersion"] == version, result["ping"]
                    assert result["reply"]["ok"], result["reply"]
                    live = [item for item in result["reply"]["capture"]["captures"] if item["tables"]]
                    if expected_game:
                        assert [item["league"] for item in live] == ["EPL"] and live[0]["diagnostics"]["gameCount"] == 1, live
                        table = live[0]["tables"][0]
                        assert table["sectionTitle"] == label and len(table["rows"]) == 1, table
                        quote = table["rows"][0]["cells"]
                        assert quote[2]["pair"] == ["1.020", "1+50 0.840"] and quote[3]["pair"] == ["大3平 1.040", "小 0.800"], quote
                    else:
                        assert not live, live
                    if reuse:
                        stage("clear first fixture")
                        page.goto("about:blank", timeout=15000)
                        page.unroute(URL)
            check_embedded_football(context, worker)
            check_embedded_source(context, worker)
            check_nba_price_updates(context, worker)
        finally:
            stage("close Chromium")
            context.close()
    faulthandler.cancel_dump_traceback_later()
    print(f"PASS installed ZIP {version}: manifest, service worker, content script, EPL prices, corner exclusion and NBA visible price updates")


if __name__ == "__main__":
    main()
