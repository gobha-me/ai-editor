"""Offline Chromium smoke test; uses only loopback fixtures and real vendor bundles."""
import base64
import functools
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from http.server import SimpleHTTPRequestHandler, BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
site = Path(sys.argv[1]).resolve()
commit = 'a' * 40
requests = []


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, body=None, status=200):
        self.send_response(status)
        self.send_header('Access-Control-Allow-Origin', app_origin)
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Private-Token, Authorization, Content-Type')
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        if body is not None:
            self.wfile.write(json.dumps(body).encode())

    def do_OPTIONS(self):
        self.respond(status=204)

    def do_GET(self):
        url = urlsplit(self.path)
        requests.append(('GET', self.path))
        if self.headers.get('Private-Token') != 'fake-gitlab-token':
            return self.respond(status=403)
        if url.path.endswith('/projects/engineering%2Freview'):
            return self.respond(dict(id=1, path='review', path_with_namespace='engineering/review',
                                     default_branch='trunk', visibility='private'))
        if url.path.endswith('/repository/branches/trunk'):
            return self.respond(dict(name='trunk', protected=True, commit=dict(id=commit)))
        if url.path.endswith('/repository/files/src%2Fexample.js') and parse_qs(url.query).get('ref') == [commit]:
            return self.respond(dict(file_name='example.js', file_path='src/example.js',
                                     content=base64.b64encode(b'export const enabled = false;\n').decode(),
                                     encoding='base64', size=30, blob_id='b' * 40))
        return self.respond(dict(message='unexpected GitLab route'), status=404)

    def do_POST(self):
        requests.append(('POST', self.path))
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path != '/v1/chat/completions' or self.headers.get('Authorization') != 'Bearer fake-llm-token':
            return self.respond(status=403)
        assert body['model'] == 'fixture-model' and body['stream'] is False
        assert 'export const enabled = false;' in body['messages'][0]['content']
        self.respond(dict(id='smoke', model='fixture-model',
                          choices=[dict(index=0, message=dict(role='assistant', content='Fixture review response.'),
                                        finish_reason='stop')], usage=dict(prompt_tokens=5, completion_tokens=4)))


class QuietStatic(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start(handler):
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f'http://127.0.0.1:{server.server_port}'


app, app_origin = start(functools.partial(QuietStatic, directory=site))
gitlab, git_origin = start(Fixture)
llm, llm_origin = start(Fixture)
subprocess.run(['sh', str(root / 'render-deployment-index.sh'), str(root / 'index.html'), str(site / 'index.html'), '/'],
               env=dict(os.environ, INTRANET_ONLY='1', GITLAB_ORIGIN=git_origin, LLM_ORIGIN=llm_origin), check=True)
origins = {app_origin, git_origin, llm_origin}
unexpected, errors = [], []


def no_external(route):
    u = urlsplit(route.request.url)
    origin = f'{u.scheme}://{u.netloc}'
    if origin not in origins:
        unexpected.append(route.request.url)
        return route.abort()
    return route.continue_()


try:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM'), args=['--no-sandbox'])
        context = browser.new_context(service_workers='block')
        context.route('**/*', no_external)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(app_origin, wait_until='networkidle')
        assert page.locator('html').get_attribute('data-deployment') == 'intranet'
        assert page.locator('[aria-label="Settings"]').count() == 1
        result = page.evaluate("""async ({git, llm, sha}) => {
            const {CM} = await import('/js/editor/setup.js');
            const {getPreact} = await import('/js/utils/preact-mount.js');
            if (!CM.EditorView || !(await getPreact()).render || !window.marked || !window.DOMPurify || !window.JSZip) {
                throw new Error('Required local vendor asset missing');
            }
            const {openGitLabDefaultBranchSnapshot} = await import('/js/review-snapshot.js');
            const connection = {url:git, token:'fake-gitlab-token'};
            const snapshot = await openGitLabDefaultBranchSnapshot(connection, 'engineering', 'review');
            const pin = snapshot.sha;
            if (pin !== sha || snapshot.branch !== 'trunk' || !Object.isFrozen(snapshot)) {
                throw new Error('Wrong or mutable default-branch snapshot');
            }
            connection.url = 'https://invalid.example';
            connection.token = 'rotated-outside-this-session';
            const file = await snapshot.readFile('src/example.js');
            await snapshot.readFile('src/example.js');
            const {State} = await import('/js/core.js');
            State.settings.llmEndpoint = llm + '/v1';
            State.settings.llmApiKey = 'fake-llm-token';
            const {LLM} = await import('/js/llm/api.js');
            const completion = await LLM.chat([{role:'user',content:'Review fixture: ' + file.content}],
                                              {model:'fixture-model',stream:false,maxTokens:100});
            const refused = await fetch('https://invalid.example/probe').then(() => false, () => true);
            return {pin, response:completion.content, refused};
        }""", dict(git=git_origin, llm=llm_origin, sha=commit))
        assert result == dict(pin=commit, response='Fixture review response.', refused=True), result
        assert requests == [
            ('GET', '/api/v4/projects/engineering%2Freview'),
            ('GET', '/api/v4/projects/engineering%2Freview/repository/branches/trunk'),
            ('GET', f'/api/v4/projects/engineering%2Freview/repository/files/src%2Fexample.js?ref={commit}'),
            ('GET', f'/api/v4/projects/engineering%2Freview/repository/files/src%2Fexample.js?ref={commit}'),
            ('POST', '/v1/chat/completions'),
        ], requests
        assert not unexpected and not errors, (unexpected, errors)

        # Break one bundled asset from each loader family. The application
        # must not try its normal public fallback, even on a clean profile.
        broken = browser.new_context(service_workers='block')
        broken.route('**/*', no_external)
        for asset in ('marked.min.js', 'codemirror-bundle.js', 'preact-htm-bundle.js'):
            broken.route(f'**/vendor/{asset}', lambda route: route.fulfill(status=404))
        page = broken.new_page()
        page.goto(app_origin, wait_until='networkidle')
        result = page.evaluate("""async () => {
            const {loadCodeMirror} = await import('/js/editor/setup.js');
            const {getPreact} = await import('/js/utils/preact-mount.js');
            const preactFailed = await getPreact().then(() => false, error => /complete intranet image/.test(error.message));
            return {editorLoaded:await loadCodeMirror(),preactFailed,markedLoaded:!!window.marked};
        }""")
        assert result == dict(editorLoaded=False, preactFailed=True, markedLoaded=False), result
        assert not unexpected, unexpected
        browser.close()
    print('Intranet browser smoke: local vendors, GitLab read at pinned SHA, LLM transport, public CSP block passed.')
finally:
    for server in (app, gitlab, llm):
        server.shutdown()
