#!/usr/bin/env python3
"""Real Electron history acceptance; run in a complete, built checkout.

Usage: python3 tests/history_e2e.py --screenshots /tmp/history-shots
Requires websocket-client. Uses a temporary profile and synthetic history.
No real profile, clipboard, hotkeys, model server or external URL is used. Empty
providers, Chromium proxy/resolver flags and CDP URL blocking keep renderers
offline. The driver uses loopback CDP only; no dependencies are installed.
Artifacts are saved in a fresh run directory to prevent stale screenshots.
"""

import argparse
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = [
    {'id': 'e2e-cache', 'ts': 1797088200000, 'source': 'manual',
     'question': '缓存为什么能加快读取？',
     'answer': '缓存保存常用数据，减少重复计算和磁盘读取。',
     'model': 'fixture-cache', 'promptName': '中文学习笔记'},
    {'id': 'e2e-index', 'ts': 1797088140000, 'source': 'manual',
     'question': '数据库索引如何帮助查询？',
     'answer': '索引通过**有序结构**进行二分定位，减少扫描的数据量。例如按 `user_id` 查询，参见[索引说明](https://example.org/index_(database))中的示例。',
     'model': 'fixture-index', 'promptName': '中文学习笔记'},
    {'id': 'e2e-transaction', 'ts': 1797088080000, 'source': 'manual',
     'question': '事务为什么要保证原子性？',
     'answer': '事务中的操作要么全部提交，要么全部回滚，避免数据不一致。',
     'model': 'fixture-transaction', 'promptName': '中文学习笔记'},
]


class CDP:
    def __init__(self, url, port):
        import websocket
        self.ws = websocket.create_connection(
            url, timeout=10, origin=f'http://127.0.0.1:{port}',
            http_no_proxy=['127.0.0.1', 'localhost'])
        self.mid = 0

    def call(self, method, params=None):
        self.mid += 1
        self.ws.send(json.dumps({'id': self.mid, 'method': method, 'params': params or {}}))
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            message = json.loads(self.ws.recv())
            if message.get('id') == self.mid:
                if 'error' in message:
                    raise RuntimeError(f'{method}: {message["error"]}')
                return message['result']
        raise TimeoutError(method)

    def evaluate(self, expression):
        result = self.call('Runtime.evaluate', {
            'expression': expression, 'returnByValue': True,
            'awaitPromise': True, 'timeout': 10000})
        if 'exceptionDetails' in result:
            raise RuntimeError(f'JavaScript failed: {result["exceptionDetails"]}')
        return result['result'].get('value')

    def close(self):
        self.ws.close()


DOM_HELPERS = r"""
window.__historyTest = {
  rows: () => [...document.querySelectorAll('.history-list .history-row')],
  questions: () => window.__historyTest.rows().map(
    row => row.querySelector('.history-item__q').textContent.trim()).sort(),
  checks: () => [...document.querySelectorAll('.history-list input[type=checkbox]')],
  checked: () => window.__historyTest.checks().filter(input => input.checked).length,
  button: label => {
    const found = [...document.querySelectorAll('.history-toolbar button')]
      .filter(button => button.textContent.trim() === label);
    if (found.length !== 1) throw new Error('Expected one button: ' + label);
    return found[0];
  },
  exportButton: () => {
    const found = [...document.querySelectorAll('.history-toolbar button')]
      .filter(button => /导出|Markdown/i.test(button.textContent));
    if (found.length !== 1) throw new Error('Expected one export button');
    return found[0];
  },
  toggle: question => {
    const row = window.__historyTest.rows().find(
      row => row.querySelector('.history-item__q').textContent.trim() === question);
    if (!row) throw new Error('Missing history row: ' + question);
    const box = row.querySelector('input[type=checkbox]');
    if (!box || box.disabled) throw new Error('Missing enabled row checkbox');
    box.click();
  },
  search: value => {
    const input = document.querySelector('.history-search__input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', {bubbles: true}));
  }
};
"""

EXPORT_PROBE = r"""
(() => {
  const probe = window.__historyExportProbe = {blobs: [], clicks: []};
  const create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = function(blob) {
    const url = create.call(this, blob);
    const record = {url, type: blob.type, size: blob.size, ready: false};
    probe.blobs.push(record);
    blob.text().then(text => {record.text = text; record.ready = true});
    return url;
  };
  HTMLAnchorElement.prototype.click = function() {
    if (this.href.startsWith('blob:')) {
      probe.clicks.push({url: this.href, download: this.download});

    }
    return click.call(this);
  };
  probe.restore = () => {
    URL.createObjectURL = create;
    HTMLAnchorElement.prototype.click = click;
  };
})()
"""


