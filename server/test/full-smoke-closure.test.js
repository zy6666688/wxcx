const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../..');
const serverRoot = path.resolve(__dirname, '..');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const nodeBin = process.execPath;

function run(label, command, args, cwd = serverRoot, shell = false) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell });
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status}${result.error ? `: ${result.error.message}` : ''}`);
  }
}

function runNpm(label, args) {
  if (process.platform === 'win32') {
    run(label, 'cmd.exe', ['/d', '/s', '/c', 'npm', ...args], serverRoot);
    return;
  }
  run(label, npmBin, args, serverRoot);
}

function runNoMatches(label, pattern, targets) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync('rg', ['-n', pattern, ...targets], {
    cwd: repoRoot,
    encoding: 'utf8',
    shell: false
  });

  if (result.status === 0) {
    process.stdout.write(result.stdout);
    throw new Error(`${label} found forbidden references`);
  }
  if (result.status !== 1) {
    process.stderr.write(result.stderr);
    throw new Error(`${label} failed with exit code ${result.status}`);
  }
  console.log('no forbidden references');
}

function parseJsonFiles() {
  console.log('\n== miniprogram json parse ==');
  const appJsonPath = path.join(repoRoot, 'app.json');
  const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  const jsonFiles = [
    appJsonPath,
    ...appJson.pages.map((page) => path.join(repoRoot, `${page}.json`))
  ];

  for (const file of jsonFiles) {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  console.log(`parsed ${jsonFiles.length} json files`);
}

function checkMiniprogramPages() {
  console.log('\n== miniprogram page syntax ==');
  const appJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app.json'), 'utf8'));
  for (const page of appJson.pages) {
    const script = path.join(repoRoot, `${page}.js`);
    if (fs.existsSync(script)) {
      run(`node --check ${page}.js`, nodeBin, ['--check', script], repoRoot);
    }
  }
}

parseJsonFiles();
checkMiniprogramPages();

[
  'miniprogram-usability-closure.test.js',
  'invoice-sample-lifecycle.test.js',
  'invoice-page-model.test.js',
  'invoice-preview-types.test.js',
  'invoice-sample-template.test.js',
  'sample-edit-payload.test.js',
  'sample-field-writeback.test.js',
  'control-center-console.test.js',
  'p0-entry-control-center-closure.test.js',
  'red-letter-request.test.js',
  'invoice-inventory-reporting.test.js',
  'client-invoice-menu.test.js',
  'batch-page-model.test.js',
  'seller-profile-change-request.test.js',
  'sqlite-object-rbac.test.js',
  'invoice-issuer-adapter.test.js',
  'invoice-provider-http.test.js'
].forEach((testFile) => {
  run(testFile, nodeBin, [path.join(serverRoot, 'test', testFile)]);
});

runNpm('issuer console build', ['run', 'issuer:build']);
runNpm('server smoke', ['run', 'smoke']);
runNpm('local network check', ['run', 'localnet:check']);

runNoMatches(
  'legacy/noise reference check',
  'hero-mark|row-icon|enterprise-icon|平推打印机|Manual Control|准备 VM 池|启动 VM|回滚 VM',
  ['pages', 'app.json', 'server/issuer-ui/src']
);

console.log('\nfull smoke closure passed');
