// 测试运行器：用 esbuild 解析「@」别名并打包 tests/ 下的 *.test.ts，再交给 node:test 执行。
// 不引入 vitest 等额外依赖，复用仓库已有的 esbuild 与 Node 22 内置测试框架。
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { readdirSync, rmSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const testsDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(testsDir, '..')
const outDir = path.join(root, 'node_modules', '.test-build')

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const entries = readdirSync(testsDir)
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => path.join(testsDir, name))

if (entries.length === 0) {
  console.error('tests/ 下没有 *.test.ts 文件')
  process.exit(1)
}

await build({
  entryPoints: entries,
  bundle: true,
  platform: 'node',
  format: 'esm',
  outdir: outDir,
  alias: { '@': path.resolve(root, 'src') },
})

// esbuild 会统一补 .js 后缀，实际产物名为 <name>.test.js。
const bundles = entries.map((entry) =>
  path.join(outDir, path.basename(entry).replace(/\.ts$/, '.js')),
)

const result = spawnSync(process.execPath, ['--test', ...bundles], { stdio: 'inherit' })
process.exit(result.status ?? 1)