def wait_for(predicate, message, process, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f'Isolated Electron exited: {process.returncode}')
        value = predicate()
        if value:
            return value
        time.sleep(0.1)
    raise TimeoutError(message)


def exercise(settings, process, artifacts, report):
    def check(name, condition, detail=''):
        report['checks'].append({'name': name, 'ok': bool(condition), 'detail': detail})
        print(f'{"PASS" if condition else "FAIL"}: {name}', flush=True)
        if not condition:
            raise AssertionError(f'{name}: {detail}')

    def wait(expression, message):
        return wait_for(lambda: settings.evaluate(expression), message, process)

    def matches(query, indexes):
        settings.evaluate('window.__historyTest.search(' + json.dumps(query) + ')')
        expected = sorted(FIXTURES[index]['question'] for index in indexes)
        wait_for(lambda: settings.evaluate('window.__historyTest.questions()') == expected,
                 f'Unexpected search rows for {query!r}', process)
        check(f'search {query!r} matches expected records', True)

    def toggle(index):
        before = settings.evaluate('window.__historyTest.checked()')
        settings.evaluate('window.__historyTest.toggle(' + json.dumps(FIXTURES[index]['question']) + ')')
        wait(f'window.__historyTest.checked() !== {before}', 'Checkbox did not toggle')

    def checked(count):
        wait(f'window.__historyTest.checked() === {count}', f'Expected {count} checked entries')

    def zero_selection(label):
        checked(0)
        check(label + ': export disabled', settings.evaluate('window.__historyTest.exportButton().disabled') is True)
        before = settings.evaluate('window.__historyExportProbe.blobs.length')
        settings.evaluate('window.__historyTest.exportButton().click()')
        settings.evaluate('new Promise(resolve => setTimeout(resolve, 150))')
        check(label + ': disabled click creates no Blob or download',
              settings.evaluate('window.__historyExportProbe.blobs.length') == before
              and settings.evaluate('window.__historyExportProbe.clicks.length') == 0)

    entries = settings.evaluate('window.api.history.list()')
    check('real history IPC returns exactly three injected fixtures',
          sorted(entries, key=lambda item: item['id']) == sorted(FIXTURES, key=lambda item: item['id']),
          'Unexpected history storage format')
    wait('!!document.querySelector(".sidebar__item[data-tab=history]")', 'Settings navigation did not load')
    settings.evaluate("document.querySelector('.sidebar__item[data-tab=history]').click()")
    wait('!!document.querySelector(".history-search__input")', 'History page did not mount')
    settings.evaluate(DOM_HELPERS)
    settings.call('Page.setDownloadBehavior', {'behavior': 'allow', 'downloadPath': str(artifacts)})
    settings.evaluate(EXPORT_PROBE)
    matches('', [0, 1, 2])
    check('Chinese history page rendered', settings.evaluate(
        'document.querySelector(".sidebar__item[data-tab=history]").textContent.includes("历史")') is True)
    matches('缓存', [0])
    matches('二分定位', [1])
    for phrase in ('参见索引说明中的示例', '通过有序结构进行二分定位', '按 user_id 查询'):
        matches(phrase, [1])
        check('highlight the rendered phrase ' + phrase, settings.evaluate(
            '''[...(CSS.highlights.get("history-match") || [])].map(range => range.toString())''') == [phrase])
    matches('按 userid 查询', [])
    matches('**有序结构**', [1])
    matches('example.org/index', [1])
    matches('FIXTURE-TRANSACTION', [2])
    matches('不存在的学习条目', [])
    check('no-result search disables export', settings.evaluate('window.__historyTest.exportButton().disabled') is True)
    matches('', [0, 1, 2])
    settings.evaluate('window.__historyTest.button("选择").click()')
    wait('window.__historyTest.checks().length === 3', 'Expected a native checkbox per row')
    zero_selection('enter selection with zero checked')
    toggle(0)
    checked(1)
    check('one selected enables export', settings.evaluate('!window.__historyTest.exportButton().disabled') is True)
    matches('缓存', [0])
    zero_selection('search clears still-visible selection')
    toggle(0)
    checked(1)
    matches('事务', [2])
    zero_selection('search clears hidden selection')
    matches('', [0, 1, 2])
    zero_selection('clearing search does not restore selection')
    active = 'document.querySelector(".history-item--active .history-item__q").textContent'
    check('clearing search keeps the displayed conversation', settings.evaluate(active) == FIXTURES[2]['question'])
    toggle(0)
    toggle(1)
    checked(2)
    toggle(1)
    checked(1)
    toggle(1)
    checked(2)
    check('two selected enable export', settings.evaluate('!window.__historyTest.exportButton().disabled') is True)
    selected = settings.evaluate('''window.__historyTest.rows().filter(
        row => row.querySelector('input[type=checkbox]').checked
    ).map(row => row.querySelector('.history-item__q').textContent.trim()).sort()''')
    check('only cache and index checked', selected == sorted(item['question'] for item in FIXTURES[:2]))
    settings.evaluate('document.activeElement?.blur(); document.fonts.ready')
    settings.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    geometry = settings.evaluate('''(() => {
      const targets = [...window.__historyTest.rows(), ...window.__historyTest.checks(),
        document.querySelector('.history-toolbar')];
      return {width: innerWidth, height: innerHeight,
        fits: document.documentElement.scrollWidth <= innerWidth && targets.every(element => {
          const r = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return style.visibility === 'visible' && style.opacity !== '0' &&
            r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 &&
            r.right <= innerWidth && r.bottom <= innerHeight;
        })};
    })()''')
    check('rows and toolbar fit clearly in real viewport', geometry['fits'], str(geometry))
    screenshot = settings.call('Page.captureScreenshot', {'format': 'png', 'fromSurface': True})
    image = base64.b64decode(screenshot['data'], validate=True)
    check('Electron screenshot is PNG', image.startswith(bytes.fromhex('89504e470d0a1a0a')))
    (artifacts / 'history-zh-two-selected.png').write_bytes(image)
    report['viewport'] = geometry
    settings.evaluate('window.__historyTest.exportButton().click()')
    wait('window.__historyExportProbe.blobs.length === 1 && window.__historyExportProbe.blobs[0].ready',
         'No completed Blob captured')
    captured = settings.evaluate('window.__historyExportProbe.blobs[0]')
    downloads = settings.evaluate('window.__historyExportProbe.clicks')
    check('download points to actual captured Markdown Blob',
          len(downloads) == 1 and downloads[0]['url'] == captured['url']
          and downloads[0]['download'].endswith('.md')
          and captured['type'].startswith('text/markdown'))
    markdown = captured['text']
    saved = artifacts / downloads[0]['download']
    check('filename uses the local calendar date', saved.name == time.strftime('askthis-history-%Y-%m-%d.md'))
    wait_for(saved.is_file, 'Markdown download did not finish', process)
    check('downloaded file matches the captured Blob', saved.read_bytes() == markdown.encode())
    check('Blob includes selected questions and complete answers',
          all(item[key] in markdown for item in FIXTURES[:2] for key in ('question', 'answer')))
    check('Blob excludes unselected transaction question and answer',
          all(FIXTURES[2][key] not in markdown for key in ('question', 'answer')))
    check('Blob has exactly two entries', len(re.findall(r'^## ', markdown, flags=re.MULTILINE)) == 2)
    report['export'] = {'filename': downloads[0]['download'], 'type': captured['type'], 'size': captured['size']}
    settings.evaluate('window.__historyTest.button("取消").click()')
    wait('window.__historyTest.checks().length === 0', 'Cancel did not exit selection mode')
    check('cancel restores Select action', settings.evaluate('!!window.__historyTest.button("选择")') is True)
    matches('', [0, 1, 2])
    settings.evaluate('window.__historyTest.button("选择").click()')
    wait('window.__historyTest.checks().length === 3', 'Cannot re-enter selection mode')
    checked(0)
    check('cancel discards selection on re-entry', settings.evaluate('window.__historyTest.exportButton().disabled') is True)
    settings.evaluate('window.__historyTest.button("取消").click()')
    settings.evaluate('window.__historyExportProbe.restore()')
    check('selecting entries for export leaves the conversation open', settings.evaluate(active) == FIXTURES[2]['question'])
    settings.evaluate('window.api.history.delete(' + json.dumps(FIXTURES[2]['id']) + ')')
    wait('window.__historyTest.rows().length === 2', 'Delete event missed')
    check('delete updates mounted history', settings.evaluate('window.__historyTest.questions()') ==
          sorted(row['question'] for row in FIXTURES[:2]))
    check('deleting the last row opens its neighbor', settings.evaluate(active) == FIXTURES[1]['question'])
    settings.evaluate('window.api.history.clear()')
    wait('!!document.querySelector(".history-empty")', 'Clear event missed')
    check('clear updates mounted history', not settings.evaluate('window.__historyTest.rows().length'))


