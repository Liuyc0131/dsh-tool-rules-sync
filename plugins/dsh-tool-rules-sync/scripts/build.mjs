/**
 * @file build.mjs
 * @description 零依赖构建脚本：使用 Node.js 内置 stripTypeScriptTypes 将 src/*.ts 编译为 lib/*.js，
 * 并将相对导入后缀从 .ts 替换为 .js，确保插件产物可直接被 Node.js / dsh 加载。
 */

import fs from 'node:fs'
import module from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')
const srcDir = path.join(rootDir, 'src')
const libDir = path.join(rootDir, 'lib')

fs.mkdirSync(libDir, { recursive: true })

const entries = fs.readdirSync(srcDir, { withFileTypes: true })
let builtCount = 0

for (const entry of entries) {
  if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
  const inputPath = path.join(srcDir, entry.name)
  const outputName = entry.name.replace(/\.ts$/, '.js')
  const outputPath = path.join(libDir, outputName)

  const source = fs.readFileSync(inputPath, 'utf8')
  const stripped = module.stripTypeScriptTypes(source, { mode: 'transform' })
  // 将相对路径的 .ts 扩展名替换为编译后的 .js，保证 ESM 运行时可直接解析
  const rewritten = stripped.replace(/(from\s+['"]\.\/[^'"]+)\.ts(['"])/g, '$1.js$2')

  fs.writeFileSync(outputPath, rewritten, 'utf8')
  builtCount++
  console.log(`built: src/${entry.name} -> lib/${outputName}`)
}

console.log(`Done. Built ${builtCount} files into lib/.`)
