import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const rootUrl = new URL('../', import.meta.url);

async function read(relativePath) {
    return readFile(new URL(relativePath, rootUrl), 'utf8');
}

test('untrusted validation is read-only and never uses pull_request_target', async () => {
    const workflow = await read('.github/workflows/validation.yml');
    assert.match(workflow, /permissions:\n  contents: read/u);
    assert.doesNotMatch(workflow, /pull_request_target/u);
    assert.doesNotMatch(workflow, /packages: write|kubectl|DOCKERHUB|REGISTRY/u);
});

test('validation exposes stable required check names', async () => {
    const workflow = await read('.github/workflows/validation.yml');
    assert.match(workflow, /name: Node and policy/u);
    assert.match(workflow, /name: Browser/u);
    assert.match(workflow, /name: Container/u);
    assert.match(workflow, /node --test tests\/test-\*\.mjs/u);
    assert.match(workflow, /run-browser-tests\.mjs --output browser-test-results\.json/u);
    assert.match(workflow, /mcr\.microsoft\.com\/playwright:v1\.62\.1-noble@sha256:[0-9a-f]{64}/u);
    assert.match(workflow, /options: --user pwuser --ipc=host/u);
    assert.match(workflow, /npm audit --audit-level=moderate/u);
});

test('browser validation is machine-readable and fails closed on network or runtime drift', async () => {
    const runner = await read('scripts/ci/run-browser-tests.mjs');
    const harness = await read('tests/index.html');
    const dependencies = await read('tests/test-dependencies.js');

    assert.match(runner, /context\.route\('\*\*\/\*'/u);
    assert.match(runner, /parsed\.origin !== origin/u);
    assert.match(runner, /route\.abort\('blockedbyclient'\)/u);
    assert.match(runner, /context\.routeWebSocket/u);
    assert.match(runner, /response\.status\(\) >= 400/u);
    assert.match(runner, /writeFile\(outputPath/u);
    assert.match(harness, /window\.__AI_EDITOR_TEST_RESULTS__ = \{\s*status: 'complete'/u);
    assert.match(harness, /unhandledrejection/u);
    assert.doesNotMatch(dependencies, /https?:\/\//u);
});

async function readReleaseWorkflow() {
    const source = await read('.github/workflows/publish-image.yml');
    return source.replace(/^ *#.*\n/gmu, '');
}

// Scope assertions to the workflow's block-style YAML sections and steps.
function workflowBlock(source, key, indent = 0) {
    const padding = ' '.repeat(indent);
    const pattern = new RegExp(
        `^${padding}${key}: *\\n((?:^ {${indent + 1},}\\S[^\\n]*\\n?|^ *\\n)*)`,
        'mu',
    );
    const block = pattern.exec(source)?.[1];
    assert.ok(block?.trim(), `Missing ${key} block`);
    return block;
}

function actionSteps(job, action) {
    return job.split(/^ {6}- /mu).slice(1)
        .filter(step => step.includes(`uses: ${action}@`));
}

function actionStep(job, action) {
    const steps = actionSteps(job, action);
    assert.equal(steps.length, 1, `Expected one ${action} step`);
    return steps[0];
}

test('release workflow has tag and filtered pull request triggers with limited permissions', async () => {
    const workflow = await readReleaseWorkflow();
    const triggers = workflowBlock(workflow, 'on');
    assert.match(triggers, /^  push:\n    tags: \['v\*\.\*\.\*'\]\n  pull_request:\n    paths:\n(?:      - \S[^\n]*\n?)+\s*$/u);

    assert.equal(workflowBlock(workflow, 'permissions').trim(), 'contents: read');
    const jobs = workflowBlock(workflow, 'jobs');
    const allowedPermissions = {
        gate: ['actions: read', 'contents: read'],
        image: ['contents: read', 'packages: write'],
    };
    const jobHeaders = [...jobs.matchAll(/^  ([\w-]+): *$/gmu)];
    let permissionBlocks = 1;
    for (const [, jobName] of jobHeaders) {
        const job = workflowBlock(jobs, jobName, 2);
        if (!/^    permissions:/mu.test(job)) continue;
        permissionBlocks++;
        const declared = workflowBlock(job, 'permissions', 4).trim().split(/\n\s*/u);
        const allowed = allowedPermissions[jobName] ?? ['contents: read'];
        for (const permission of declared) {
            assert.ok(allowed.includes(permission), `${jobName} grants ${permission}`);
        }
    }
    assert.equal([...workflow.matchAll(/^ *permissions:/gmu)].length, permissionBlocks);
});

test('release workflow pins actions and keeps untrusted expressions out of shell scripts', async () => {
    const workflow = await readReleaseWorkflow();
    const references = [...workflow.matchAll(/^ *(?:- )?uses: *([^\n#]+)/gmu)];
    assert.ok(references.length > 0, 'Expected action references');
    for (const [, reference] of references) {
        assert.match(reference.trim(), /^[^\s@]+@[\da-f]{40}$/iu);
    }

    const expressions = [...workflow.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)];
    for (const [, expression] of expressions) {
        const remaining = expression.replace(/\bsecrets\.(?:GITHUB_TOKEN|DOCKERHUB_USERNAME|DOCKERHUB_TOKEN)\b/gu, '');
        assert.doesNotMatch(remaining, /\bsecrets\b/iu, `Unexpected secret reference in ${expression}`);
    }

    const scripts = [...workflow.matchAll(/^( *(?:- )?)run: *([^\n]*)/gmu)];
    assert.ok(scripts.length > 0, 'Expected shell scripts');
    for (const { 0: header, 1: prefix, 2: inline, index } of scripts) {
        const following = workflow.slice(index + header.length + 1);
        const bodyPattern = new RegExp(`^(?: {${prefix.length + 1},}[^\\n]*\\n?| *\\n)*`, 'u');
        const script = /^[|>]/u.test(inline) ? bodyPattern.exec(following)[0] : inline;
        for (const [, expression] of script.matchAll(/\$\{\{([\s\S]*?)\}\}/gu)) {
            assert.match(expression.trim(), /^github\.(?:repository|sha)$/u);
        }
    }
});

test('tag image publication depends on exact-SHA validation of the release', async () => {
    const workflow = await readReleaseWorkflow();
    const gate = workflowBlock(workflow, 'gate', 2);
    const image = workflowBlock(workflow, 'image', 2);
    assert.match(gate, /^    if: github\.event_name == 'push'$/mu);
    assert.match(image, /^    needs: \[gate\]$/mu);
    assert.match(image, /^    if: always\(\) && \(github\.event_name == 'pull_request' \|\| needs\.gate\.result == 'success'\)$/mu);

    assert.match(gate, /^        run: node scripts\/ci\/validate\.mjs --release-tag "\$GITHUB_REF_NAME"$/mu);
    assert.match(gate, /for required_check in 'Node and policy' 'Browser' 'Container'; do/u);
    assert.match(gate, /gh api [\s\S]*?repos\/\$\{GITHUB_REPOSITORY\}\/commits\/\$\{GITHUB_SHA\}\/check-runs/u);
    assert.match(gate, /select\(\.name == \\"\$\{required_check\}\\"[^\n]*\| last \| \.conclusion/u);
    assert.match(gate, /if \[\[ "\$conclusion" != success \]\]; then\n[^\n]*\n +exit 1\n +fi\n +done/u);
});

test('release builds both image architectures and publishes only on tag pushes', async () => {
    const workflow = await readReleaseWorkflow();
    const image = workflowBlock(workflow, 'image', 2);
    const env = workflowBlock(image, 'env', 4);
    assert.match(env, /^      PUBLISH: \$\{\{ github\.event_name == 'push' \}\}$/mu);
    assert.match(env, /^      HAS_DOCKERHUB: \$\{\{ github\.event_name == 'push' && secrets\.DOCKERHUB_USERNAME != '' && secrets\.DOCKERHUB_TOKEN != '' \}\}$/mu);

    const logins = actionSteps(image, 'docker/login-action');
    assert.equal(logins.length, 2);
    const ghcr = logins.find(step => /^          registry: ghcr\.io$/mu.test(step));
    assert.ok(ghcr, 'Expected GHCR login');
    assert.match(ghcr, /^        if: env\.PUBLISH == 'true'$/mu);
    const dockerHub = logins.find(step => step !== ghcr);
    assert.match(dockerHub, /^        if: env\.HAS_DOCKERHUB == 'true'$/mu);
    assert.match(dockerHub, /^          username: \$\{\{ secrets\.DOCKERHUB_USERNAME \}\}$/mu);
    assert.match(dockerHub, /^          password: \$\{\{ secrets\.DOCKERHUB_TOKEN \}\}$/mu);
    assert.doesNotMatch(dockerHub, /^          registry: (?!docker\.io$)/mu);

    assert.match(image, /^        id: names\n        run: \|[\s\S]*?echo "ghcr\.io\/\$\{GITHUB_REPOSITORY\}"\n +if \[ "\$HAS_DOCKERHUB" = true \]; then echo "docker\.io\/gobha\/ai-editor"; fi[\s\S]*?>> "\$GITHUB_OUTPUT"/mu);
    const metadata = actionStep(image, 'docker/metadata-action');
    assert.match(metadata, /^        id: metadata$/mu);
    assert.match(metadata, /^          images: \$\{\{ steps\.names\.outputs\.images \}\}$/mu);
    assert.match(metadata, /^            type=raw,value=\$\{\{ github\.ref_name \}\},enable=\$\{\{ github\.event_name == 'push' \}\}$/mu);
    assert.match(metadata, /^            type=raw,value=latest,enable=\$\{\{ github\.event_name == 'push' \}\}$/mu);

    const build = actionStep(image, 'docker/build-push-action');
    assert.match(build, /^          platforms: linux\/amd64,linux\/arm64$/mu);
    assert.match(build, /^          push: \$\{\{ env\.PUBLISH == 'true' \}\}$/mu);
    assert.match(build, /^          tags: \$\{\{ steps\.metadata\.outputs\.tags \}\}$/mu);
    for (const action of ['docker/login-action', 'docker/build-push-action']) {
        assert.equal(workflow.split(`uses: ${action}@`).length, image.split(`uses: ${action}@`).length);
    }
});

test('release workflow builds and uploads a static-site tarball', async () => {
    const workflow = await readReleaseWorkflow();
    const site = workflowBlock(workflow, 'static-site', 2);
    assert.match(site, /^          sh scripts\/build-static-site\.sh "out\/\$name"$/mu);
    assert.match(site, /^          tar -C out -czf "\$name\.tar\.gz" "\$name"$/mu);
    assert.match(actionStep(site, 'actions/upload-artifact'), /^          path: ai-editor-site-\*\.tar\.gz\*?$/mu);
});

test('container pins every base digest and installs locked dependencies in the vendor stage', async () => {
    const dockerfile = await read('Dockerfile');
    const instructions = dockerfile.replace(/\\\r?\n[ \t]*/gu, ' ');
    const stages = [...instructions.matchAll(/^[ \t]*FROM[ \t]+([^\r\n]+)/gimu)];
    assert.ok(stages.length > 0, 'Expected Docker build stages');
    for (const [, from] of stages) {
        assert.match(from.trim(), /^(?:--platform=\S+\s+)?\S+@sha256:[\da-f]{64}(?:\s+AS\s+\S+)?$/iu);
    }

    const vendorIndex = stages.findIndex(([, from]) => /\s+AS\s+vendor-build\s*$/iu.test(from));
    assert.notEqual(vendorIndex, -1, 'Expected a vendor-build stage');
    const vendor = instructions.slice(stages[vendorIndex].index, stages[vendorIndex + 1]?.index);
    const lockfile = /^[ \t]*COPY[ \t]+vendor\/package\.json[ \t]+vendor\/package-lock\.json[ \t]+\.\/[ \t]*$/imu.exec(vendor);
    assert.ok(lockfile, 'Expected the vendor lockfile in the install directory');
    assert.match(vendor.slice(lockfile.index + lockfile[0].length), /^[ \t]*RUN[ \t]+npm ci --ignore-scripts(?:[ \t]+&&|[ \t]*$)/imu);
});

test('production rate limiting does not import the excluded eval tree', async () => {
    const pacer = await read('js/llm/pacer.js');
    const compatibilityModule = await read('evals/pacing.js');
    assert.match(pacer, /from '\.\/rate-limiter\.js'/u);
    assert.doesNotMatch(pacer, /from ['"][^'"]*evals/u);
    assert.match(compatibilityModule, /from '\.\.\/js\/llm\/rate-limiter\.js'/u);
});

test('security-sensitive vendor versions are exact', async () => {
    const packageJson = JSON.parse(await read('vendor/package.json'));
    assert.equal(packageJson.dependencies.dompurify, '3.4.14');
    assert.equal(packageJson.devDependencies.esbuild, '0.28.2');
    assert.equal(packageJson.devDependencies.playwright, '1.62.1');
});

test('legacy Kubernetes manifest is explicitly non-authoritative', async () => {
    const manifest = await read('k8s/deployment.yaml');
    assert.match(manifest, /LEGACY, NON-AUTHORITATIVE REFERENCE/u);
    assert.match(manifest, /GitHub Actions never applies this file/u);
});