def run(artifacts, report):
    electron = ROOT / 'node_modules/.bin/electron'
    if not (ROOT / 'package.json').is_file() or not electron.is_file():
        raise RuntimeError('Missing package.json/local Electron; build in the complete checkout first')
    if importlib.util.find_spec('websocket') is None:
        raise RuntimeError('Missing websocket-client (also required by tests/e2e.py); no dependency installed')
    local_http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with tempfile.TemporaryDirectory(prefix='askthis-history-') as directory:
        profile = Path(directory)
        history_file = profile / 'history.json'
        history_file.parent.mkdir(parents=True, exist_ok=True)
        history_file.write_text(json.dumps(FIXTURES, ensure_ascii=False, indent=2), encoding='utf-8')
        config = {'version': 2, 'locale': 'zh-CN', 'theme': 'light',
                  'launchAtLogin': False, 'shortcut': 'Ctrl+Alt+Shift+8',
                  'selectionMode': 'manual', 'historyEnabled': True, 'historyLimit': 100,
                  'providers': [], 'activeProviderId': '', 'activeModelId': ''}
        (profile / 'config.json').write_text(json.dumps(config, ensure_ascii=False), encoding='utf-8')
        with socket.socket() as reservation:
            reservation.bind(('127.0.0.1', 0))
            port = reservation.getsockname()[1]
        env = dict(os.environ)
        for key in ('ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_PATH'):
            env.pop(key, None)
        connections = []
        with (artifacts / 'electron.log').open('w', encoding='utf-8') as log:
            process = subprocess.Popen([
                str(electron), '.', f'--user-data-dir={profile}',
                f'--remote-debugging-port={port}', '--remote-debugging-address=127.0.0.1',
                f'--remote-allow-origins=http://127.0.0.1:{port}',
                '--disable-background-networking', '--disable-component-update', '--disable-sync',
                '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
                '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            ], cwd=ROOT, env=env, stdout=log, stderr=log)
            try:
                def targets():
                    try:
                        with local_http.open(f'http://127.0.0.1:{port}/json/list', timeout=1) as response:
                            return json.load(response)
                    except (urllib.error.URLError, TimeoutError, ConnectionError):
                        return []

                def target(name):
                    return next((item for item in targets() if name in item.get('url', '')), None)

                def connect(info):
                    connection = CDP(info['webSocketDebuggerUrl'], port)
                    connections.append(connection)
                    connection.call('Network.enable')
                    connection.call('Network.setBlockedURLs', {'urls': ['http://*', 'https://*', 'ws://*', 'wss://*']})
                    return connection

                first = connect(wait_for(lambda: target('settings.html') or target('popup.html'),
                                         'No isolated renderer', process, 25))
                wait_for(lambda: first.evaluate('!!window.api?.config && !!window.api?.app'),
                         'Preload not ready', process)
                actual = first.evaluate('window.api.config.get()')
                if not all(actual.get(key) == config[key] for key in
                           ('locale', 'theme', 'shortcut', 'historyEnabled', 'providers')):
                    raise RuntimeError('Config IPC differs from temporary fixture; refusing further interaction')
                report['checks'].append({'name': 'temporary config verified through real IPC', 'ok': True})
                if not target('settings.html'):
                    first.evaluate('window.api.app.openSettings()')
                settings = connect(wait_for(lambda: target('settings.html'), 'Settings not found', process))
                wait_for(lambda: settings.evaluate('document.readyState === "complete" && !!window.api?.history'),
                         'Settings preload not ready', process)
                exercise(settings, process, artifacts, report)
            finally:
                for connection in connections:
                    try:
                        connection.close()
                    except Exception as error:
                        # Independent I/O cleanup must still terminate our child.
                        report['cleanup_errors'].append(str(error))
                # This exact Popen child only; never inspect or kill other processes.
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--screenshots', required=True, type=Path, help='Parent of fresh artifact directory')
    args = parser.parse_args()
    args.screenshots = args.screenshots.resolve()
    args.screenshots.mkdir(parents=True, exist_ok=True)
    artifacts = Path(tempfile.mkdtemp(prefix='history-e2e-', dir=args.screenshots))
    report = {'checks': [], 'cleanup_errors': [], 'passed': False}
    try:
        run(artifacts, report)
        report['passed'] = not report['cleanup_errors']
    except Exception as error:
        # Test/IO boundary: report the failure and preserve a nonzero exit code.
        report['error'] = f'{type(error).__name__}: {error}'
        print(report['error'], file=sys.stderr)
    finally:
        (artifacts / 'results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(f'Artifacts: {artifacts}')
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
