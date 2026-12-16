"""Real Chromium smoke for the connected Workbench batch, using only loopback fixtures."""
import functools
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
import threading
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SITE = Path(sys.argv[1]).resolve()
PIN = 'a' * 40
writes = []
checks = []


class Fixture(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send_json(self, value, status=200):
        payload = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/api/v4/projects/org%2Frepo':
            return self.send_json(dict(default_branch='main', path_with_namespace='org/repo'))
        if path == '/api/v4/projects/org%2Frepo/repository/branches/main':
            return self.send_json(dict(name='main', commit=dict(id=PIN)))
        if path == '/api/v4/projects/org%2Frepo/repository/tree':
            assert parse_qs(urlsplit(self.path).query).get('ref') == [PIN]
            return self.send_json([])
        if path == '/api/v4/projects/310/issues/7/links':
            checks.append(self.path)
            assert self.headers['PRIVATE-TOKEN'] == 'fake-batch-only'
            return self.send_json([
                dict(project_id=999, iid=7, link_type='blocks'),
                dict(project_id=401, iid=7, link_type='relates_to'),
                dict(project_id=401, iid=7, link_type='is_blocked_by'),
                dict(project_id=401, iid=7, link_type='blocks'),
            ])
        if path.startswith('/api/'):
            raise AssertionError('Unexpected API read: '+path)
        return super().do_GET()

    def do_POST(self):
        request = urlsplit(self.path)
        raw = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        payload = json.loads(raw) if raw else None
        if request.path == '/v1/chat/completions':
            assert not self.headers.get('PRIVATE-TOKEN')
            assert 'Draft GitLab issues' in payload['messages'][0]['content']
            drafts = dict(assessment='Fixture issues', issues=[
                dict(title='Prepare contract', body='Place the first observable acceptance test.', weight=3),
                dict(title='Implement change', body='Demonstrate the behavior in the fixture.', weight=5),
            ])
            return self.send_json(dict(choices=[dict(message=dict(content=json.dumps(drafts)))]))
        assert self.headers['PRIVATE-TOKEN'] == 'fake-batch-only'
        writes.append((self.path, payload))
        if request.path == '/api/v4/projects/org%2Frepo/issues':
            return self.send_json(dict(project_id=310, iid=7, weight=3), 201)
        if request.path == '/api/v4/projects/org%2Fother/issues':
            return self.send_json(dict(project_id=401, iid=7, weight=5), 201)
        if request.path == '/api/v4/projects/310/issues/7/links':
            assert parse_qs(request.query) == dict(target_project_id=['401'], target_issue_iid=['7'], link_type=['blocks'])
            # Proxy lost the successful link response; the link list reflects the write.
            return self.send_json(dict(message='Synthetic proxy failure'), 502)
        raise AssertionError('Unexpected write: '+request.path)


server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Fixture, directory=SITE))
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
origin = f'http://127.0.0.1:{server.server_port}'
extra = []
errors = []


def only_fixture(route):
    if route.request.url.startswith(origin+'/'):
        return route.continue_()
    extra.append(route.request.url)
    return route.abort()


try:
    subprocess.run(['sh', str(ROOT/'render-deployment-index.sh'), str(ROOT/'workbench.html'), str(SITE/'index.html'), '/'],
                   env=dict(os.environ, INTRANET_ONLY='1', GITLAB_ORIGIN=origin, LLM_ORIGIN=origin), check=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'), args=['--no-sandbox'])
        context = browser.new_context(service_workers='block')
        context.route('**/*', only_fixture)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(origin)
        expect(page.locator('#batch-panel')).to_be_hidden()
        page.get_by_role('button', name='Connections').click()
        for key, val in {'git-url':origin,'git-project':'org/repo','git-token':'fake-batch-only',
                         'llm-url':origin+'/v1','llm-model':'fixture-model'}.items():
            page.locator('#'+key).fill(val)
        page.get_by_role('button', name='Pin default branch').click()
        expect(page.locator('#snapshot-meta')).to_contain_text(PIN[:12])
        page.get_by_role('button', name='Epic to issues').click()
        page.locator('#epic-requirements-only').check()
        page.get_by_label('Requirements', exact=True).fill('Prepare the contract, then implement its change.')
        page.get_by_role('button', name='Draft issues').click()
        expect(page.locator('#batch-panel')).to_be_visible()
        expect(page.locator('#drafts .draft')).to_have_count(2)
        page.get_by_role('checkbox', name='Include Issue 2 in batch').check()
        page.get_by_role('checkbox', name='Include Issue 1 in batch').check()
        page.locator('#drafts .draft').nth(1).get_by_label('Target project').fill('org/other')
        page.get_by_role('button', name='Add link', exact=True).click()
        row = page.locator('#batch-links > div').first
        row.get_by_label('First issue').select_option('1')
        row.get_by_label('Second issue').select_option('1')
        page.get_by_role('button', name='Preview batch').click()
        expect(page.locator('#batch-message')).to_contain_text('cannot block itself')
        assert not writes
        row.get_by_label('First issue').select_option('2')
        row.get_by_label('Relationship').select_option('is_blocked_by')
        page.get_by_role('button', name='Preview batch').click()
        preview = page.locator('#batch-preview')
        expect(preview).to_contain_text('Issue 1 blocks Issue 2')
        expect(preview).to_contain_text('org/other · Weight 5 · Parent none')
        preview.get_by_text('Inspect exact body').first.click()
        expect(preview.get_by_text('Place the first observable acceptance test.', exact=False)).to_be_visible()
        assert not writes
        preview.get_by_role('button', name='Dismiss').click()
        assert not writes
        page.get_by_role('button', name='Preview batch').click()
        preview.get_by_role('button', name='Confirm batch', exact=True).click()
        results = page.locator('#batch-results')
        expect(results).to_contain_text('Issue 1 blocks Issue 2 — unconfirmed')
        assert [pair[0].split('?')[0] for pair in writes] == [
            '/api/v4/projects/org%2Frepo/issues','/api/v4/projects/org%2Fother/issues',
            '/api/v4/projects/310/issues/7/links',
        ]
        assert [writes[0][1]['weight'],writes[1][1]['weight']] == [3,5]
        results.get_by_role('button', name='Check unconfirmed links').click()
        expect(results).to_contain_text('confirmed by read-back')
        assert len(checks) == 1 and len(writes) == 3
        assert not extra and not errors, (extra, errors)
        browser.close()
    print('Bulk Chromium smoke: inverse direction, exact preview/Dismiss, two confirmed weighted creates, one link POST and read-only recovery passed.')
finally:
    server.shutdown()
    server.server_close()
