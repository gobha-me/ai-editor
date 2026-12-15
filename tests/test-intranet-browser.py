"""Offline Chromium smoke test; uses only loopback fixtures and real vendor bundles."""
import base64
import functools
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
site = Path(sys.argv[1]).resolve()
commit = 'a' * 40
requests = []
release_rank = threading.Event()
release_rank.set()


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
        if url.path == '/api/v4/groups/engineering/epics/12':
            return self.respond(dict(id=145,iid=12,title='Feature rollout',description='Enable the fixture.'))
        if url.path.endswith('/projects/engineering%2Freview'):
            return self.respond(dict(id=1, path='review', path_with_namespace='engineering/review',
                                     default_branch='trunk', visibility='private'))
        if url.path.endswith('/repository/branches/trunk'):
            return self.respond(dict(name='trunk', protected=True, commit=dict(id=commit)))
        if url.path.endswith('/repository/tree') and parse_qs(url.query).get('ref') == [commit]:
            return self.respond([dict(path='src/example.js', name='example.js', type='blob', id='b' * 40)])
        if self.path == f'/api/v4/projects/engineering%2Freview/repository/files/src%2Fexample.js/raw?ref={commit}':
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', app_origin)
            self.send_header('Content-Type', 'text/plain')
            self.end_headers()
            self.wfile.write(b'export const enabled = false;\n')
            return
        if url.path.endswith('/repository/files/src%2Fexample.js') and parse_qs(url.query).get('ref') == [commit]:
            return self.respond(dict(file_name='example.js', file_path='src/example.js',
                                     content=base64.b64encode(b'export const enabled = false;\n').decode(),
                                     encoding='base64', size=30, blob_id='b' * 40))
        return self.respond(dict(message='unexpected GitLab route'), status=404)

    def do_POST(self):
        requests.append(('POST', self.path))
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path in ('/api/graphql', '/api/v4/projects/engineering%2Fplatform%2Fdelivery/issues'):
            if self.headers.get('Private-Token') != 'fake-gitlab-token':
                return self.respond(status=403)
            if self.path == '/api/graphql':
                assert body['variables'] == dict(path='engineering',iid='12')
                assert 'workItem(iid: $iid)' in body['query'] and 'mutation' not in body['query']
                return self.respond(dict(data=dict(namespace=dict(workItem=dict(
                    title='Feature rollout', workItemType=dict(name='Epic'),
                    features=dict(description=dict(description='Enable the fixture.')))))))
            assert body['title'] == 'Enable the feature' and commit in body['description']
            assert body['weight'] == 3 and body['epic_id'] == 145, body
            return self.respond(dict(iid=77,title=body['title'],weight=body['weight'],epic=dict(id=145)), status=201)
        if self.path != '/v1/chat/completions' or self.headers.get('Authorization') != 'Bearer fake-llm-token':
            return self.respond(status=403)
        assert body['model'] == 'fixture-model' and body['stream'] is False
        raw = body['messages'][-1]['content']
        payload = {'files':[{'content':raw}]} if raw.startswith('Review fixture: ') else json.loads(raw)
        if 'paths' in payload:
            assert payload == dict(requirements='Feature rollout\n\nEnable the fixture.', paths=['src/example.js'])
            assert 'Private-Token' not in self.headers
            assert len(body['messages']) == 2 and 'export const' not in json.dumps(body)
            assert release_rank.wait(timeout=10), 'Timed out waiting for the lookup UI assertion'
            reply = json.dumps(dict(paths=payload['paths']))
            return self.respond(dict(choices=[dict(message=dict(role='assistant', content=reply), finish_reason='stop')]))
        assert payload['files']
        sources = '\n'.join(f['content'] for f in payload['files'])
        assert any(item in sources for item in ('export const enabled = false;', 'export async function retry', 'LOCAL_FIXTURE'))
        assert 'PRIVATE_NOT_SELECTED' not in sources
        assert 'Private-Token' not in self.headers
        reply = 'Fixture review response.'
        if 'Draft GitLab issues' in body['messages'][0]['content']:
            assert payload['files'] == [dict(path='src/example.js', content='1: export const enabled = false;')]
            assert payload['snapshot'] == commit and payload['grounding']['selection'] == 'model'
            assert payload['operatorNotes'] == 'Keep tests in a separate issue.'
            assert 'half a workday' in body['messages'][0]['content']
            reply = json.dumps(dict(assessment='Fixture code disables the feature.',
                                    issues=[dict(title='Enable the feature',body='Acceptance: enabled is true.')]))
        self.respond(dict(id='smoke', model='fixture-model',
                          choices=[dict(index=0, message=dict(role='assistant', content=reply),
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
if (root / 'workbench.html').is_file():
    (site / 'classic.html').write_bytes((site / 'index.html').read_bytes())
    subprocess.run(['sh', str(root / 'render-deployment-index.sh'), str(root / 'workbench.html'), str(site / 'workbench.html'), '/'],
                   env=dict(os.environ, INTRANET_ONLY='1', GITLAB_ORIGIN=git_origin, LLM_ORIGIN=llm_origin), check=True)
    (site / 'index.html').write_bytes((site / 'workbench.html').read_bytes())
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
        page.goto(app_origin+'/classic.html', wait_until='networkidle')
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
        page.goto(app_origin+'/classic.html', wait_until='networkidle')
        result = page.evaluate("""async () => {
            const {loadCodeMirror} = await import('/js/editor/setup.js');
            const {getPreact} = await import('/js/utils/preact-mount.js');
            const preactFailed = await getPreact().then(() => false, error => /complete intranet image/.test(error.message));
            return {editorLoaded:await loadCodeMirror(),preactFailed,markedLoaded:!!window.marked};
        }""")
        assert result == dict(editorLoaded=False, preactFailed=True, markedLoaded=False), result
        assert not unexpected, unexpected
        if (site / 'workbench.html').is_file():
            # Play the actual entry point with keyboard/click inputs, not a direct client call.
            from playwright.sync_api import expect
            ui = browser.new_context(service_workers='block', viewport=dict(width=1440,height=900))
            ui.route('**/*', no_external)
            page = ui.new_page()
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(app_origin)
            expect(page.get_by_role('button',name='Connections')).to_be_visible()
            expect(page.get_by_role('link',name='Classic editor')).to_have_attribute('href','./classic.html')
            expect(page.get_by_text('Demo · no network')).to_be_visible()
            expect(page.get_by_text('b7c2a9d4aa1d',exact=False)).to_be_visible()
            if os.environ.get('WORKBENCH_SCREENSHOT'):
                page.screenshot(path=os.environ['WORKBENCH_SCREENSHOT'],full_page=True)
            page.get_by_label('What looks off?').fill('What happens if we have zero attempts?')
            page.get_by_role('button',name='Ask for review').click()
            expect(page.get_by_text('Verify · What should attempts: 0 mean?',exact=False)).to_be_visible()
            page.get_by_role('button',name='Epic to issues').click()
            page.get_by_role('button',name='Draft issues').click()
            expect(page.get_by_role('button',name='Demo · publishing disabled')).to_be_disabled()
            assert len(requests) == 5, requests
            page.get_by_role('button',name='Connections').click()
            for field,data in {'git-url':git_origin,'git-project':'engineering/review','git-token':'fake-gitlab-token',
                'llm-url':llm_origin+'/v1','llm-model':'fixture-model','llm-key':'fake-llm-token'}.items():
                page.locator('#'+field).fill(data)
            page.get_by_role('button',name='Pin default branch').click()
            expect(page.get_by_text('trunk @ '+commit[:12])).to_be_visible()
            page.get_by_role('button',name='src/example.js',exact=True).click()
            expect(page.get_by_text('export const enabled = false;',exact=False)).to_be_visible()
            page.get_by_role('button',name='Include file').click()
            page.get_by_role('button',name='Review',exact=True).click()
            page.get_by_label('What looks off?').fill('Why is the feature disabled?')
            page.get_by_role('button',name='Ask for review').click()
            expect(page.get_by_text('Fixture review response.',exact=False)).to_be_visible()
            page.get_by_role('button',name='Epic to issues').click()
            page.get_by_label('GitLab epic').fill('engineering/platform&12')
            before = len(requests)
            page.get_by_role('button',name='Load epic').click()
            expect(page.get_by_role('status')).to_contain_text('top-level group engineering')
            assert len(requests) == before
            page.get_by_label('GitLab epic').fill('12')
            release_rank.clear()
            try:
                page.get_by_role('button',name='Load epic').click()
                expect(page.get_by_label('Requirements',exact=True)).to_have_value('Feature rollout\n\nEnable the fixture.')
                expect(page.locator('#epic-evidence')).to_contain_text('Selecting paths and checking pinned source')
                expect(page.get_by_role('button',name='Draft issues')).to_be_disabled()
                expect(page.get_by_text('One point = half a workday',exact=False)).to_be_visible()
                page.locator('#epic-notes').fill('Keep tests in a separate issue.')
            finally:
                release_rank.set()
            expect(page.locator('#epic-files summary')).to_contain_text('src/example.js · line 1')
            raw_read = ('GET',f'/api/v4/projects/engineering%2Freview/repository/files/src%2Fexample.js/raw?ref={commit}')
            model_call = ('POST','/v1/chat/completions')
            assert requests[before:] == [('POST','/api/graphql'),model_call,raw_read]
            page.locator('#epic-files summary').click()
            expect(page.locator('#epic-files pre')).to_have_text('1: export const enabled = false;')
            page.get_by_role('button',name='Clear evidence').click()
            expect(page.locator('#epic-files summary')).to_have_count(0)
            expect(page.locator('#epic-evidence')).to_contain_text('Evidence cleared')
            assert requests[before:] == [('POST','/api/graphql'),model_call,raw_read]
            page.get_by_role('button',name='Find relevant files').click()
            expect(page.locator('#epic-files summary')).to_contain_text('src/example.js · line 1')
            page.get_by_role('button',name='Draft issues').click()
            expect(page.get_by_label('Issue 1 title')).to_have_value('Enable the feature')
            assert requests[before:] == [('POST','/api/graphql'),model_call,raw_read,model_call,raw_read,model_call]
            publish = page.get_by_role('button',name='Create this issue')
            before = len(requests)
            publish.click()
            expect(page.get_by_text('Enter a non-negative whole-number weight',exact=False)).to_be_visible()
            assert len(requests) == before
            page.get_by_label('Weight (whole number)').fill('1.5')
            publish.click()
            assert len(requests) == before
            page.get_by_label('Weight (whole number)').fill('4')
            publish.click()
            expect(page.locator('#drafts output')).to_contain_text('Choose 1, 2, 3, 5, 8 or 13')
            assert len(requests) == before
            page.get_by_label('Weight (whole number)').fill('3')
            page.get_by_label('Target project').fill('another-org/project')
            publish.click()
            expect(page.get_by_text('Choose a project under engineering',exact=False)).to_be_visible()
            assert len(requests) == before
            page.get_by_label('Target project').fill('engineering/platform/delivery')
            page.once('dialog',lambda dlg:dlg.dismiss())
            publish.click()
            assert len(requests) == before
            approvals = []
            def approve(dlg):
                approvals.append(dlg.message)
                dlg.accept()
            page.once('dialog',approve)
            publish.click()
            expect(page.get_by_role('link',name='Open GitLab issue #77')).to_be_visible()
            assert 'Weight: 3' in approvals[0] and 'Parent epic: engineering&12' in approvals[0]
            assert requests[-2:] == [('GET','/api/v4/groups/engineering/epics/12'),
                                      ('POST','/api/v4/projects/engineering%2Fplatform%2Fdelivery/issues')], requests
            assert len([r for r in requests if r[1].endswith('/issues')]) == 1
            # Live model with no GitLab account: verify transport and no GitLab requests.
            before = len(requests)
            page.get_by_role('button',name='Connections').click()
            page.get_by_role('combobox',name='Source',exact=True).select_option('sample')
            page.locator('#llm-key').fill('fake-llm-token')
            page.get_by_role('button',name='Use sample with model').click()
            expect(page.get_by_text('Sample · live model')).to_be_visible()
            page.get_by_role('button',name='Review',exact=True).click()
            page.get_by_label('What looks off?').fill('What if we have zero attempts?')
            page.get_by_role('button',name='Ask for review').click()
            expect(page.get_by_text('Fixture review response.',exact=False)).to_be_visible()
            assert requests[before:] == [('POST','/v1/chat/completions')], requests[before:]

            # Directory picker and targeted source, not shell access or auto-upload.
            with tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp) / 'LocalProject'
                (folder / '.git').mkdir(parents=True)
                (folder / '.git' / 'config').write_text('not visible')
                (folder / 'private.pem').write_text('not visible')
                (folder / 'main.js').write_text('const LOCAL_FIXTURE = true;')
                (folder / 'notes.md').write_text('PRIVATE_NOT_SELECTED')
                page.get_by_role('button',name='Connections').click()
                page.get_by_role('combobox',name='Source',exact=True).select_option('local')
                page.locator('#local-picker').set_input_files(str(folder))
                page.locator('#llm-key').fill('fake-llm-token')
                before = len(requests)
                page.get_by_role('button',name='Open folder').click()
                expect(page.get_by_text('Local folder · live model')).to_be_visible()
                expect(page.locator('#file-list button')).to_have_count(2)
                page.get_by_role('button',name='main.js',exact=True).click()
                expect(page.locator('#code')).to_contain_text('LOCAL_FIXTURE')
                assert len(requests) == before
                page.get_by_role('button',name='Include file').click()
                page.get_by_label('What looks off?').fill('Check the local fixture.')
                page.get_by_role('button',name='Ask for review').click()
                expect(page.get_by_text('Fixture review response.',exact=False)).to_be_visible()
                assert requests[before:] == [('POST','/v1/chat/completions')]

            # Open the actual release preview with file:// and networking denied.
            if os.environ.get('PORTABLE_WORKBENCH'):
                offline = browser.new_context(offline=True, accept_downloads=True)
                portable = offline.new_page()
                portable.on('pageerror', lambda error: errors.append(str(error)))
                portable.goto(Path(os.environ['PORTABLE_WORKBENCH']).resolve().as_uri())
                expect(portable.get_by_text('Demo · no network')).to_be_visible()
                expect(portable.get_by_role('button',name='Connections')).to_be_hidden()
                portable.get_by_label('What looks off?').fill('What if attempts is zero?')
                portable.get_by_role('button',name='Ask for review').click()
                expect(portable.get_by_text('Verify · What should attempts: 0 mean?',exact=False)).to_be_visible()
                portable.get_by_role('button',name='Epic to issues').click()
                portable.get_by_role('button',name='Draft issues').click()
                with portable.expect_download() as download:
                    portable.get_by_role('button',name='Download Markdown').click()
                assert 'Honor cancellation' in Path(download.value.path()).read_text()
                offline.close()
            page.set_viewport_size(dict(width=390,height=844))
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            assert not unexpected and not errors, (unexpected, errors)
        # Run the Pages publish prep, then visit a nested project URL.
        if (root / 'deploy/gitlab-pages/prepare.sh').is_file():
            with tempfile.TemporaryDirectory(dir=site,prefix='pages-project-') as tmp:
                pages_root = Path(tmp)
                for folder in ('assets','css','docs','html','js','plugins','swaggers','vendor'):
                    shutil.copytree(site/folder,pages_root/folder)
                shutil.copyfile(root/'index.html',pages_root/'classic.html')
                shutil.copyfile(root/'workbench.html',pages_root/'workbench.html')
                subprocess.run(['sh',str(root/'deploy/gitlab-pages/prepare.sh'),str(pages_root)],
                               env=dict(os.environ,GITLAB_ORIGIN=git_origin,LLM_ORIGIN=llm_origin),check=True)
                pages = browser.new_context(service_workers='block')
                pages.route('**/*',no_external)
                ppage = pages.new_page()
                ppage.on('pageerror', lambda error: errors.append(str(error)))
                ppage.goto(app_origin+'/'+pages_root.name+'/')
                expect(ppage.get_by_role('heading',name='Review the default branch')).to_be_visible()
                expect(ppage.get_by_role('button',name='Connections')).to_be_visible()
                assert ppage.locator('html').get_attribute('data-deployment') == 'intranet'
                ppage.get_by_role('link',name='Classic editor').click()
                expect(ppage.locator('[aria-label="Settings"]')).to_be_visible()
                assert ppage.url.endswith('/'+pages_root.name+'/classic.html')
                assert ppage.evaluate("!!window.marked && !!window.DOMPurify && !!window.JSZip")
                assert not unexpected and not errors,(unexpected,errors)
                pages.close()
        browser.close()
    print('Intranet browser smoke: local vendors, GitLab read at pinned SHA, LLM transport, public CSP block passed.')
finally:
    for server in (app, gitlab, llm):
        server.shutdown()
