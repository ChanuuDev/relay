import sys
sys.path.insert(0, 'output')
from patchlib import Patch

P = Patch('tests/web.spec.ts')
P.rep('''  expect(spawnSync(binary, ["--help"], { cwd: env.dir, encoding: "utf8", env: spawnEnv }).stdout).toContain("Usage: relay");''',
      '''  expect(spawnSync(binary, ["--help"], { cwd: env.dir, encoding: "utf8", env: spawnEnv }).stdout).toContain("Usage: relay");
  // 빌드한 실행 파일은 커밋과 빌드 시각을 싣는다. 설치형 앱이 이 값으로 더 새 CLI를 옛 동봉본으로 되돌리지 않는다.
  const built = JSON.parse(spawnSync(binary, ["version", "--json"], { cwd: env.dir, encoding: "utf8", env: spawnEnv }).stdout);
  expect(built).toMatchObject({ schemaVersion: 1, version, revision: expect.stringMatching(/^[0-9a-f]{40}$/) });
  expect(Date.now() - Date.parse(built.builtAt)).toBeGreaterThanOrEqual(0);''')
P.save()

P = Patch('tests/cli.test.ts')
P.rep('''    expect(cli(dir, ["web"]).code).toBe(2);
  });''', '''    expect(cli(dir, ["web"]).code).toBe(2);
    // 소스에서 실행하면 커밋·빌드 시각이 없다(빌드한 실행 파일만 싣는다).
    expect(cli(dir, ["version"]).data).toEqual({ schemaVersion: 1, version: JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version, revision: null, builtAt: null });
  });''')
P.save()

P = Patch('package.json')
P.rep('''tests/secret-scan.test.ts",''', '''tests/secret-scan.test.ts tests/desktop-install.test.ts",''')
P.save()
