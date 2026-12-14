// Packaging only. Neither the generated preview nor the deployed app needs a runtime.
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from '../vendor/node_modules/esbuild/lib/main.js';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
const output = process.argv[2];
if (!output) throw new Error('Usage: node scripts/build-workbench-preview.mjs OUTPUT.html');
const js = (await build({
    entryPoints:[path('../js/workbench.js')], bundle:true, format:'esm',
    platform:'browser', target:'es2022', minify:true, write:false
})).outputFiles[0].text.replace(/<\/script/gi, match => '<\\/'+match.slice(2));
const css = (await Promise.all(['themes/workbench','workbench'].map(
    file => readFile(path('../css/'+file+'.css'),'utf8')))).join('\n');
const hash = value => "'sha256-"+createHash('sha256').update(value).digest('base64')+"'";
const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; "+
    'script-src '+hash(js)+'; style-src '+hash(css);
let html = await readFile(path('../workbench.html'),'utf8');
html = html.replace('<html lang="en">','<html lang="en" data-portable>')
    .replace('<!-- deployment-policy -->','<meta http-equiv="Content-Security-Policy" content="'+csp+'">')
    .replace(/    <link rel="stylesheet" href="\.\/css\/[^"]+">\n/g,'')
    .replace('<script type="module" src="./js/workbench.js"></script>',
        () => '<style>'+css+'</style>\n    <script type="module">'+js+'</script>')
    .replace('<title>AI Editor | Workbench</title>','<title>AI Editor | Offline Workbench Preview</title>');
await writeFile(output,html);
